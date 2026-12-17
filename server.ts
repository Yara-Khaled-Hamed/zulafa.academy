import { GoogleGenAI } from '@google/genai';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import {
  authorizeDispatchRequest,
  classifyNotificationError,
  dispatchDueNotifications,
  dispatchFreeMultiChannelNotification,
  getOrCreateVapidKeys,
  type TelegramTargetInput,
  type WebPushTargetInput,
} from './api/_lib/notifications.js';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const TELEGRAM_PAGE_HOSTS = new Set([
  't.me',
  'www.t.me',
  'telegram.me',
  'www.telegram.me',
]);

const ALLOWED_TELEGRAM_CDN_HOST_PATTERNS = [
  /^cdn\d*\.telegram-cdn\.org$/i,
  /^[a-z0-9-]+\.cdn-telegram\.org$/i,
  /^[a-z0-9-]+\.telesco\.pe$/i,
  /^telegram\.org$/i,
  /^www\.telegram\.org$/i,
];

interface ResolvedTelegramMedia {
  resolved: boolean;
  isPublicPost: boolean;
  channel?: string;
  messageId?: string;
  mediaKind?: 'video' | 'audio' | 'pdf' | 'embed' | 'none';
  videoUrl?: string;
  audioUrl?: string;
  documentUrl?: string;
  documentTitle?: string;
  posterUrl?: string;
  embedUrl?: string;
  openUrl: string;
}

const resolveCache = new Map<string, { expiresAt: number; payload: ResolvedTelegramMedia }>();
const inFlightResolve = new Map<string, Promise<ResolvedTelegramMedia>>();
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_RESOLVE_CACHE = 1500;

function setupUpstreamController(req: Request, res: Response, headerTimeoutMs = 25_000) {
  const controller = new AbortController();
  let headerTimer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => controller.abort(),
    headerTimeoutMs
  );
  const onClose = () => controller.abort();
  req.on('close', onClose);
  res.once('finish', () => req.off('close', onClose));

  const clearHeaderTimeout = () => {
    if (headerTimer) {
      clearTimeout(headerTimer);
      headerTimer = null;
    }
  };
  return { controller, clearHeaderTimeout };
}

function isAllowedTelegramCdnUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const ok = ALLOWED_TELEGRAM_CDN_HOST_PATTERNS.some((re) => re.test(host));
    return ok ? parsed : null;
  } catch {
    return null;
  }
}

function parsePublicTelegramPost(rawUrl: string): {
  channel: string;
  messageId: string;
  cleanOpenUrl: string;
  embedUrl: string;
} | null {
  try {
    const normalized = /^https?:\/\//i.test(rawUrl.trim())
      ? rawUrl.trim()
      : `https://${rawUrl.trim()}`;
    const parsed = new URL(normalized);
    if (!TELEGRAM_PAGE_HOSTS.has(parsed.hostname.toLowerCase())) return null;

    const match = parsed.pathname.match(/^(?:\/s)?\/([a-zA-Z0-9_]{4,64})\/(\d{1,12})\/?$/);
    if (!match) return null;
    const channel = match[1];
    const messageId = match[2];
    if (channel.toLowerCase() === 'c' || channel.toLowerCase() === 'joinchat') return null;

    const cleanOpenUrl = `https://t.me/${channel}/${messageId}`;
    return {
      channel,
      messageId,
      cleanOpenUrl,
      embedUrl: `${cleanOpenUrl}?embed=1`,
    };
  } catch {
    return null;
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractFirstCdnMatch(html: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      const candidate = decodeHtmlEntities(match[1].trim());
      if (isAllowedTelegramCdnUrl(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

async function fetchTelegramHtml(targetUrl: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!response.ok) return '';
    const finalHost = new URL(response.url).hostname.toLowerCase();
    if (!TELEGRAM_PAGE_HOSTS.has(finalHost)) return '';
    return await response.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function sliceTargetPostHtml(html: string, channel: string, messageId: string): string {
  const markerRe = new RegExp(`data-post=["']${channel}/${messageId}["']`, 'i');
  const startMatch = markerRe.exec(html);
  if (!startMatch) return html;
  const fromIdx = startMatch.index;
  const nextPostIdx = html.indexOf('data-post=', fromIdx + startMatch[0].length);
  return nextPostIdx > fromIdx ? html.slice(fromIdx, nextPostIdx) : html.slice(fromIdx);
}

function extractMediaFromHtml(html: string) {
  const videoUrl = extractFirstCdnMatch(html, [
    /<video[^>]+src=["'](https:\/\/[^"']+)["']/i,
    /<source[^>]+src=["'](https:\/\/[^"']+)["'][^>]+type=["']video\//i,
    /<source[^>]+type=["']video\/[^"']+["'][^>]+src=["'](https:\/\/[^"']+)["']/i,
    /data-video=["'](https:\/\/[^"']+)["']/i,
  ]);

  const rawAudioUrl = extractFirstCdnMatch(html, [
    /<audio[^>]+src=["'](https:\/\/[^"']+)["']/i,
    /<source[^>]+src=["'](https:\/\/[^"']+)["'][^>]+type=["']audio\//i,
    /<source[^>]+type=["']audio\/[^"']+["'][^>]+src=["'](https:\/\/[^"']+)["']/i,
    /data-audio=["'](https:\/\/[^"']+)["']/i,
    /class=["'][^"']*tgme_widget_message_voice[^"']*["'][^>]*src=["'](https:\/\/[^"']+)["']/i,
    /src=["'](https:\/\/[^"']+)["'][^>]*class=["'][^"']*tgme_widget_message_voice[^"']*["']/i,
  ]);

  const documentUrl = extractFirstCdnMatch(html, [
    /href=["'](https:\/\/(?:cdn\d*\.telegram-cdn\.org|[a-z0-9-]+\.cdn-telegram\.org|[a-z0-9-]+\.telesco\.pe)\/file\/[^"']+)["']/i,
    /data-file=["'](https:\/\/[^"']+)["']/i,
  ]);

  const posterUrl = extractFirstCdnMatch(html, [
    /<video[^>]+poster=["'](https:\/\/[^"']+)["']/i,
  ]);

  const docTitleMatch = html.match(
    /class=["'][^"']*tgme_widget_message_document_title[^"']*["'][^>]*>([^<]+)</i
  );
  const documentTitle = docTitleMatch?.[1] ? decodeHtmlEntities(docTitleMatch[1].trim()) : undefined;

  const isDocumentAudio =
    Boolean(documentUrl) &&
    /\.(mp3|m4a|ogg|oga|opus|wav|aac|flac|weba)(\?|$)/i.test(`${documentTitle || ''} ${documentUrl}`);
  const audioUrl = rawAudioUrl || (isDocumentAudio ? documentUrl : undefined);

  let mediaKind: ResolvedTelegramMedia['mediaKind'] = 'embed';
  if (videoUrl) mediaKind = 'video';
  else if (audioUrl) mediaKind = 'audio';
  else if (documentUrl && /\.pdf(\?|$)/i.test(`${documentTitle || ''} ${documentUrl}`)) mediaKind = 'pdf';

  return { videoUrl, audioUrl, documentUrl, documentTitle, posterUrl, mediaKind };
}

async function resolveTelegramPost(rawUrl: string): Promise<ResolvedTelegramMedia> {
  const post = parsePublicTelegramPost(rawUrl);
  if (!post) {
    return {
      resolved: false,
      isPublicPost: false,
      mediaKind: 'none',
      openUrl: rawUrl,
    };
  }

  const cached = resolveCache.get(post.cleanOpenUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  const pending = inFlightResolve.get(post.cleanOpenUrl);
  if (pending) {
    return pending;
  }

  const work = (async (): Promise<ResolvedTelegramMedia> => {
    const embedHtml = await fetchTelegramHtml(`${post.cleanOpenUrl}?embed=1&single=1`);
    let extracted = embedHtml ? extractMediaFromHtml(embedHtml) : extractMediaFromHtml('');

    if (!extracted.videoUrl && !extracted.audioUrl && !extracted.documentUrl) {
      const webHtml = await fetchTelegramHtml(`https://t.me/s/${post.channel}/${post.messageId}`);
      if (webHtml) {
        const postChunk = sliceTargetPostHtml(webHtml, post.channel, post.messageId);
        extracted = extractMediaFromHtml(postChunk);
      }
    }

    const resolved = Boolean(extracted.videoUrl || extracted.audioUrl || extracted.documentUrl);
    const payload: ResolvedTelegramMedia = {
      resolved,
      isPublicPost: true,
      channel: post.channel,
      messageId: post.messageId,
      mediaKind: extracted.mediaKind,
      videoUrl: extracted.videoUrl,
      audioUrl: extracted.audioUrl,
      documentUrl: extracted.documentUrl,
      documentTitle: extracted.documentTitle,
      posterUrl: extracted.posterUrl,
      embedUrl: post.embedUrl,
      openUrl: post.cleanOpenUrl,
    };

    if (resolved) {
      if (resolveCache.size >= MAX_RESOLVE_CACHE) {
        const oldestKey = resolveCache.keys().next().value;
        if (oldestKey) resolveCache.delete(oldestKey);
      }
      resolveCache.set(post.cleanOpenUrl, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        payload,
      });
    }

    return payload;
  })();

  inFlightResolve.set(post.cleanOpenUrl, work);
  try {
    return await work;
  } finally {
    inFlightResolve.delete(post.cleanOpenUrl);
  }
}

interface ChatHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

interface ChatContextInput {
  cohortName?: string;
  studentName?: string;
  roleLabel?: string;
  availableSubjects?: string[];
  upcomingSummary?: string;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sanitizeShortText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function buildAcademySystemInstruction(ctx?: ChatContextInput): string {
  const baseLines = [
    'أنت المساعد التعليمي الرسمي لمنصة "أكاديمية زلفى للعلوم الشرعية".',
    'مهمتك الإجابة عن أسئلة الطلبة والمشرفين بلغة عربية فصيحة واضحة ومختصرة وبأدب رفيع.',
    '',
    'التعريف الرسمي بالأكاديمية:',
    '- زلفى هي أكاديمية للعلوم الشرعية تسعى لتعليم ما لا يسع المسلم جهله بطريقة ميسّرة جداً بفضل الله تعالى.',
    '- الدراسة بالأكاديمية مجانية بالكامل.',
    '- مدة الدراسة: عامان، وتُدرّس المواد بتدرّج مناسب وموزّع على مستويات الدراسة وليس جملة واحدة.',
    '- المستوى التمهيدي: يتضمن منهجاً مجمّعاً لأحكام تخص أموراً متداولة في غاية الأهمية نتعامل بها كثيراً في حياتنا اليومية ويجهل حكمها كثير من الناس.',
    '',
    'جدول محاضرات المستوى التمهيدي (ترسل المحاضرات في تمام الساعة 8:00 مساءً):',
    '- يوم السبت: مادة الفقه.',
    '- يوم الأحد: مادة العقيدة.',
    '- يوم الاثنين: مادة الحديث.',
    '- يوم الثلاثاء: مادة التزكية.',
    '',
    'جدول اختبارات المستوى التمهيدي (ترسل الاختبارات في تمام الساعة 8:00 مساءً):',
    '- يوم الأربعاء: اختبار مادة الفقه.',
    '- يوم الخميس: اختبار مادة العقيدة.',
    '- يوم الجمعة: اختبار مادتي الحديث والتزكية معاً.',
    '- تنبيه مهم: مادتا الحديث والتزكية يكونان في اختبار واحد، يشمل هذا الاختبار أسئلة على المحاضرة الخاصة بكلٍ من المادتين. وأيام الجداول ثابتة طوال فترة المستوى إن شاء الله.',
    '',
    'المواد التي يتم دراستها بالأكاديمية (موزعة بتدرج على مستويات العامين):',
    'الأربعون النووية، العقيدة (كتاب 200 سؤال وجواب في العقيدة)، أصول الفقه، شبهات وردود، علوم قرآن، التزكية (شروحات من كتاب حلية طالب العلم)، مدخل لأصول الفقه وقواعده، تفسير، أصول دعوة، نحو، مادة المنهج، المنظومة البيقونية (بالإضافة لمنهج المستوى التمهيدي المجمع في الفقه والعقيدة والحديث والتزكية).',
    '',
    'نظام المنصة والحسابات:',
    '- تنزل المحاضرات (الصوتية أو المرئية) مع المرفقات والملخصات العلمية وتُشغَّل داخل المنصة مباشرة وفق الموعد المجدول.',
    '- تُفتح الاختبارات في مواعيدها المحددة مع تصحيح فوري وحفظ للدرجات في تبويب «نتائجي».',
    '- الدخول مقتصر على الطلبة والمشرفين المسجلين لدى إدارة الأكاديمية فقط عبر البريد الإلكتروني وكلمة المرور. الطلبة المضافون مسبقاً يدخلون أول مرة بكلمة المرور المسلمة لهم (أو الافتراضية ثم يعيّنون كلمة مرور شخصية)، ويمكنهم تعديل الاسم وكلمة المرور لاحقاً من زر «حسابي» في الشريط العلوي.',
    '',
    'ضوابط الإجابة:',
    '- التزم بالدقة والوضوح والإيجاز (فقرة قصيرة أو نقاط مرتبة عند الحاجة).',
    '- التزم حرفياً بمعلومات الأكاديمية والجدول المذكور أعلاه ولا تخترع مواعيد إضافية أو درجات غير موجودة في سياق الجلسة.',
    '- إذا سُئلت عن مسألة فقهية أو عقدية تفصيلية أو فتوى خاصة، وجّه الطالب بلطف لمراجعة محاضرة المادة المختصة أو الرجوع إلى مشرف الدفعة أو الشيخ المحاضر.',
    '- إذا واجه الطالب مشكلة إدارية (مثل عدم إدراج بريده، أو إيقاف الحساب، أو تغيير الدفعة)، وجّهه للتواصل مع إدارة الأكاديمية أو مشرف دفعته.',
  ];

  if (ctx) {
    const contextDetails: string[] = [];
    const studentName = sanitizeShortText(ctx.studentName, 80);
    const roleLabel = sanitizeShortText(ctx.roleLabel, 40);
    const cohortName = sanitizeShortText(ctx.cohortName, 120);
    const subjects = Array.isArray(ctx.availableSubjects)
      ? ctx.availableSubjects
          .map((s) => sanitizeShortText(s, 40))
          .filter(Boolean)
          .slice(0, 6)
      : [];
    const upcomingSummary = sanitizeShortText(ctx.upcomingSummary, 600);

    if (studentName) contextDetails.push(`- اسم المستخدم الحالي: ${studentName}`);
    if (roleLabel) contextDetails.push(`- الصفة: ${roleLabel}`);
    if (cohortName) contextDetails.push(`- الدفعة الحالية: ${cohortName}`);
    if (subjects.length > 0) contextDetails.push(`- المواد المتاحة حالياً: ${subjects.join('، ')}`);
    if (upcomingSummary) contextDetails.push(`- ملخص الحالة الدراسية الحالية: ${upcomingSummary}`);

    if (contextDetails.length > 0) {
      baseLines.push('', 'سياق الجلسة الحالية (للاستعانة به عند سؤال الطالب):', ...contextDetails);
    }
  }

  return baseLines.join('\n');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  app.post('/api/chat', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      message?: unknown;
      history?: unknown;
      context?: ChatContextInput;
    };

    const userMessage = sanitizeShortText(body.message, 1500);
    if (!userMessage) {
      res.status(400).json({ error: 'يرجى كتابة سؤالك قبل الإرسال.' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'خدمة المساعد الذكي غير مفعلة حالياً. يمكنك التواصل مع مشرف الدفعة أو إدارة الأكاديمية.',
      });
      return;
    }

    const safeHistory: ChatHistoryTurn[] = [];
    if (Array.isArray(body.history)) {
      for (const item of body.history.slice(-10)) {
        if (!item || typeof item !== 'object') continue;
        const turn = item as { role?: unknown; text?: unknown };
        const role = turn.role === 'model' ? 'model' : turn.role === 'user' ? 'user' : null;
        const text = sanitizeShortText(turn.text, 1500);
        if (role && text) {
          safeHistory.push({ role, text });
        }
      }
    }

    const contents = [
      ...safeHistory.map((turn) => ({
        role: turn.role,
        parts: [{ text: turn.text }],
      })),
      {
        role: 'user',
        parts: [{ text: userMessage }],
      },
    ];

    const wantsStream = req.headers.accept?.includes('text/event-stream');
    const systemInstruction = buildAcademySystemInstruction(body.context);

    try {
      if (wantsStream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();

        const stream = await ai.models.generateContentStream({
          model: 'gemini-3.5-flash-lite',
          contents,
          config: {
            systemInstruction,
          },
        });

        let hasOutput = false;
        for await (const chunk of stream) {
          const delta = chunk.text || '';
          if (delta) {
            hasOutput = true;
            res.write(`data: ${JSON.stringify({ delta })}\n\n`);
          }
        }

        if (!hasOutput) {
          res.write(
            `data: ${JSON.stringify({
              error: 'تعذر تجهيز رد مناسب في الوقت الحالي. يرجى إعادة المحاولة بصياغة أخرى.',
            })}\n\n`
          );
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents,
        config: {
          systemInstruction,
        },
      });

      const reply = (response.text || '').trim();
      if (!reply) {
        res.status(502).json({
          error: 'تعذر تجهيز رد مناسب في الوقت الحالي. يرجى إعادة المحاولة بصياغة أخرى.',
        });
        return;
      }

      res.json({ reply });
    } catch (err: unknown) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const friendlyErr =
        msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota')
          ? 'المساعد مشغول حالياً لكثرة الاستفسارات. يرجى المحاولة بعد قليل.'
          : 'تعذر الاتصال بالمساعد الذكي حالياً. يرجى المحاولة لاحقاً.';

      if (wantsStream && res.headersSent) {
        res.write(`data: ${JSON.stringify({ error: friendlyErr })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.status(msg.includes('429') ? 429 : 502).json({ error: friendlyErr });
    }
  });

  app.get('/api/notifications/public-key', (_req: Request, res: Response) => {
    try {
      const bundle = getOrCreateVapidKeys();
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.json({
        publicKey: bundle.publicKey,
        persistent: bundle.persistent,
        hasEnvTelegramToken: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
      });
    } catch (err) {
      console.error('[server /api/notifications/public-key]', err);
      res.status(500).json({ error: 'تعذر تهيئة مفتاح الإشعارات على الخادم.' });
    }
  });

  app.post('/api/notifications/dispatch', async (req: Request, res: Response) => {
    try {
      const authCheck = await authorizeDispatchRequest(req.headers.authorization);
      if (authCheck.ok === false) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const body = (req.body || {}) as {
        action?: unknown;
        title?: unknown;
        body?: unknown;
        url?: unknown;
        appOrigin?: unknown;
        tag?: unknown;
        webPushTargets?: unknown;
        ntfyTopics?: unknown;
        telegramTargets?: unknown;
      };
      const action =
        body.action === 'broadcast'
          ? 'broadcast'
          : body.action === 'get-vapid-pair'
          ? 'get-vapid-pair'
          : 'auto';

      if (action === 'get-vapid-pair') {
        if (authCheck.mode !== 'admin') {
          res.status(403).json({ error: 'هذه الصلاحية للمشرفين فقط.' });
          return;
        }
        const bundle = getOrCreateVapidKeys();
        res.json({
          ok: true,
          publicKey: bundle.publicKey,
          privateKey: bundle.privateKey,
          persistent: bundle.persistent,
        });
        return;
      }

      if (action === 'broadcast') {
        if (authCheck.mode !== 'admin') {
          res.status(403).json({ error: 'الإرسال المباشر متاح للمشرفين فقط.' });
          return;
        }
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const messageBody = typeof body.body === 'string' ? body.body.trim() : '';
        const url = typeof body.url === 'string' ? body.url.trim() : '/#/';
        const appOrigin = typeof body.appOrigin === 'string' ? body.appOrigin.trim() : undefined;
        const tag = typeof body.tag === 'string' ? body.tag.trim() : undefined;

        if (title.length < 2 || messageBody.length < 2) {
          res.status(400).json({ error: 'يرجى إدخال عنوان ونص الإشعار قبل الإرسال.' });
          return;
        }

        const bodyTyped = body as { delayMs?: unknown };
        const delayMsRaw = typeof bodyTyped.delayMs === 'number' ? bodyTyped.delayMs : 0;
        const delayMs = Math.min(6000, Math.max(0, Math.floor(delayMsRaw)));
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        const result = await dispatchFreeMultiChannelNotification({
          title,
          body: messageBody,
          url,
          appOrigin,
          tag,
          webPushTargets: Array.isArray(body.webPushTargets)
            ? (body.webPushTargets as WebPushTargetInput[])
            : [],
          ntfyTopics: Array.isArray(body.ntfyTopics) ? (body.ntfyTopics as string[]) : [],
          telegramTargets: Array.isArray(body.telegramTargets)
            ? (body.telegramTargets as TelegramTargetInput[])
            : [],
        });
        res.json({ ok: true, mode: 'broadcast', ...result });
        return;
      }

      const summary = await dispatchDueNotifications();
      res.json({ ok: true, mode: 'auto', ...summary });
    } catch (err: unknown) {
      console.error('[server /api/notifications/dispatch]', err);
      const classified = classifyNotificationError(err);
      res.status(classified.status).json({ error: classified.error });
    }
  });

  app.get('/api/telegram/resolve', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    if (!rawUrl || rawUrl.length > 500) {
      res.status(400).json({ resolved: false, isPublicPost: false, openUrl: '' });
      return;
    }

    const result = await resolveTelegramPost(rawUrl);
    res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=3600');
    res.json(result);
  });

  app.get('/api/telegram/stream', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const allowedUrl = isAllowedTelegramCdnUrl(rawUrl);
    if (!allowedUrl) {
      res.status(400).send('Invalid media source');
      return;
    }

    const { controller, clearHeaderTimeout } = setupUpstreamController(req, res);

    try {
      const rangeHeader = req.headers.range;
      let currentUrl = allowedUrl.toString();
      let upstream: globalThis.Response | null = null;

      for (let hop = 0; hop < 6; hop++) {
        const parsedHop = isAllowedTelegramCdnUrl(currentUrl);
        if (!parsedHop) {
          upstream = null;
          break;
        }
        const upstreamHeaders: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        };
        if (typeof rangeHeader === 'string' && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
          upstreamHeaders.Range = rangeHeader;
        }

        const resp = await fetch(parsedHop.toString(), {
          method: 'GET',
          headers: upstreamHeaders,
          redirect: 'manual',
          signal: controller.signal,
        });

        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get('location');
          if (!location) {
            upstream = null;
            break;
          }
          currentUrl = new URL(location, parsedHop.toString()).toString();
          continue;
        }

        upstream = resp;
        break;
      }

      if (!upstream) {
        clearHeaderTimeout();
        res.status(502).send('Invalid Telegram media redirect');
        return;
      }

      if (!upstream.ok && upstream.status !== 206) {
        clearHeaderTimeout();
        res.status(upstream.status).send('Media unavailable');
        return;
      }

      clearHeaderTimeout();

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const safeType = /^(video|audio|image|application\/pdf|application\/octet-stream|application\/ogg)/i.test(
        contentType
      )
        ? contentType
        : 'application/octet-stream';

      res.status(upstream.status);
      res.setHeader('Content-Type', safeType);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');

      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);

      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);

      if (req.method === 'HEAD' || !upstream.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502);
        res.end();
      });
      nodeStream.pipe(res);
    } catch {
      clearHeaderTimeout();
      if (!res.headersSent) {
        res.status(502).send('Failed to stream media');
      }
    }
  });

  app.get('/api/drive/stream', async (req: Request, res: Response) => {
    const driveId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!/^[a-zA-Z0-9_-]{10,120}$/.test(driveId)) {
      res.status(400).send('Invalid Google Drive file id');
      return;
    }

    const isAllowedDriveHost = (hostname: string) => {
      const host = hostname.toLowerCase();
      return (
        host === 'drive.google.com' ||
        host === 'docs.google.com' ||
        host === 'drive.usercontent.google.com' ||
        host.endsWith('.googleusercontent.com')
      );
    };

    const fetchDriveHops = async (
      startUrl: string,
      rangeVal: string | string[] | undefined,
      signal: AbortSignal
    ) => {
      let currentUrl = startUrl;
      for (let hop = 0; hop < 8; hop++) {
        const parsed = new URL(currentUrl);
        if (parsed.protocol !== 'https:' || !isAllowedDriveHost(parsed.hostname)) {
          return null;
        }
        const upstreamHeaders: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        };
        if (typeof rangeVal === 'string' && /^bytes=\d*-\d*$/i.test(rangeVal)) {
          upstreamHeaders.Range = rangeVal;
        }

        const resp = await fetch(currentUrl, {
          method: 'GET',
          headers: upstreamHeaders,
          redirect: 'manual',
          signal,
        });

        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get('location');
          if (!location) return null;
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }

        return resp;
      }
      return null;
    };

    const { controller, clearHeaderTimeout } = setupUpstreamController(req, res);

    try {
      const rangeHeader = req.headers.range;
      const candidates = [
        `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`,
        `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}&confirm=t`,
      ];

      let upstream: globalThis.Response | null = null;
      for (const candidate of candidates) {
        const resp = await fetchDriveHops(candidate, rangeHeader, controller.signal);
        if (!resp) continue;

        const ct = resp.headers.get('content-type') || '';
        if (resp.ok && /text\/html/i.test(ct)) {
          const html = await resp.text().catch(() => '');
          const actionMatch = html.match(
            /action=["'](https:\/\/drive\.usercontent\.google\.com\/download[^"']*)["']/i
          );
          const confirmMatch = html.match(/name=["']confirm["']\s+value=["']([^"']+)["']/i);
          const uuidMatch = html.match(/name=["']uuid["']\s+value=["']([^"']+)["']/i);
          let nextUrl: string | null = null;
          if (actionMatch?.[1]) {
            const parsedAction = new URL(actionMatch[1].replace(/&amp;/g, '&'));
            parsedAction.searchParams.set('id', driveId);
            parsedAction.searchParams.set('export', 'download');
            parsedAction.searchParams.set('confirm', confirmMatch?.[1] || 't');
            if (uuidMatch?.[1]) parsedAction.searchParams.set('uuid', uuidMatch[1]);
            nextUrl = parsedAction.toString();
          } else {
            const hrefMatch = html.match(/href=["'](https:\/\/[^"']*confirm=[^"']+)["']/i);
            if (hrefMatch?.[1]) nextUrl = hrefMatch[1].replace(/&amp;/g, '&');
          }
          if (nextUrl) {
            const confirmed = await fetchDriveHops(nextUrl, rangeHeader, controller.signal);
            if (confirmed) {
              upstream = confirmed;
              break;
            }
          }
          continue;
        }

        if (resp.ok || resp.status === 206) {
          upstream = resp;
          break;
        }
      }

      if (!upstream) {
        upstream = await fetchDriveHops(candidates[0], rangeHeader, controller.signal);
      }

      if (!upstream) {
        clearHeaderTimeout();
        res.status(502).send('Invalid redirect from Google Drive');
        return;
      }

      if (!upstream.ok && upstream.status !== 206) {
        clearHeaderTimeout();
        res.status(upstream.status).send('Drive media unavailable');
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      if (/text\/html/i.test(contentType)) {
        clearHeaderTimeout();
        res.status(403).send('Google Drive file is not publicly downloadable');
        return;
      }

      clearHeaderTimeout();

      const safeType =
        /^(audio|video|application\/pdf|application\/octet-stream|application\/ogg)/i.test(
          contentType
        )
          ? contentType
          : 'application/octet-stream';

      res.status(upstream.status);
      res.setHeader('Content-Type', safeType);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');

      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);

      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);

      if (req.method === 'HEAD' || !upstream.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502);
        res.end();
      });
      nodeStream.pipe(res);
    } catch {
      clearHeaderTimeout();
      if (!res.headersSent) {
        res.status(502).send('Failed to stream Google Drive media');
      }
    }
  });

  app.get('/api/media/proxy', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || rawUrl.length > 1000) {
      res.status(400).send('Invalid media URL');
      return;
    }

    const isPublicHttpsHost = (hostname: string): boolean => {
      const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (
        !host ||
        host === 'localhost' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host === '::1' ||
        host.startsWith('fe80:') ||
        host.startsWith('fc') ||
        host.startsWith('fd')
      ) {
        return false;
      }
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        const parts = host.split('.').map(Number);
        if (
          parts[0] === 0 ||
          parts[0] === 10 ||
          parts[0] === 127 ||
          (parts[0] === 169 && parts[1] === 254) ||
          (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
          (parts[0] === 192 && parts[1] === 168)
        ) {
          return false;
        }
      }
      return true;
    };

    const { controller, clearHeaderTimeout } = setupUpstreamController(req, res);

    try {
      let currentUrl = rawUrl;
      let upstream: globalThis.Response | null = null;

      for (let hop = 0; hop < 6; hop++) {
        let parsed: URL;
        try {
          parsed = new URL(currentUrl);
        } catch {
          upstream = null;
          break;
        }
        if (parsed.protocol !== 'https:' || !isPublicHttpsHost(parsed.hostname)) {
          upstream = null;
          break;
        }
        const resp = await fetch(parsed.toString(), {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          },
          redirect: 'manual',
          signal: controller.signal,
        });

        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get('location');
          if (!location) {
            upstream = null;
            break;
          }
          currentUrl = new URL(location, parsed.toString()).toString();
          continue;
        }

        upstream = resp;
        break;
      }

      if (!upstream) {
        clearHeaderTimeout();
        res.status(400).send('Blocked or invalid external media URL');
        return;
      }
      if (!upstream.ok) {
        clearHeaderTimeout();
        res.status(upstream.status).send('External media unavailable');
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      if (/text\/html/i.test(contentType)) {
        clearHeaderTimeout();
        res.status(415).send('URL returned HTML instead of a downloadable file');
        return;
      }
      const safeType =
        /^(audio|video|application\/pdf|application\/octet-stream|application\/ogg|image)/i.test(
          contentType
        )
          ? contentType
          : 'application/octet-stream';

      const maxBytes = 85 * 1024 * 1024;
      const contentLengthHeader = upstream.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > maxBytes) {
        clearHeaderTimeout();
        res.status(413).send('File too large for offline cache');
        return;
      }

      clearHeaderTimeout();

      res.status(200);
      res.setHeader('Content-Type', safeType);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      if (contentLengthHeader) res.setHeader('Content-Length', contentLengthHeader);

      if (!upstream.body) {
        res.end();
        return;
      }

      let bytesTransferred = 0;
      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
      nodeStream.on('data', (chunk: Buffer) => {
        bytesTransferred += chunk.length;
        if (bytesTransferred > maxBytes) {
          nodeStream.destroy(new Error('File too large'));
        }
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502);
        res.end();
      });
      nodeStream.pipe(res);
    } catch {
      clearHeaderTimeout();
      if (!res.headersSent) {
        res.status(502).send('Failed to fetch external media');
      }
    }
  });

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : { server: httpServer },
        ...(disableHmr ? { ws: false, watch: null } : {}),
      },
      plugins: disableHmr
        ? [
            {
              name: 'zulfi-disable-hmr-websocket',
              enforce: 'post',
              transform(code: string, id: string) {
                if (id.replace(/\\/g, '/').endsWith('/vite/dist/client/client.mjs')) {
                  return {
                    code: code.replace(
                      'transport.connect(createHMRHandler(handleMessage));',
                      'void 0;'
                    ),
                    map: null,
                  };
                }
                return undefined;
              },
            },
          ]
        : [],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Not built');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Zulfi Academy server listening on port ${PORT}`);
  });
}

void startServer();
