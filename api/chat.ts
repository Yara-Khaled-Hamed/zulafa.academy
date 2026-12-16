import type { IncomingMessage, ServerResponse } from 'http';
import {
  buildAcademySystemInstruction,
  buildSafeHistory,
  getGeminiClient,
  sanitizeShortText,
  type ChatContextInput,
} from './_lib/academyChat.js';

type VercelLikeReq = IncomingMessage & { body?: unknown };

async function readJsonBody(req: VercelLikeReq): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
    if (chunks.reduce((acc, b) => acc + b.length, 0) > 65536) break;
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export default async function handler(req: VercelLikeReq, res: ServerResponse) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  const body = await readJsonBody(req);
  const userMessage = sanitizeShortText(body.message, 1500);
  if (!userMessage) {
    sendJson(res, 400, { error: 'يرجى كتابة سؤالك قبل الإرسال.' });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    sendJson(res, 503, {
      error: 'خدمة المساعد الذكي غير مفعلة حالياً لعدم ضبط مفتاح GEMINI_API_KEY على الخادم.',
    });
    return;
  }

  const safeHistory = buildSafeHistory(body.history);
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

  const acceptHeader = Array.isArray(req.headers.accept)
    ? req.headers.accept.join(',')
    : req.headers.accept || '';
  const wantsStream = acceptHeader.includes('text/event-stream');
  const systemInstruction = buildAcademySystemInstruction(
    body.context as ChatContextInput | undefined
  );

  try {
    if (wantsStream) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');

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
      sendJson(res, 502, {
        error: 'تعذر تجهيز رد مناسب في الوقت الحالي. يرجى إعادة المحاولة بصياغة أخرى.',
      });
      return;
    }

    sendJson(res, 200, { reply });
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
    sendJson(res, msg.includes('429') ? 429 : 502, { error: friendlyErr });
  }
}
