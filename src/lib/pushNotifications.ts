import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

const DEVICE_ID_STORAGE_KEY = 'zulfi_push_device_id';
const PUSH_SYNC_TTL_MS = 12 * 60 * 60 * 1000;

export interface PushSupportInfo {
  supported: boolean;
  pushManagerSupported: boolean;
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
  webPushActive?: boolean;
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
        webPushActive: Boolean(parsed.webPushActive),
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
      pushManagerSupported: false,
      needsIosInstall: false,
      permission: 'unsupported',
      vapidConfigured: true,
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
    supported: hasNotification,
    pushManagerSupported: hasNotification && hasSw && hasPush,
    needsIosInstall: isIos && !isStandalone,
    permission: hasNotification ? Notification.permission : 'unsupported',
    vapidConfigured: true,
  };
}

async function getActiveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined;
  try {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (existing) return existing;
    const readyPromise = navigator.serviceWorker.ready;
    const timeoutPromise = new Promise<undefined>((resolve) =>
      window.setTimeout(() => resolve(undefined), 3500)
    );
    return await Promise.race([readyPromise, timeoutPromise]);
  } catch {
    return undefined;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function fetchServerVapidPublicKey(): Promise<{
  publicKey: string;
  persistent: boolean;
  hasEnvTelegramToken: boolean;
} | null> {
  try {
    const resp = await fetch('/api/notifications/public-key', { method: 'GET' });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      publicKey?: string;
      persistent?: boolean;
      hasEnvTelegramToken?: boolean;
    };
    if (!data.publicKey) return null;
    return {
      publicKey: data.publicKey,
      persistent: Boolean(data.persistent),
      hasEnvTelegramToken: Boolean(data.hasEnvTelegramToken),
    };
  } catch {
    return null;
  }
}

export async function showLocalBrowserNotification(input: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  const targetUrl = input.url || '/#/';
  const tag = input.tag || `zulfi-${Date.now()}`;

  try {
    const swReg = await getActiveServiceWorkerRegistration();
    if (swReg && typeof swReg.showNotification === 'function') {
      await swReg.showNotification(input.title, {
        body: input.body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        dir: 'rtl',
        lang: 'ar',
        tag,
        data: { url: targetUrl },
      });
      return true;
    }
  } catch {
    // Fallback to window Notification API below
  }

  try {
    const n = new Notification(input.title, {
      body: input.body,
      icon: '/pwa-192x192.png',
      dir: 'rtl',
      lang: 'ar',
      tag,
    });
    n.onclick = () => {
      window.focus();
      if (targetUrl.startsWith('/#/')) {
        window.location.hash = targetUrl.slice(1);
      }
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

export type EnablePushResult =
  | { status: 'enabled'; backgroundPush: boolean }
  | { status: 'denied' }
  | { status: 'unsupported' }
  | { status: 'needs_ios_install' };

export async function enableStudentPushNotifications(input: {
  uid: string;
  cohortId: string;
  silentTestNotice?: boolean;
}): Promise<EnablePushResult> {
  const info = getPushSupportInfo();
  if (info.needsIosInstall) return { status: 'needs_ios_install' };
  if (!info.supported) return { status: 'unsupported' };
  if (!input.cohortId) return { status: 'unsupported' };

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (permission !== 'granted') {
    return { status: 'denied' };
  }

  let backgroundPushSaved = false;

  try {
    if (info.pushManagerSupported) {
      const [swReg, keyInfo] = await Promise.all([
        getActiveServiceWorkerRegistration(),
        fetchServerVapidPublicKey(),
      ]);

      if (swReg && swReg.pushManager && keyInfo?.publicKey) {
        const appServerKey = urlBase64ToUint8Array(keyInfo.publicKey);
        let sub = await swReg.pushManager.getSubscription();

        if (sub) {
          const currentKeyBuf = sub.options?.applicationServerKey;
          const currentKeyB64 = arrayBufferToBase64Url(currentKeyBuf || null);
          if (currentKeyB64 && currentKeyB64 !== keyInfo.publicKey) {
            await sub.unsubscribe().catch(() => {});
            sub = null;
          }
        }

        if (!sub) {
          sub = await swReg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey,
          });
        }

        const subJson = sub.toJSON();
        const endpoint = sub.endpoint || subJson.endpoint || '';
        const p256dh = subJson.keys?.p256dh || '';
        const authKey = subJson.keys?.auth || '';

        if (endpoint && p256dh && authKey) {
          const compactToken = JSON.stringify({
            e: endpoint,
            p: p256dh,
            a: authKey,
          });

          if (compactToken.length >= 20 && compactToken.length <= 512) {
            const subDocId = getSubscriptionDocId(input.uid);
            const subRef = doc(db, 'pushSubscriptions', subDocId);
            const platform = detectPlatform();

            try {
              const existing = await getDoc(subRef);
              if (existing.exists()) {
                await updateDoc(subRef, {
                  cohortId: input.cohortId,
                  token: compactToken,
                  platform,
                  enabled: true,
                  updatedAt: serverTimestamp(),
                });
              } else {
                await setDoc(subRef, {
                  uid: input.uid,
                  cohortId: input.cohortId,
                  token: compactToken,
                  platform,
                  enabled: true,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              }
              backgroundPushSaved = true;
            } catch (err) {
              handleFirestoreError(err, OperationType.WRITE, `pushSubscriptions/${subDocId}`);
            }
          }
        }
      }
    }
  } catch {
    // Keep browser notifications enabled even if background PushManager is blocked (e.g. iframe)
  }

  writeLocalPushSyncState(input.uid, {
    enabled: true,
    cohortId: input.cohortId,
    syncedAt: Date.now(),
    webPushActive: backgroundPushSaved,
  });

  if (!input.silentTestNotice) {
    void showLocalBrowserNotification({
      title: 'أكاديمية زلفى للعلم الشرعي',
      body: backgroundPushSaved
        ? 'تم تفعيل إشعارات المحاضرات والاختبارات بنجاح لهذا الجهاز.'
        : 'تم تفعيل تنبيهات المتصفح داخل المنصة بنجاح.',
      url: '/#/',
      tag: 'zulfi-activation-ok',
    });
  }

  return { status: 'enabled', backgroundPush: backgroundPushSaved };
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
    const swReg = await getActiveServiceWorkerRegistration();
    const sub = await swReg?.pushManager?.getSubscription();
    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
  } catch {
    // Ignore client unsubscribe errors
  }

  writeLocalPushSyncState(uid, {
    enabled: false,
    cohortId: cached?.cohortId || '',
    syncedAt: Date.now(),
    webPushActive: false,
  });
}

export async function syncPushSubscriptionIfGranted(input: {
  uid: string;
  cohortId: string;
}): Promise<void> {
  if (!input.uid || !input.cohortId) return;
  const info = getPushSupportInfo();
  if (!info.supported || info.permission !== 'granted') return;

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
    cached.webPushActive &&
    Date.now() - cached.syncedAt < PUSH_SYNC_TTL_MS
  ) {
    return;
  }

  await enableStudentPushNotifications({
    ...input,
    silentTestNotice: true,
  }).catch(() => {});
}

export async function subscribeForegroundPushMessages(
  _onMessageReceived: (payload: ForegroundPushPayload) => void
): Promise<() => void> {
  // Foreground and scheduled release notices are handled directly via App.tsx release watcher + service worker push events
  return () => {};
}

export interface FreeBroadcastResponse {
  ok: boolean;
  mode: 'broadcast';
  webPushSent: number;
  webPushFailed: number;
  webPushTotal: number;
  staleDocIds: string[];
  ntfySent: number;
  ntfyFailed: number;
  ntfyErrors: string[];
  telegramSent: number;
  telegramFailed: number;
  telegramErrors: string[];
}

export async function dispatchFreeBroadcast(payload: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  webPushTargets: Array<{ docId: string; token: string }>;
  ntfyTopics: string[];
  telegramTargets: Array<{ chatId: string; botToken?: string }>;
}): Promise<FreeBroadcastResponse> {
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
    body: JSON.stringify({
      action: 'broadcast',
      title: payload.title,
      body: payload.body,
      url: payload.url || '/#/',
      appOrigin: typeof window !== 'undefined' ? window.location.origin : '',
      tag: payload.tag,
      webPushTargets: payload.webPushTargets,
      ntfyTopics: payload.ntfyTopics,
      telegramTargets: payload.telegramTargets,
    }),
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(
      typeof data.error === 'string' && data.error
        ? data.error
        : `تعذر إرسال الإشعارات حالياً (HTTP ${resp.status}).`
    );
  }
  return data as unknown as FreeBroadcastResponse;
}

export async function fetchAdminVapidKeyPair(): Promise<{
  publicKey: string;
  privateKey: string;
  persistent: boolean;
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
    body: JSON.stringify({ action: 'get-vapid-pair' }),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(
      typeof data.error === 'string' && data.error
        ? data.error
        : 'تعذر جلب مفاتيح VAPID.'
    );
  }
  return {
    publicKey: String(data.publicKey || ''),
    privateKey: String(data.privateKey || ''),
    persistent: Boolean(data.persistent),
  };
}
