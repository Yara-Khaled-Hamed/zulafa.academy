import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import {
  generateVAPIDKeys,
  sendNotification,
  type PushSubscription as WebPushSubscription,
} from 'web-push';

const BOOTSTRAPPED_ADMIN_EMAIL = 'yarakhaledweschool@gmail.com';
const INVALID_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);
const TMP_VAPID_FILE = '/tmp/zulfi-vapid-keys.json';

interface AppletConfigFile {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export interface VapidKeyBundle {
  publicKey: string;
  privateKey: string;
  subject: string;
  persistent: boolean;
}

let cachedVapidBundle: VapidKeyBundle | null = null;

function readAppletConfig(): AppletConfigFile {
  const getters = [
    () => path.resolve(process.cwd(), 'firebase-applet-config.json'),
    () => fileURLToPath(new URL('../../firebase-applet-config.json', import.meta.url)),
  ];
  for (const getPath of getters) {
    try {
      const cfgPath = getPath();
      if (fs.existsSync(cfgPath)) {
        const raw = fs.readFileSync(cfgPath, 'utf8');
        return JSON.parse(raw) as AppletConfigFile;
      }
    } catch {
      // Try next candidate
    }
  }
  return {};
}

function getResolvedProjectInfo() {
  const fileCfg = readAppletConfig();
  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    fileCfg.projectId?.trim() ||
    '';
  const databaseId =
    process.env.FIREBASE_DATABASE_ID?.trim() ||
    process.env.VITE_FIREBASE_DATABASE_ID?.trim() ||
    fileCfg.firestoreDatabaseId?.trim() ||
    '(default)';
  return { projectId, databaseId };
}

export function getAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  const { projectId } = getResolvedProjectInfo();
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (saRaw) {
    try {
      const parsed = JSON.parse(saRaw) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      if (parsed.client_email && parsed.private_key) {
        return initializeApp({
          credential: cert({
            projectId: parsed.project_id || projectId,
            clientEmail: parsed.client_email,
            privateKey: parsed.private_key.replace(/\\n/g, '\n'),
          }),
          projectId: parsed.project_id || projectId || undefined,
        });
      }
    } catch {
      // Fall back to projectId-only initialization
    }
  }
  return projectId ? initializeApp({ projectId }) : initializeApp();
}

export function getAdminDb(): Firestore {
  const app = getAdminApp();
  const { databaseId } = getResolvedProjectInfo();
  if (databaseId && databaseId !== '(default)') {
    return getFirestore(app, databaseId);
  }
  return getFirestore(app);
}

function cleanEnvSecret(value: string | undefined): string {
  return (value || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

export function getOrCreateVapidKeys(): VapidKeyBundle {
  const envPublic = cleanEnvSecret(process.env.VAPID_PUBLIC_KEY);
  const envPrivate = cleanEnvSecret(process.env.VAPID_PRIVATE_KEY);
  const subject = cleanEnvSecret(process.env.VAPID_SUBJECT) || 'mailto:admin@zulfa.academy';

  if (envPublic && envPrivate) {
    cachedVapidBundle = {
      publicKey: envPublic,
      privateKey: envPrivate,
      subject,
      persistent: true,
    };
    return cachedVapidBundle;
  }

  if (cachedVapidBundle) {
    return cachedVapidBundle;
  }

  try {
    if (fs.existsSync(TMP_VAPID_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TMP_VAPID_FILE, 'utf8')) as {
        publicKey?: string;
        privateKey?: string;
      };
      if (parsed.publicKey && parsed.privateKey) {
        cachedVapidBundle = {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject,
          persistent: false,
        };
        return cachedVapidBundle;
      }
    }
  } catch {
    // Regenerate cleanly below
  }

  const generated = generateVAPIDKeys();
  try {
    fs.writeFileSync(
      TMP_VAPID_FILE,
      JSON.stringify({ publicKey: generated.publicKey, privateKey: generated.privateKey }),
      'utf8'
    );
  } catch {
    // Ignore read-only filesystem errors
  }

  cachedVapidBundle = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
    persistent: false,
  };
  return cachedVapidBundle;
}

function timingSafeMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

async function verifyAdminViaCallerFirestoreRest(
  idToken: string,
  uid: string,
  email: string
): Promise<boolean> {
  const { projectId, databaseId } = getResolvedProjectInfo();
  if (!projectId) return false;
  const dbSegment = encodeURIComponent(databaseId || '(default)');
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${dbSegment}/documents`;

  const checkDoc = async (docPath: string): Promise<boolean> => {
    try {
      const resp = await fetch(`${baseUrl}/${docPath}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
        signal: AbortSignal.timeout(6000),
      });
      return resp.ok;
    } catch {
      return false;
    }
  };

  const checks: Promise<boolean>[] = [checkDoc(`admins/${encodeURIComponent(uid)}`)];
  if (email) {
    checks.push(checkDoc(`adminEmails/${encodeURIComponent(email)}`));
  }
  const results = await Promise.all(checks);
  return results.some(Boolean);
}

export type DispatchAuthResult =
  | { ok: true; mode: 'cron' | 'admin'; actor: string }
  | { ok: false; status: number; error: string };

export async function authorizeDispatchRequest(
  authHeader: string | string[] | undefined
): Promise<DispatchAuthResult> {
  const headerStr = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!headerStr || !headerStr.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authorization token.' };
  }
  const token = headerStr.slice(7).trim();
  if (!token) {
    return { ok: false, status: 401, error: 'Empty authorization token.' };
  }

  const cronSecret = process.env.CRON_SECRET?.trim() || '';
  if (cronSecret && timingSafeMatch(token, cronSecret)) {
    return { ok: true, mode: 'cron', actor: 'scheduled-cron' };
  }

  try {
    const app = getAdminApp();
    const decoded = await getAuth(app).verifyIdToken(token);
    const email = (decoded.email || '').trim().toLowerCase();
    if (email && email === BOOTSTRAPPED_ADMIN_EMAIL) {
      return { ok: true, mode: 'admin', actor: email };
    }

    const isAllowedAdmin = await verifyAdminViaCallerFirestoreRest(token, decoded.uid, email);
    if (isAllowedAdmin) {
      return { ok: true, mode: 'admin', actor: email || decoded.uid };
    }

    return { ok: false, status: 403, error: 'هذه الصلاحية مخصصة لمشرفي الأكاديمية فقط.' };
  } catch (err: unknown) {
    const classified = classifyNotificationError(err);
    if (classified.status === 403 || classified.status === 503) {
      return { ok: false, status: classified.status, error: classified.error };
    }
    return { ok: false, status: 401, error: 'رمز التحقق غير صالح أو منتهي الصلاحية.' };
  }
}

export function classifyNotificationError(err: unknown): { status: number; error: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const rawCode = (err as { code?: unknown })?.code;
  const code = rawCode != null ? String(rawCode).toLowerCase() : '';
  const lower = raw.toLowerCase();

  if (
    lower.includes('could not load the default credentials') ||
    lower.includes('default credentials') ||
    lower.includes('application default credentials') ||
    lower.includes('credential implementation')
  ) {
    return {
      status: 503,
      error:
        'ميزة الجدولة السحابية (Firebase Admin) غير مفعلة على هذه الاستضافة، لكن يمكنك الإرسال فوراً مجاناً عبر Web Push أو تيليجرام أو ntfy من لوحة المشرف.',
    };
  }

  if (
    lower.includes('permission_denied') ||
    lower.includes('permission-denied') ||
    lower.includes('caller does not have permission') ||
    code.includes('permission') ||
    code.includes('authentication-error') ||
    code.includes('third-party-auth-error')
  ) {
    return {
      status: 403,
      error:
        'تعذر الوصول عبر Firebase Admin IAM. استخدم الإرسال المباشر المجاني (Web Push / Telegram / ntfy) الذي يعمل بدون أي صلاحيات سحابية.',
    };
  }

  return {
    status: 500,
    error: `تعذر تنفيذ إرسال الإشعارات حالياً (${code || raw.slice(0, 120)}).`,
  };
}

export interface WebPushTargetInput {
  docId: string;
  token: string;
}

export interface TelegramTargetInput {
  chatId: string;
  botToken?: string;
}

export interface MultiChannelDispatchInput {
  title: string;
  body: string;
  url: string;
  appOrigin?: string;
  tag?: string;
  webPushTargets?: WebPushTargetInput[];
  ntfyTopics?: string[];
  telegramTargets?: TelegramTargetInput[];
}

export interface MultiChannelDispatchResult {
  webPushSent: number;
  webPushFailed: number;
  webPushTotal: number;
  webPushErrors: string[];
  staleDocIds: string[];
  ntfySent: number;
  ntfyFailed: number;
  ntfyErrors: string[];
  telegramSent: number;
  telegramFailed: number;
  telegramErrors: string[];
}

function parseWebPushSubscription(rawToken: string): WebPushSubscription | null {
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      e?: string;
      p?: string;
      a?: string;
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    };
    const endpoint = parsed.e || parsed.endpoint || '';
    const p256dh = parsed.p || parsed.keys?.p256dh || '';
    const auth = parsed.a || parsed.keys?.auth || '';
    if (!endpoint.startsWith('https://') || !p256dh || !auth) {
      return null;
    }
    return {
      endpoint,
      keys: { p256dh, auth },
    };
  } catch {
    return null;
  }
}

function buildAbsoluteTargetUrl(urlPath: string, appOrigin?: string): string {
  const cleanPath = urlPath.trim().startsWith('/') ? urlPath.trim() : '/#/';
  const base = (appOrigin || '').trim();
  if (base && /^https?:\/\//i.test(base)) {
    return `${base.replace(/\/+$/, '')}${cleanPath}`;
  }
  return cleanPath;
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) break;
        results[idx] = await worker(items[idx]);
      }
    })
  );
  return results;
}

function sendWithTimeout(
  sub: WebPushSubscription,
  payloadJson: string,
  vapid: VapidKeyBundle
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Push endpoint timed out'));
    }, 9000);

    sendNotification(sub, payloadJson, {
      TTL: 86400,
      urgency: 'high',
      timeout: 8000,
      vapidDetails: {
        subject: vapid.subject,
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      },
    })
      .then(() => {
        clearTimeout(timer);
        resolve();
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function dispatchFreeMultiChannelNotification(
  input: MultiChannelDispatchInput
): Promise<MultiChannelDispatchResult> {
  const title = input.title.trim().slice(0, 120);
  const body = input.body.trim().slice(0, 500);
  const relUrl = input.url.trim().startsWith('/') ? input.url.trim() : '/#/';
  const fullUrl = buildAbsoluteTargetUrl(relUrl, input.appOrigin);
  const tag = (input.tag || `zulfi-${Date.now()}`).slice(0, 80);

  let webPushSent = 0;
  let webPushFailed = 0;
  let webPushTotal = 0;
  const staleDocIds: string[] = [];
  const webPushErrorsSet = new Set<string>();

  const rawTargets = Array.isArray(input.webPushTargets) ? input.webPushTargets : [];
  const uniqueSubs = new Map<string, { docId: string; sub: WebPushSubscription }>();
  for (const item of rawTargets) {
    if (!item || typeof item.token !== 'string' || typeof item.docId !== 'string') continue;
    const sub = parseWebPushSubscription(item.token);
    if (sub && !uniqueSubs.has(sub.endpoint)) {
      uniqueSubs.set(sub.endpoint, { docId: item.docId, sub });
    }
  }

  webPushTotal = uniqueSubs.size;
  if (uniqueSubs.size > 0) {
    const vapid = getOrCreateVapidKeys();
    const payloadJson = JSON.stringify({
      title,
      body,
      url: relUrl,
      tag,
    });

    const entries = Array.from(uniqueSubs.values());
    const results = await runWithConcurrency(entries, 25, async (entry) => {
      try {
        await sendWithTimeout(entry.sub, payloadJson, vapid);
        return { ok: true as const, docId: entry.docId };
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false as const, docId: entry.docId, statusCode, message };
      }
    });

    for (const r of results) {
      if (r.ok) {
        webPushSent += 1;
      } else {
        webPushFailed += 1;
        if (r.statusCode === 404 || r.statusCode === 410) {
          staleDocIds.push(r.docId);
        } else if (webPushErrorsSet.size < 3 && r.message) {
          webPushErrorsSet.add(
            r.statusCode ? `HTTP ${r.statusCode}: ${r.message.slice(0, 80)}` : r.message.slice(0, 80)
          );
        }
      }
    }
  }

  let ntfySent = 0;
  let ntfyFailed = 0;
  const ntfyErrors: string[] = [];
  const uniqueNtfyTopics = Array.from(
    new Set(
      (Array.isArray(input.ntfyTopics) ? input.ntfyTopics : [])
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter((t) => /^[a-zA-Z0-9_-]{4,80}$/.test(t))
    )
  );

  for (const topic of uniqueNtfyTopics) {
    try {
      const resp = await fetch('https://ntfy.sh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          topic,
          title,
          message: body,
          ...(fullUrl.startsWith('http') ? { click: fullUrl } : {}),
          tags: ['mortar_board'],
          priority: 4,
        }),
      });
      if (resp.ok) {
        ntfySent += 1;
      } else {
        ntfyFailed += 1;
        ntfyErrors.push(`ntfy (${topic}): HTTP ${resp.status}`);
      }
    } catch (err: unknown) {
      ntfyFailed += 1;
      ntfyErrors.push(err instanceof Error ? err.message : 'ntfy request failed');
    }
  }

  let telegramSent = 0;
  let telegramFailed = 0;
  const telegramErrors: string[] = [];
  const envBotToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const uniqueTelegram = new Map<string, { chatId: string; botToken: string }>();

  for (const t of Array.isArray(input.telegramTargets) ? input.telegramTargets : []) {
    if (!t || typeof t.chatId !== 'string') continue;
    const chatId = t.chatId.trim();
    const botToken = (typeof t.botToken === 'string' ? t.botToken.trim() : '') || envBotToken;
    if (!chatId || !botToken) continue;
    uniqueTelegram.set(`${botToken}:${chatId}`, { chatId, botToken });
  }

  for (const target of uniqueTelegram.values()) {
    try {
      const lines = [`📢 *${escapeTelegramMarkdown(title)}*`, '', escapeTelegramMarkdown(body)];
      if (fullUrl.startsWith('http')) {
        lines.push('', `🔗 [افتح في منصة أكاديمية زلفى](${fullUrl})`);
      }
      const resp = await fetch(
        `https://api.telegram.org/bot${encodeURIComponent(target.botToken)}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            chat_id: target.chatId,
            text: lines.join('\n'),
            parse_mode: 'Markdown',
            disable_web_page_preview: false,
          }),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
      };
      if (resp.ok && data.ok) {
        telegramSent += 1;
      } else {
        telegramFailed += 1;
        telegramErrors.push(data.description || `Telegram HTTP ${resp.status}`);
      }
    } catch (err: unknown) {
      telegramFailed += 1;
      telegramErrors.push(err instanceof Error ? err.message : 'Telegram request failed');
    }
  }

  return {
    webPushSent,
    webPushFailed,
    webPushTotal,
    webPushErrors: Array.from(webPushErrorsSet),
    staleDocIds,
    ntfySent,
    ntfyFailed,
    ntfyErrors,
    telegramSent,
    telegramFailed,
    telegramErrors,
  };
}

function escapeTelegramMarkdown(text: string): string {
  return text.replace(/([_*`[\]])/g, '\\$1');
}

// Legacy cron path retained for environments with Google Cloud ADC / IAM
interface TargetSubscription {
  docId: string;
  token: string;
}

async function sendMulticastWithCleanup(
  db: Firestore,
  app: App,
  targets: TargetSubscription[],
  payload: {
    title: string;
    body: string;
    url: string;
    tag: string;
    kind: string;
    refId: string;
  }
): Promise<{ sentCount: number; failedCount: number }> {
  if (targets.length === 0) {
    return { sentCount: 0, failedCount: 0 };
  }

  const webPushTargets: WebPushTargetInput[] = [];
  const fcmTargets: TargetSubscription[] = [];

  for (const t of targets) {
    if (parseWebPushSubscription(t.token)) {
      webPushTargets.push(t);
    } else {
      fcmTargets.push(t);
    }
  }

  let sentCount = 0;
  let failedCount = 0;
  const staleDocIds: string[] = [];

  if (webPushTargets.length > 0) {
    const wpRes = await dispatchFreeMultiChannelNotification({
      title: payload.title,
      body: payload.body,
      url: payload.url,
      tag: payload.tag,
      webPushTargets,
    });
    sentCount += wpRes.webPushSent;
    failedCount += wpRes.webPushFailed;
    staleDocIds.push(...wpRes.staleDocIds);
  }

  if (fcmTargets.length > 0) {
    const messaging = getMessaging(app);
    for (let i = 0; i < fcmTargets.length; i += 500) {
      const chunk = fcmTargets.slice(i, i + 500);
      const response = await messaging.sendEachForMulticast({
        tokens: chunk.map((c) => c.token),
        data: {
          title: payload.title,
          body: payload.body,
          url: payload.url,
          tag: payload.tag,
          kind: payload.kind,
          refId: payload.refId,
        },
      });
      sentCount += response.successCount;
      failedCount += response.failureCount;
      response.responses.forEach((item, idx) => {
        if (!item.success && item.error?.code && INVALID_TOKEN_ERRORS.has(item.error.code)) {
          staleDocIds.push(chunk[idx].docId);
        }
      });
    }
  }

  if (staleDocIds.length > 0) {
    const batch = db.batch();
    for (const docId of staleDocIds.slice(0, 450)) {
      batch.update(db.collection('pushSubscriptions').doc(docId), {
        enabled: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    await batch.commit().catch(() => {});
  }

  return { sentCount, failedCount };
}

async function fetchCohortSubscriptions(
  db: Firestore,
  cohortId: string
): Promise<TargetSubscription[]> {
  const snap =
    cohortId === 'all'
      ? await db.collection('pushSubscriptions').where('enabled', '==', true).get()
      : await db.collection('pushSubscriptions').where('cohortId', '==', cohortId).get();

  const targets: TargetSubscription[] = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data();
    if (d.enabled === true && typeof d.token === 'string' && d.token.length >= 20) {
      targets.push({ docId: docSnap.id, token: d.token });
    }
  });
  return targets;
}

export interface AutoDispatchSummary {
  checkedLectures: number;
  checkedQuizzes: number;
  dispatchedItems: Array<{
    kind: 'lecture' | 'quiz';
    refId: string;
    cohortId: string;
    title: string;
    sentCount: number;
    failedCount: number;
  }>;
  skippedAlreadySent: number;
}

export async function dispatchDueNotifications(): Promise<AutoDispatchSummary> {
  const app = getAdminApp();
  const db = getAdminDb();

  const nowMs = Date.now();
  const startTs = Timestamp.fromMillis(nowMs - 4 * 60 * 60 * 1000);
  const endTs = Timestamp.fromMillis(nowMs + 2 * 60 * 1000);

  const [lecturesSnap, quizzesSnap] = await Promise.all([
    db
      .collection('lectures')
      .where('releaseTimestamp', '>=', startTs)
      .where('releaseTimestamp', '<=', endTs)
      .get(),
    db
      .collection('quizzes')
      .where('openTimestamp', '>=', startTs)
      .where('openTimestamp', '<=', endTs)
      .get(),
  ]);

  const dueLectures = lecturesSnap.docs.filter((doc) => doc.data().isPublished === true);
  const dueQuizzes = quizzesSnap.docs.filter((doc) => doc.data().isPublished === true);

  const cohortCache = new Map<string, TargetSubscription[]>();
  const getTargets = async (cohortId: string) => {
    const cached = cohortCache.get(cohortId);
    if (cached) return cached;
    const loaded = await fetchCohortSubscriptions(db, cohortId);
    cohortCache.set(cohortId, loaded);
    return loaded;
  };

  const dispatchedItems: AutoDispatchSummary['dispatchedItems'] = [];
  let skippedAlreadySent = 0;

  for (const lecDoc of dueLectures) {
    const logId = `lecture_${lecDoc.id}`;
    const logRef = db.collection('notificationLogs').doc(logId);
    const existingLog = await logRef.get();
    if (existingLog.exists) {
      skippedAlreadySent += 1;
      continue;
    }

    const data = lecDoc.data();
    const cohortId = String(data.cohortId || '');
    if (!cohortId) continue;

    const title = `محاضرة جديدة في ${String(data.subject || 'الأكاديمية')}`;
    const body = `${String(data.title || 'محاضرة جديدة')} — أصبحت متاحة الآن للاستماع والمشاهدة.`;
    const url = `/#/lecture/${encodeURIComponent(lecDoc.id)}`;

    const targets = await getTargets(cohortId);
    const { sentCount, failedCount } = await sendMulticastWithCleanup(db, app, targets, {
      title,
      body,
      url,
      tag: logId,
      kind: 'lecture',
      refId: lecDoc.id,
    });

    await logRef.set({
      kind: 'lecture',
      refId: lecDoc.id,
      cohortId,
      title,
      sentCount,
      failedCount,
      sentAt: Timestamp.now(),
    });

    dispatchedItems.push({
      kind: 'lecture',
      refId: lecDoc.id,
      cohortId,
      title: String(data.title || title),
      sentCount,
      failedCount,
    });
  }

  for (const quizDoc of dueQuizzes) {
    const logId = `quiz_${quizDoc.id}`;
    const logRef = db.collection('notificationLogs').doc(logId);
    const existingLog = await logRef.get();
    if (existingLog.exists) {
      skippedAlreadySent += 1;
      continue;
    }

    const data = quizDoc.data();
    const cohortId = String(data.cohortId || '');
    if (!cohortId) continue;

    const title = 'اختبار متاح الآن في أكاديمية زلفى';
    const body = `${String(data.title || 'اختبار جديد')} — يُغلق عند انتهاء المهلة المحددة.`;
    const url = `/#/quiz/${encodeURIComponent(quizDoc.id)}`;

    const targets = await getTargets(cohortId);
    const { sentCount, failedCount } = await sendMulticastWithCleanup(db, app, targets, {
      title,
      body,
      url,
      tag: logId,
      kind: 'quiz',
      refId: quizDoc.id,
    });

    await logRef.set({
      kind: 'quiz',
      refId: quizDoc.id,
      cohortId,
      title,
      sentCount,
      failedCount,
      sentAt: Timestamp.now(),
    });

    dispatchedItems.push({
      kind: 'quiz',
      refId: quizDoc.id,
      cohortId,
      title: String(data.title || title),
      sentCount,
      failedCount,
    });
  }

  return {
    checkedLectures: dueLectures.length,
    checkedQuizzes: dueQuizzes.length,
    dispatchedItems,
    skippedAlreadySent,
  };
}
