import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import webPushPkg, { type PushSubscription as WebPushSubscription } from 'web-push';

const webPush =
  (webPushPkg as unknown as { default?: typeof webPushPkg }).default || webPushPkg;

interface TargetSubscription {
  docId: string;
  token: string;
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

function sendWebPushWithTimeout(
  sub: WebPushSubscription,
  payloadJson: string,
  vapid: { subject: string; publicKey: string; privateKey: string }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Push endpoint timed out'));
    }, 6000);

    webPush
      .sendNotification(sub, payloadJson, {
        TTL: 86400,
        urgency: 'high',
        timeout: 5500,
        vapidDetails: vapid,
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

export const dispatchScheduledAcademyNotifications = onSchedule(
  {
    schedule: 'every 5 minutes',
    timeZone: 'Africa/Cairo',
    region: 'europe-west1',
    memory: '256MiB',
    timeoutSeconds: 60,
    maxInstances: 1,
    retryCount: 0,
  },
  async () => {
    const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || '';
    const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || '';
    const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@zulfa.academy';

    if (!publicKey || !privateKey) {
      logger.error(
        'Missing VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY in functions environment variables.'
      );
      return;
    }

    const vapid = { subject, publicKey, privateKey };
    const app = getApps().length > 0 ? getApp() : initializeApp();
    const databaseId = process.env.FIREBASE_DATABASE_ID?.trim() || '(default)';
    const db =
      databaseId && databaseId !== '(default)'
        ? getFirestore(app, databaseId)
        : getFirestore(app);

    const nowMs = Date.now();
    const startTs = Timestamp.fromMillis(nowMs - 12 * 60 * 60 * 1000);
    const endTs = Timestamp.fromMillis(nowMs + 60 * 1000);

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

    const dueLectures = lecturesSnap.docs.filter((d) => {
      const data = d.data();
      return data.isPublished === true && data.notifyStudents !== false;
    });
    const dueQuizzes = quizzesSnap.docs.filter((d) => {
      const data = d.data();
      if (data.isPublished !== true || data.notifyStudents === false) return false;
      const closeMs =
        data.closeTimestamp && typeof data.closeTimestamp.toMillis === 'function'
          ? data.closeTimestamp.toMillis()
          : Date.parse(String(data.closeAt || ''));
      return !Number.isFinite(closeMs) || closeMs > nowMs;
    });

    if (dueLectures.length === 0 && dueQuizzes.length === 0) {
      return;
    }

    const cohortCache = new Map<string, TargetSubscription[]>();
    const getTargets = async (cohortId: string): Promise<TargetSubscription[]> => {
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

    const sendToTargets = async (
      targets: TargetSubscription[],
      payload: { title: string; body: string; url: string; tag: string }
    ): Promise<{ sentCount: number; failedCount: number }> => {
      const uniqueSubs = new Map<string, { docId: string; sub: WebPushSubscription }>();
      for (const item of targets) {
        const sub = parseWebPushSubscription(item.token);
        if (sub && !uniqueSubs.has(sub.endpoint)) {
          uniqueSubs.set(sub.endpoint, { docId: item.docId, sub });
        }
      }

      if (uniqueSubs.size === 0) {
        return { sentCount: 0, failedCount: 0 };
      }

      const payloadJson = JSON.stringify(payload);
      const entries = Array.from(uniqueSubs.values());
      const results = await runWithConcurrency(entries, 30, async (entry) => {
        try {
          await sendWebPushWithTimeout(entry.sub, payloadJson, vapid);
          return { ok: true as const, docId: entry.docId };
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          return { ok: false as const, docId: entry.docId, statusCode };
        }
      });

      let sentCount = 0;
      let failedCount = 0;
      const staleDocIds: string[] = [];

      for (const r of results) {
        if (r.ok) {
          sentCount += 1;
        } else {
          failedCount += 1;
          if (r.statusCode === 404 || r.statusCode === 410) {
            staleDocIds.push(r.docId);
          }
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

    const claimLogSlot = async (
      logId: string,
      data: { kind: 'lecture' | 'quiz'; refId: string; cohortId: string; title: string }
    ): Promise<FirebaseFirestore.DocumentReference | null> => {
      const logRef = db.collection('notificationLogs').doc(logId);
      try {
        await logRef.create({
          ...data,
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

    let dispatchedLectures = 0;
    let dispatchedQuizzes = 0;

    for (const lecDoc of dueLectures) {
      const data = lecDoc.data();
      const cohortId = String(data.cohortId || '');
      if (!cohortId) continue;

      const logId = `lecture_${lecDoc.id}`;
      if (await isLoggedInCohortMeta(cohortId, logId)) continue;
      const title = `محاضرة جديدة في ${String(data.subject || 'الأكاديمية')}`;
      const logRef = await claimLogSlot(logId, {
        kind: 'lecture',
        refId: lecDoc.id,
        cohortId,
        title,
      });
      if (!logRef) continue;

      const body = `${String(data.title || 'محاضرة جديدة')} — أصبحت متاحة الآن للاستماع والمشاهدة.`;
      const url = `/#/lecture/${encodeURIComponent(lecDoc.id)}`;
      const targets = await getTargets(cohortId);
      const { sentCount, failedCount } = await sendToTargets(targets, {
        title,
        body,
        url,
        tag: logId,
      });

      await logRef.update({
        sentCount,
        failedCount,
        sentAt: Timestamp.now(),
      });
      dispatchedLectures += 1;
    }

    for (const quizDoc of dueQuizzes) {
      const data = quizDoc.data();
      const cohortId = String(data.cohortId || '');
      if (!cohortId) continue;

      const logId = `quiz_${quizDoc.id}`;
      if (await isLoggedInCohortMeta(cohortId, logId)) continue;
      const title = 'اختبار متاح الآن في أكاديمية زلفى';
      const logRef = await claimLogSlot(logId, {
        kind: 'quiz',
        refId: quizDoc.id,
        cohortId,
        title,
      });
      if (!logRef) continue;

      const body = `${String(data.title || 'اختبار جديد')} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`;
      const url = `/#/quiz/${encodeURIComponent(quizDoc.id)}`;
      const targets = await getTargets(cohortId);
      const { sentCount, failedCount } = await sendToTargets(targets, {
        title,
        body,
        url,
        tag: logId,
      });

      await logRef.update({
        sentCount,
        failedCount,
        sentAt: Timestamp.now(),
      });
      dispatchedQuizzes += 1;
    }

    logger.info('Scheduled academy notifications finished', {
      dueLectures: dueLectures.length,
      dueQuizzes: dueQuizzes.length,
      dispatchedLectures,
      dispatchedQuizzes,
    });
  }
);
