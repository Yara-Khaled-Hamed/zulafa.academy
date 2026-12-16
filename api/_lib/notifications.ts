import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

const BOOTSTRAPPED_ADMIN_EMAIL = 'yarakhaledweschool@gmail.com';
const INVALID_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

interface AppletConfigFile {
  projectId?: string;
  firestoreDatabaseId?: string;
}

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
    '';
  return { projectId, databaseId };
}

export function getAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  const { projectId } = getResolvedProjectInfo();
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

function timingSafeMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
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

    const db = getAdminDb();
    const [adminEmailSnap, adminUidSnap] = await Promise.all([
      email ? db.collection('adminEmails').doc(email).get() : Promise.resolve(null),
      db.collection('admins').doc(decoded.uid).get(),
    ]);

    if ((adminEmailSnap && adminEmailSnap.exists) || adminUidSnap.exists) {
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
        'استضافة الموقع الحالية لا تملك بيانات اعتماد Google Cloud تلقائياً (ADC). للتشغيل على Vercel يلزم ربط Google Cloud OIDC أو تشغيل الخادم على Firebase App Hosting / Cloud Run.',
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
        'الخادم لا يملك صلاحية IAM في مشروع Firebase. تأكد من تفعيل Cloud Messaging API ومنح حساب الخدمة صلاحيتي Cloud Datastore User و Firebase Cloud Messaging Admin.',
    };
  }

  if (lower.includes('not been used in project') || lower.includes('is disabled')) {
    return {
      status: 503,
      error:
        'خدمة Firebase Cloud Messaging API غير مفعّلة في مشروع Google Cloud بعد. يرجى تفعيلها من لوحة Google Cloud.',
    };
  }

  return {
    status: 500,
    error: `تعذر تنفيذ إرسال الإشعارات حالياً (${code || raw.slice(0, 120)}).`,
  };
}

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

  const uniqueMap = new Map<string, TargetSubscription>();
  for (const t of targets) {
    if (t.token && !uniqueMap.has(t.token)) {
      uniqueMap.set(t.token, t);
    }
  }
  const uniqueTargets = Array.from(uniqueMap.values());
  const messaging = getMessaging(app);

  let sentCount = 0;
  let failedCount = 0;
  const staleDocIds: string[] = [];

  for (let i = 0; i < uniqueTargets.length; i += 500) {
    const chunk = uniqueTargets.slice(i, i + 500);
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
      webpush: {
        headers: {
          Urgency: 'high',
          TTL: '86400',
        },
        fcmOptions: {
          link: payload.url,
        },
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
  // 4-hour lookback + 2-minute lookahead absorbs cron jitter reliably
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

export async function dispatchManualCohortNotification(input: {
  cohortId: string;
  title: string;
  body: string;
  url?: string;
}): Promise<{
  cohortId: string;
  totalTargets: number;
  sentCount: number;
  failedCount: number;
}> {
  const app = getAdminApp();
  const db = getAdminDb();

  const cohortId = input.cohortId.trim() || 'all';
  const title = input.title.trim().slice(0, 120);
  const body = input.body.trim().slice(0, 300);
  const url = input.url?.trim().startsWith('/') ? input.url.trim() : '/#/';

  const targets = await fetchCohortSubscriptions(db, cohortId);
  const logId = `manual_${Date.now()}`;
  const { sentCount, failedCount } = await sendMulticastWithCleanup(db, app, targets, {
    title,
    body,
    url,
    tag: logId,
    kind: 'manual',
    refId: logId,
  });

  await db.collection('notificationLogs').doc(logId).set({
    kind: 'manual',
    refId: logId,
    cohortId,
    title,
    sentCount,
    failedCount,
    sentAt: Timestamp.now(),
  });

  return {
    cohortId,
    totalTargets: targets.length,
    sentCount,
    failedCount,
  };
}
