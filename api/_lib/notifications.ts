import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import webPushPkg, { type PushSubscription as WebPushSubscription } from 'web-push';
import { getOrCreateVapidKeys, type VapidKeyBundle } from './vapid.js';

export { getOrCreateVapidKeys, type VapidKeyBundle };

const webPush =
  (webPushPkg as unknown as { default?: typeof webPushPkg }).default || webPushPkg;

const BOOTSTRAPPED_ADMIN_EMAIL = 'yarakhaledweschool@gmail.com';
const DEFAULT_FIREBASE_PROJECT_ID = 'zulfa-academy-b83bb';
const DEFAULT_FIREBASE_DATABASE_ID = '(default)';
const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const INVALID_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

interface AppletConfigFile {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedCerts: { certs: Record<string, string>; expiresAtMs: number } | null = null;

function readAppletConfig(): AppletConfigFile {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      return JSON.parse(raw) as AppletConfigFile;
    }
  } catch {
    // Fall back to env or defaults
  }
  return {};
}

function getResolvedProjectInfo() {
  const fileCfg = readAppletConfig();
  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    fileCfg.projectId?.trim() ||
    DEFAULT_FIREBASE_PROJECT_ID;
  const databaseId =
    process.env.FIREBASE_DATABASE_ID?.trim() ||
    process.env.VITE_FIREBASE_DATABASE_ID?.trim() ||
    fileCfg.firestoreDatabaseId?.trim() ||
    DEFAULT_FIREBASE_DATABASE_ID;
  return { projectId, databaseId };
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAtMs > now) {
    return cachedCerts.certs;
  }

  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
    method: 'GET',
    signal: AbortSignal.timeout(7000),
  });
  if (!resp.ok) {
    if (cachedCerts) return cachedCerts.certs;
    throw new Error(`Failed to fetch Firebase public certs (HTTP ${resp.status})`);
  }

  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;

  cachedCerts = {
    certs,
    expiresAtMs: now + maxAgeSec * 1000,
  };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const jsonStr = Buffer.from(segment, 'base64url').toString('utf8');
    return JSON.parse(jsonStr) as T;
  } catch {
    return null;
  }
}

async function verifyFirebaseIdTokenLocally(
  idToken: string
): Promise<{ uid: string; email: string }> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token');
  }

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(parts[0]);
  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
  }>(parts[1]);

  if (!header || !payload) {
    throw new Error('Invalid Firebase ID token payload');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported Firebase ID token algorithm');
  }

  const { projectId } = getResolvedProjectInfo();
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const nowSec = Math.floor(Date.now() / 1000);

  if (payload.aud !== projectId) {
    throw new Error('Invalid Firebase ID token audience');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Invalid Firebase ID token issuer');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Invalid Firebase ID token subject');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Expired Firebase ID token');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid Firebase ID token issued-at time');
  }

  let certs = await fetchGooglePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await fetchGooglePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown Firebase ID token key id');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const signatureValid = verifier.verify(certPem, Buffer.from(parts[2], 'base64url'));
  if (!signatureValid) {
    throw new Error('Invalid Firebase ID token signature');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '',
  };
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
    const decoded = await verifyFirebaseIdTokenLocally(token);
    if (decoded.email && decoded.email === BOOTSTRAPPED_ADMIN_EMAIL) {
      return { ok: true, mode: 'admin', actor: decoded.email };
    }

    const isAllowedAdmin = await verifyAdminViaCallerFirestoreRest(
      token,
      decoded.uid,
      decoded.email
    );
    if (isAllowedAdmin) {
      return { ok: true, mode: 'admin', actor: decoded.email || decoded.uid };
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
        'ميزة الجدولة السحابية (Firebase Admin) غير مفعلة على هذه الاستضافة، لكن يمكنك الإرسال فوراً مجاناً عبر Web Push وجرس المنصة من لوحة المشرف.',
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
        'تعذر الوصول عبر Firebase Admin IAM. استخدم الإرسال المباشر (Web Push وجرس المنصة) الذي يعمل بدون أي صلاحيات سحابية.',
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
    }, 5500);

    webPush
      .sendNotification(sub, payloadJson, {
        TTL: 86400,
        urgency: 'high',
        timeout: 5000,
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

const RECENT_DISPATCH_DELIVERIES = new Map<string, number>();
const SERVER_DEDUP_TTL_MS = 10 * 60 * 1000;

function isDeterministicAlertTag(tag: string): boolean {
  return tag.startsWith('lecture_') || tag.startsWith('quiz_') || tag.startsWith('ann_');
}

function pruneRecentDispatchDeliveries(nowMs: number) {
  if (RECENT_DISPATCH_DELIVERIES.size < 500) return;
  for (const [k, ts] of RECENT_DISPATCH_DELIVERIES.entries()) {
    if (nowMs - ts > SERVER_DEDUP_TTL_MS) {
      RECENT_DISPATCH_DELIVERIES.delete(k);
    }
  }
}

export async function dispatchFreeMultiChannelNotification(
  input: MultiChannelDispatchInput
): Promise<MultiChannelDispatchResult> {
  const title = input.title.trim().slice(0, 120);
  const body = input.body.trim().slice(0, 500);
  const relUrl = input.url.trim().startsWith('/') ? input.url.trim() : '/#/';
  const fullUrl = buildAbsoluteTargetUrl(relUrl, input.appOrigin);
  const tag = (input.tag || `zulfi-${Date.now()}`).slice(0, 80);
  const deterministic = isDeterministicAlertTag(tag);
  const nowMs = Date.now();
  pruneRecentDispatchDeliveries(nowMs);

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
      if (deterministic) {
        const deliveryKey = `${tag}::${sub.endpoint}`;
        const prevTs = RECENT_DISPATCH_DELIVERIES.get(deliveryKey);
        if (prevTs && nowMs - prevTs < SERVER_DEDUP_TTL_MS) {
          continue;
        }
      }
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
    const results = await runWithConcurrency(entries, 50, async (entry) => {
      try {
        await sendWithTimeout(entry.sub, payloadJson, vapid);
        if (deterministic) {
          RECENT_DISPATCH_DELIVERIES.set(`${tag}::${entry.sub.endpoint}`, Date.now());
        }
        return { ok: true as const, docId: entry.docId, endpoint: entry.sub.endpoint };
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false as const,
          docId: entry.docId,
          endpoint: entry.sub.endpoint,
          statusCode,
          message,
        };
      }
    });

    const getProviderLabel = (endpoint: string) => {
      const lower = endpoint.toLowerCase();
      if (lower.includes('fcm.googleapis.com') || lower.includes('android.googleapis.com')) {
        return 'Android/Chrome';
      }
      if (lower.includes('push.apple.com')) {
        return 'Apple iOS/Safari';
      }
      if (lower.includes('notify.windows.com')) {
        return 'Edge/Windows';
      }
      if (lower.includes('updates.push.services.mozilla.com')) {
        return 'Firefox';
      }
      return 'WebPush';
    };

    for (const r of results) {
      if (r.ok) {
        webPushSent += 1;
      } else {
        webPushFailed += 1;
        const msgLower = (r.message || '').toLowerCase();
        const isVapidMismatch =
          r.statusCode === 401 ||
          r.statusCode === 403 ||
          (r.statusCode === 400 &&
            (msgLower.includes('vapid') ||
              msgLower.includes('mismatch') ||
              msgLower.includes('badjwttoken')));
        if (r.statusCode === 404 || r.statusCode === 410 || (isVapidMismatch && vapid.persistent)) {
          staleDocIds.push(r.docId);
        }
        if (webPushErrorsSet.size < 3 && r.message) {
          const provider = getProviderLabel(r.endpoint);
          webPushErrorsSet.add(
            isVapidMismatch
              ? `جهاز (${provider}) مسجّل بمفتاح إشعارات قديم ويحتاج لفتح المنصة مرة واحدة لتحديث الربط تلقائياً.`
              : r.statusCode
              ? `${provider} HTTP ${r.statusCode}: ${r.message.slice(0, 80)}`
              : `${provider}: ${r.message.slice(0, 80)}`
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

interface TargetSubscription {
  docId: string;
  token: string;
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
  const [{ cert, getApp, getApps, initializeApp }, { FieldValue, getFirestore, Timestamp }, { getMessaging }] =
    await Promise.all([
      import('firebase-admin/app'),
      import('firebase-admin/firestore'),
      import('firebase-admin/messaging'),
    ]);

  const { projectId, databaseId } = getResolvedProjectInfo();
  const app = (() => {
    if (getApps().length > 0) return getApp();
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
        // Fall back
      }
    }
    return projectId ? initializeApp({ projectId }) : initializeApp();
  })();

  const db = databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);

  const sendMulticastWithCleanup = async (
    targets: TargetSubscription[],
    payload: {
      title: string;
      body: string;
      url: string;
      tag: string;
      kind: string;
      refId: string;
    }
  ): Promise<{ sentCount: number; failedCount: number }> => {
    if (targets.length === 0) return { sentCount: 0, failedCount: 0 };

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
  };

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

  const dueLectures = lecturesSnap.docs.filter((doc) => {
    const data = doc.data();
    return data.isPublished === true && data.notifyStudents !== false;
  });
  const dueQuizzes = quizzesSnap.docs.filter((doc) => {
    const data = doc.data();
    return data.isPublished === true && data.notifyStudents !== false;
  });

  const cohortCache = new Map<string, TargetSubscription[]>();
  const getTargets = async (cohortId: string) => {
    const cached = cohortCache.get(cohortId);
    if (cached) return cached;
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
    cohortCache.set(cohortId, targets);
    return targets;
  };

  const cohortSentRefsCache = new Map<string, Set<string>>();
  const isLoggedInCohortMeta = async (cohortId: string, refKey: string): Promise<boolean> => {
    let set = cohortSentRefsCache.get(cohortId);
    if (!set) {
      set = new Set<string>();
      const safeId = cohortId.replace(/[^a-zA-Z0-9_-]/g, '_');
      const metaDocId = `notif_${safeId}`.slice(0, 128);
      const snap = await db.collection('lectures').doc(metaDocId).get().catch(() => null);
      if (snap?.exists) {
        const rawSummary = String(snap.data()?.summary || '');
        const marker = '[[ZULFI_NOTIF_META]]';
        const idx = rawSummary.indexOf(marker);
        if (idx !== -1) {
          try {
            const parsed = JSON.parse(rawSummary.slice(idx + marker.length).trim()) as {
              s?: unknown;
            };
            if (Array.isArray(parsed?.s)) {
              for (const k of parsed.s) {
                if (typeof k === 'string') set.add(k);
              }
            }
          } catch {
            // Ignore malformed meta JSON
          }
        }
      }
      cohortSentRefsCache.set(cohortId, set);
    }
    return set.has(refKey);
  };

  const claimLogSlot = async (
    logId: string,
    payload: { kind: 'lecture' | 'quiz'; refId: string; cohortId: string; title: string }
  ) => {
    const logRef = db.collection('notificationLogs').doc(logId);
    try {
      await logRef.create({
        ...payload,
        sentCount: 0,
        failedCount: 0,
        sentAt: Timestamp.now(),
      });
      return logRef;
    } catch (err: unknown) {
      const code = String((err as { code?: unknown })?.code ?? '').toLowerCase();
      if (code === '6' || code.includes('already')) {
        return null;
      }
      throw err;
    }
  };

  const dispatchedItems: AutoDispatchSummary['dispatchedItems'] = [];
  let skippedAlreadySent = 0;

  for (const lecDoc of dueLectures) {
    const data = lecDoc.data();
    const cohortId = String(data.cohortId || '');
    if (!cohortId) continue;

    const logId = `lecture_${lecDoc.id}`;
    if (await isLoggedInCohortMeta(cohortId, logId)) {
      skippedAlreadySent += 1;
      continue;
    }

    const title = `محاضرة جديدة في ${String(data.subject || 'الأكاديمية')}`;
    const logRef = await claimLogSlot(logId, {
      kind: 'lecture',
      refId: lecDoc.id,
      cohortId,
      title,
    });
    if (!logRef) {
      skippedAlreadySent += 1;
      continue;
    }

    const body = `${String(data.title || 'محاضرة جديدة')} — أصبحت متاحة الآن للاستماع والمشاهدة.`;
    const url = `/#/lecture/${encodeURIComponent(lecDoc.id)}`;

    const targets = await getTargets(cohortId);
    const { sentCount, failedCount } = await sendMulticastWithCleanup(targets, {
      title,
      body,
      url,
      tag: logId,
      kind: 'lecture',
      refId: lecDoc.id,
    });

    await logRef.update({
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
    const data = quizDoc.data();
    const cohortId = String(data.cohortId || '');
    if (!cohortId) continue;

    const logId = `quiz_${quizDoc.id}`;
    if (await isLoggedInCohortMeta(cohortId, logId)) {
      skippedAlreadySent += 1;
      continue;
    }

    const title = 'اختبار متاح الآن في أكاديمية زلفى';
    const logRef = await claimLogSlot(logId, {
      kind: 'quiz',
      refId: quizDoc.id,
      cohortId,
      title,
    });
    if (!logRef) {
      skippedAlreadySent += 1;
      continue;
    }

    const body = `${String(data.title || 'اختبار جديد')} — يُغلق عند انتهاء المهلة المحددة.`;
    const url = `/#/quiz/${encodeURIComponent(quizDoc.id)}`;

    const targets = await getTargets(cohortId);
    const { sentCount, failedCount } = await sendMulticastWithCleanup(targets, {
      title,
      body,
      url,
      tag: logId,
      kind: 'quiz',
      refId: quizDoc.id,
    });

    await logRef.update({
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
