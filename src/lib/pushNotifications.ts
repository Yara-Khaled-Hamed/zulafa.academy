import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { app, auth, db, handleFirestoreError, OperationType } from './firebase';

const VAPID_KEY = (import.meta.env.VITE_FIREBASE_VAPID_KEY || '').trim();
const DEVICE_ID_STORAGE_KEY = 'zulfi_push_device_id';
const PUSH_SYNC_TTL_MS = 24 * 60 * 60 * 1000;

export interface PushSupportInfo {
  supported: boolean;
  needsIosInstall: boolean;
  permission: NotificationPermission | 'unsupported';
  vapidConfigured: boolean;
}

export interface ForegroundPushPayload {
  title: string;
  body: string;
  url: string;
}

interface LocalPushSyncState {
  enabled: boolean;
  cohortId: string;
  syncedAt: number;
}

function getPushSyncKey(uid: string): string {
  return `zulfi_push_sync_${uid}`;
}

export function readLocalPushSyncState(uid: string): LocalPushSyncState | null {
  try {
    const raw = localStorage.getItem(getPushSyncKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalPushSyncState>;
    if (typeof parsed.enabled === 'boolean' && typeof parsed.cohortId === 'string') {
      return {
        enabled: parsed.enabled,
        cohortId: parsed.cohortId,
        syncedAt: typeof parsed.syncedAt === 'number' ? parsed.syncedAt : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeLocalPushSyncState(uid: string, state: LocalPushSyncState) {
  try {
    localStorage.setItem(getPushSyncKey(uid), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{6,32}$/.test(existing)) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return 'web01';
  }
}

function getSubscriptionDocId(uid: string): string {
  return `${uid}_${getOrCreateDeviceId()}`.slice(0, 128);
}

function detectPlatform(): 'web' | 'ios-pwa' | 'android-pwa' {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'web';
  const ua = navigator.userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const navWithStandalone = navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean(navWithStandalone.standalone);

  if (isIos && isStandalone) return 'ios-pwa';
  if (isAndroid && isStandalone) return 'android-pwa';
  return 'web';
}

export function getPushSupportInfo(): PushSupportInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      needsIosInstall: false,
      permission: 'unsupported',
      vapidConfigured: Boolean(VAPID_KEY),
    };
  }

  const ua = navigator.userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const navWithStandalone = navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean(navWithStandalone.standalone);

  const hasNotification = 'Notification' in window;
  const hasSw = 'serviceWorker' in navigator;
  const hasPush = 'PushManager' in window;

  return {
    supported: hasNotification && hasSw && hasPush,
    needsIosInstall: isIos && !isStandalone,
    permission: hasNotification ? Notification.permission : 'unsupported',
    vapidConfigured: Boolean(VAPID_KEY),
  };
}

async function getActiveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined;
  try {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (existing) return existing;
    const readyPromise = navigator.serviceWorker.ready;
    const timeoutPromise = new Promise<undefined>((resolve) =>
      window.setTimeout(() => resolve(undefined), 4000)
    );
    return await Promise.race([readyPromise, timeoutPromise]);
  } catch {
    return undefined;
  }
}

export type EnablePushResult =
  | { status: 'enabled' }
  | { status: 'denied' }
  | { status: 'unsupported' }
  | { status: 'needs_ios_install' }
  | { status: 'missing_vapid' };

export async function enableStudentPushNotifications(input: {
  uid: string;
  cohortId: string;
}): Promise<EnablePushResult> {
  const info = getPushSupportInfo();
  if (info.needsIosInstall) return { status: 'needs_ios_install' };
  if (!info.supported) return { status: 'unsupported' };
  if (!info.vapidConfigured) return { status: 'missing_vapid' };
  if (!input.cohortId) return { status: 'unsupported' };

  const messagingMod = await import('firebase/messaging');
  const fcmSupported = await messagingMod.isSupported().catch(() => false);
  if (!fcmSupported) return { status: 'unsupported' };

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (permission !== 'granted') {
    return { status: 'denied' };
  }

  const swReg = await getActiveServiceWorkerRegistration();
  const messaging = messagingMod.getMessaging(app);
  const token = await messagingMod.getToken(messaging, {
    vapidKey: VAPID_KEY,
    ...(swReg ? { serviceWorkerRegistration: swReg } : {}),
  });

  if (!token || token.length < 20) {
    throw new Error('تعذر الحصول على رمز إشعارات صالح من المتصفح.');
  }

  const subDocId = getSubscriptionDocId(input.uid);
  const subRef = doc(db, 'pushSubscriptions', subDocId);
  const platform = detectPlatform();

  try {
    const existing = await getDoc(subRef);
    if (existing.exists()) {
      await updateDoc(subRef, {
        cohortId: input.cohortId,
        token,
        platform,
        enabled: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(subRef, {
        uid: input.uid,
        cohortId: input.cohortId,
        token,
        platform,
        enabled: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `pushSubscriptions/${subDocId}`);
  }

  writeLocalPushSyncState(input.uid, {
    enabled: true,
    cohortId: input.cohortId,
    syncedAt: Date.now(),
  });

  return { status: 'enabled' };
}

export async function disableStudentPushNotifications(uid: string): Promise<void> {
  const subDocId = getSubscriptionDocId(uid);
  const subRef = doc(db, 'pushSubscriptions', subDocId);
  const cached = readLocalPushSyncState(uid);

  try {
    const existing = await getDoc(subRef);
    if (existing.exists()) {
      await updateDoc(subRef, {
        enabled: false,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `pushSubscriptions/${subDocId}`);
  }

  try {
    const messagingMod = await import('firebase/messaging');
    if (await messagingMod.isSupported().catch(() => false)) {
      await messagingMod.deleteToken(messagingMod.getMessaging(app)).catch(() => {});
    }
  } catch {
    // Ignore client token cleanup failure
  }

  writeLocalPushSyncState(uid, {
    enabled: false,
    cohortId: cached?.cohortId || '',
    syncedAt: Date.now(),
  });
}

export async function syncPushSubscriptionIfGranted(input: {
  uid: string;
  cohortId: string;
}): Promise<void> {
  if (!input.uid || !input.cohortId) return;
  const info = getPushSupportInfo();
  if (!info.supported || info.permission !== 'granted' || !info.vapidConfigured) return;

  const cached = readLocalPushSyncState(input.uid);
  if (
    cached &&
    cached.enabled === false &&
    Date.now() - cached.syncedAt < PUSH_SYNC_TTL_MS
  ) {
    return;
  }
  if (
    cached &&
    cached.enabled === true &&
    cached.cohortId === input.cohortId &&
    Date.now() - cached.syncedAt < PUSH_SYNC_TTL_MS
  ) {
    return;
  }

  await enableStudentPushNotifications(input).catch(() => {});
}

export async function subscribeForegroundPushMessages(
  onMessageReceived: (payload: ForegroundPushPayload) => void
): Promise<() => void> {
  const info = getPushSupportInfo();
  if (!info.supported || info.permission !== 'granted' || !info.vapidConfigured) {
    return () => {};
  }

  let unsub: (() => void) | undefined;
  try {
    const messagingMod = await import('firebase/messaging');
    const supported = await messagingMod.isSupported().catch(() => false);
    if (!supported) return () => {};
    const messaging = messagingMod.getMessaging(app);
    unsub = messagingMod.onMessage(messaging, (payload) => {
      const title =
        payload.notification?.title ||
        payload.data?.title ||
        'تنبيه جديد من أكاديمية زلفى';
      const body =
        payload.notification?.body ||
        payload.data?.body ||
        'يتوفر درس أو اختبار جديد الآن.';
      const url = payload.data?.url || '/#/';
      onMessageReceived({ title, body, url });
    });
  } catch {
    return () => {};
  }

  return () => {
    unsub?.();
  };
}

export async function dispatchAdminNotifications(
  payload:
    | { action: 'auto' }
    | { action: 'manual'; cohortId: string; title: string; body: string; url?: string }
): Promise<{
  ok: boolean;
  mode: 'auto' | 'manual';
  sentCount?: number;
  failedCount?: number;
  totalTargets?: number;
  checkedLectures?: number;
  checkedQuizzes?: number;
  dispatchedItems?: Array<{
    kind: 'lecture' | 'quiz';
    refId: string;
    cohortId: string;
    title: string;
    sentCount: number;
    failedCount: number;
  }>;
  skippedAlreadySent?: number;
  error?: string;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('يجب تسجيل الدخول كمشرف أولاً.');
  }
  const idToken = await currentUser.getIdToken();
  const resp = await fetch('/api/notifications/dispatch', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    if (resp.status === 404) {
      throw new Error(
        'خدمة إرسال الإشعارات (/api/notifications/dispatch) غير منشورة على هذا الرابط بعد. يرجى رفع التحديثات إلى GitHub وإعادة النشر.'
      );
    }
    throw new Error(
      typeof data.error === 'string' && data.error
        ? data.error
        : `تعذر إرسال الإشعارات حالياً (HTTP ${resp.status}).`
    );
  }
  return data as ReturnType<typeof dispatchAdminNotifications> extends Promise<infer T>
    ? T
    : never;
}
