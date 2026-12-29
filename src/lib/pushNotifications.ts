import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  disableStalePushSubscriptions,
  fetchCohortNotificationMeta,
  listPushSubscriptionsForCohort,
  saveCohortNotificationMeta,
} from './academyService';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type { Lecture, PushSubscriptionRecord, Quiz } from '../types/academy';

const DEVICE_ID_STORAGE_KEY = 'zulfi_push_device_id';
const PUSH_SYNC_TTL_MS = 12 * 60 * 60 * 1000;
export const EXISTING_STUDENTS_NOTIF_CUTOFF_MS = Date.parse('2026-12-17T07:25:00.000Z');
const DISPATCHED_REFS_KEY = 'zulfi_admin_dispatched_refs_v1';
const inFlightPushSyncByUid = new Map<string, Promise<void>>();
const inFlightDispatchRefs = new Set<string>();

export interface PushSupportInfo {
  supported: boolean;
  pushManagerSupported: boolean;
  isStandalone: boolean;
  needsIosInstall: boolean;
  inAppBrowser: boolean;
  permission: NotificationPermission | 'unsupported';
  vapidConfigured: boolean;
}

export function isInstalledPwaApp(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const navWithStandalone = navigator as Navigator & { standalone?: boolean };
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: fullscreen)').matches ||
      Boolean(navWithStandalone.standalone)
  );
}

export interface ForegroundPushPayload {
  id?: string;
  title: string;
  body: string;
  url: string;
}

interface LocalPushSyncState {
  enabled: boolean;
  cohortId: string;
  syncedAt: number;
  webPushActive?: boolean;
  vapidPublicKey?: string;
  explicitlyDisabled?: boolean;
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
        vapidPublicKey: typeof parsed.vapidPublicKey === 'string' ? parsed.vapidPublicKey : '',
        explicitlyDisabled: Boolean(parsed.explicitlyDisabled),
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

export function getSubscriptionDocId(uid: string): string {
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

function detectInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|Telegram|WhatsApp|Snapchat|Line\/|MicroMessenger|\bwv\b/i.test(ua);
}

export function getPushSupportInfo(): PushSupportInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      pushManagerSupported: false,
      isStandalone: false,
      needsIosInstall: false,
      inAppBrowser: false,
      permission: 'unsupported',
      vapidConfigured: true,
    };
  }

  const ua = navigator.userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = isInstalledPwaApp();

  const hasNotification = 'Notification' in window;
  const hasSw = 'serviceWorker' in navigator;
  const hasPush = 'PushManager' in window;

  return {
    supported: isStandalone && hasNotification,
    pushManagerSupported: isStandalone && hasNotification && hasSw && hasPush,
    isStandalone,
    needsIosInstall: isIos && !isStandalone,
    inAppBrowser: detectInAppBrowser(),
    permission: hasNotification ? Notification.permission : 'unsupported',
    vapidConfigured: true,
  };
}

async function waitForServiceWorkerActive(
  reg: ServiceWorkerRegistration | undefined,
  timeoutMs = 10000
): Promise<ServiceWorkerRegistration | undefined> {
  if (!reg) return undefined;
  if (reg.active) return reg;
  const worker = reg.installing || reg.waiting;
  if (!worker) {
    const readyReg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), timeoutMs)),
    ]);
    return readyReg?.active ? readyReg : undefined;
  }

  return new Promise<ServiceWorkerRegistration | undefined>((resolve) => {
    let settled = false;
    const done = (result: ServiceWorkerRegistration | undefined) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      worker.removeEventListener('statechange', onState);
      resolve(result);
    };
    const onState = () => {
      if (worker.state === 'activated' || reg.active) {
        done(reg);
      } else if (worker.state === 'redundant') {
        done(undefined);
      }
    };
    const timer = window.setTimeout(() => done(reg.active ? reg : undefined), timeoutMs);
    worker.addEventListener('statechange', onState);
  });
}

async function isScriptAvailable(url: string): Promise<boolean> {
  try {
    const resp = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    const ct = resp.headers.get('content-type') || '';
    return resp.ok && /javascript|ecmascript/i.test(ct);
  } catch {
    return false;
  }
}

async function getActiveServiceWorkerRegistration(
  checkForUpdate = false
): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined;
  try {
    let reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), 1500)),
      ]);
    }

    if (reg) {
      if (checkForUpdate) {
        void reg.update().catch(() => {});
      }
    } else {
      const swUrl = (await isScriptAvailable('/sw.js')) ? '/sw.js' : '/push-sw.js';
      reg = await navigator.serviceWorker.register(swUrl, { scope: '/' }).catch(() => undefined);
    }

    if (!reg) {
      reg = await navigator.serviceWorker
        .register('/push-sw.js', { scope: '/' })
        .catch(() => undefined);
    }
    const activeReg = await waitForServiceWorkerActive(reg, 10000);
    if (activeReg?.active) return activeReg;

    const fallback = await navigator.serviceWorker
      .register('/push-sw.js', { scope: '/' })
      .catch(() => undefined);
    return await waitForServiceWorkerActive(fallback, 6000);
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

export type ServerVapidKeyLookupResult =
  | {
      ok: true;
      publicKey: string;
      persistent: boolean;
      hasEnvTelegramToken: boolean;
    }
  | {
      ok: false;
      status?: number;
      errorReason: string;
    };

export async function fetchServerVapidPublicKeyDetailed(): Promise<ServerVapidKeyLookupResult> {
  try {
    const resp = await fetch('/api/notifications/public-key', {
      method: 'GET',
      cache: 'no-store',
    });
    const text = await resp.text().catch(() => '');
    let parsed: {
      publicKey?: string;
      persistent?: boolean;
      hasEnvTelegramToken?: boolean;
      error?: string;
    } = {};
    try {
      parsed = text ? (JSON.parse(text) as typeof parsed) : {};
    } catch {
      parsed = {};
    }

    if (!resp.ok) {
      const serverMsg = typeof parsed.error === 'string' && parsed.error ? ` — ${parsed.error}` : '';
      return {
        ok: false,
        status: resp.status,
        errorReason: `تعذر جلب مفتاح الإشعارات (VAPID) من الخادم (HTTP ${resp.status}${serverMsg}).`,
      };
    }

    if (!parsed.publicKey) {
      return {
        ok: false,
        status: resp.status,
        errorReason: 'استجاب الخادم بدون مفتاح الإشعارات (VAPID). تأكد من تحديث النشر على الخادم.',
      };
    }

    return {
      ok: true,
      publicKey: parsed.publicKey,
      persistent: Boolean(parsed.persistent),
      hasEnvTelegramToken: Boolean(parsed.hasEnvTelegramToken),
    };
  } catch {
    return {
      ok: false,
      errorReason: 'تعذر الاتصال بخادم المنصة لجلب مفتاح الإشعارات (VAPID). تحقق من الاتصال بالإنترنت.',
    };
  }
}

export async function fetchServerVapidPublicKey(): Promise<{
  publicKey: string;
  persistent: boolean;
  hasEnvTelegramToken: boolean;
} | null> {
  const res = await fetchServerVapidPublicKeyDetailed();
  if (!res.ok) return null;
  return {
    publicKey: res.publicKey,
    persistent: res.persistent,
    hasEnvTelegramToken: res.hasEnvTelegramToken,
  };
}

function extractEndpointFromToken(rawToken?: string): string {
  if (!rawToken || typeof rawToken !== 'string') return '';
  try {
    const parsed = JSON.parse(rawToken) as { e?: string; endpoint?: string };
    return (parsed.e || parsed.endpoint || '').trim();
  } catch {
    return '';
  }
}

async function listMyPushSubscriptions(uid: string): Promise<PushSubscriptionRecord[]> {
  if (!uid || auth.currentUser?.uid !== uid) return [];
  try {
    const q = query(
      collection(db, 'pushSubscriptions'),
      where('uid', '==', uid),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<PushSubscriptionRecord, 'id'>),
    }));
  } catch {
    return [];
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
  const iconUrl = new URL('/pwa-192x192.png', window.location.origin).href;
  const badgeUrl = new URL('/notification-badge.png', window.location.origin).href;

  const swReg = await getActiveServiceWorkerRegistration().catch(() => undefined);
  if (swReg && typeof swReg.showNotification === 'function') {
    try {
      await swReg.showNotification(input.title, {
        body: input.body,
        icon: iconUrl,
        badge: badgeUrl,
        dir: 'rtl',
        lang: 'ar',
        tag,
        data: { url: targetUrl },
      });
      return true;
    } catch {
      try {
        await swReg.showNotification(input.title, {
          body: input.body,
          tag,
          data: { url: targetUrl },
        });
        return true;
      } catch {
        // Fallback to window Notification API below (desktop browsers only)
      }
    }
  }

  try {
    const n = new Notification(input.title, {
      body: input.body,
      icon: iconUrl,
      badge: badgeUrl,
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
  | { status: 'enabled'; backgroundPush: boolean; errorReason?: string }
  | { status: 'denied' }
  | { status: 'unsupported' }
  | { status: 'needs_ios_install' };

export async function enableStudentPushNotifications(input: {
  uid: string;
  cohortId: string;
  silentTestNotice?: boolean;
}): Promise<EnablePushResult> {
  const info = getPushSupportInfo();
  if (!info.isStandalone) return { status: 'unsupported' };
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
  let activeVapidPublicKey = '';
  let errorReason = '';

  try {
    if (!info.pushManagerSupported) {
      errorReason = 'المتصفح الحالي لا يدعم إشعارات الخلفية (PushManager).';
    } else {
      const [swReg, keyRes] = await Promise.all([
        getActiveServiceWorkerRegistration(true),
        fetchServerVapidPublicKeyDetailed(),
      ]);

      const keyInfo = keyRes.ok ? keyRes : null;
      if (keyInfo?.publicKey) {
        activeVapidPublicKey = keyInfo.publicKey;
      }

      if (!keyRes.ok) {
        errorReason = keyRes.errorReason;
      } else if (!keyInfo?.publicKey) {
        errorReason = 'تعذر جلب مفتاح الإشعارات (VAPID) من الخادم.';
      } else if (!swReg || !swReg.pushManager) {
        errorReason = 'خدمة الإشعارات في الخلفية غير جاهزة في هذا المتصفح.';
      } else {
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
          try {
            sub = await swReg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: appServerKey,
            });
          } catch (subErr) {
            // Retry once after unsubscribing any stale orphaned subscription
            const stale = await swReg.pushManager.getSubscription().catch(() => null);
            if (stale) {
              await stale.unsubscribe().catch(() => {});
              sub = await swReg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: appServerKey,
              });
            } else {
              throw subErr;
            }
          }
        }

        const subJson = sub.toJSON();
        const endpoint = sub.endpoint || subJson.endpoint || '';
        const p256dh = subJson.keys?.p256dh || '';
        const authKey = subJson.keys?.auth || '';

        if (!endpoint || !p256dh || !authKey) {
          errorReason = 'لم يُصدر المتصفح بيانات اشتراك مكتملة للإشعارات.';
        } else {
          const compactToken = JSON.stringify({
            e: endpoint,
            p: p256dh,
            a: authKey,
          });

          if (compactToken.length < 20 || compactToken.length > 2048) {
            errorReason = 'تعذر حفظ اشتراك هذا المتصفح بسبب طول رمز الاشتراك.';
          } else {
            const defaultSubDocId = getSubscriptionDocId(input.uid);
            const mySubs = await listMyPushSubscriptions(input.uid);
            const matchingEndpointDocs = mySubs.filter(
              (rec) => extractEndpointFromToken(rec.token) === endpoint
            );
            const targetSubDocId =
              matchingEndpointDocs.find((rec) => rec.id === defaultSubDocId)?.id ||
              matchingEndpointDocs[0]?.id ||
              defaultSubDocId;
            const subRef = doc(db, 'pushSubscriptions', targetSubDocId);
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

              // Clean up any duplicate active records sharing the exact same endpoint for this user
              const duplicateSameEndpoint = matchingEndpointDocs.filter(
                (rec) => rec.id !== targetSubDocId && rec.enabled === true
              );
              if (duplicateSameEndpoint.length > 0) {
                await Promise.all(
                  duplicateSameEndpoint.map((dup) =>
                    updateDoc(doc(db, 'pushSubscriptions', dup.id), {
                      enabled: false,
                      updatedAt: serverTimestamp(),
                    }).catch(() => {})
                  )
                );
              }
              backgroundPushSaved = true;
            } catch (err) {
              const fbCode =
                typeof (err as { code?: unknown })?.code === 'string'
                  ? String((err as { code?: string }).code)
                  : '';
              const rawMsg = err instanceof Error ? err.message : String(err);
              try {
                handleFirestoreError(err, OperationType.WRITE, `pushSubscriptions/${targetSubDocId}`);
              } catch {
                const lower = `${fbCode} ${rawMsg}`.toLowerCase();
                if (lower.includes('unavailable') || lower.includes('offline')) {
                  errorReason =
                    'تعذر الاتصال بقاعدة البيانات لحفظ اشتراك الجهاز. تحقق من اتصال الإنترنت ثم أعد المحاولة.';
                } else if (lower.includes('permission')) {
                  errorReason =
                    'تعذر حفظ اشتراك الجهاز في قاعدة البيانات لعدم توفر صلاحية الكتابة على هذه الدفعة.';
                } else {
                  errorReason = fbCode
                    ? `تعذر حفظ اشتراك الجهاز في قاعدة البيانات (${fbCode}).`
                    : 'تعذر حفظ اشتراك الجهاز في قاعدة البيانات.';
                }
              }
            }
          }
        }
      }
    }
  } catch (err) {
    if (!errorReason) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('push service')) {
        errorReason = 'تعذر الاتصال بخدمة إشعارات المتصفح. تأكد من فتح المنصة مباشرة عبر الرابط الرئيسي وليس داخل إطار معزول.';
      } else {
        errorReason = msg || 'تعذر تسجيل اشتراك الإشعارات لهذا الجهاز.';
      }
    }
  }

  writeLocalPushSyncState(input.uid, {
    enabled: backgroundPushSaved,
    cohortId: input.cohortId,
    syncedAt: Date.now(),
    webPushActive: backgroundPushSaved,
    vapidPublicKey: activeVapidPublicKey,
  });

  if (!input.silentTestNotice && backgroundPushSaved) {
    void showLocalBrowserNotification({
      title: 'أكاديمية زلفى للعلم الشرعي',
      body: 'تم تفعيل إشعارات المحاضرات والاختبارات بنجاح لهذا الجهاز.',
      url: '/#/',
      tag: 'zulfi-activation-ok',
    });
  }

  return {
    status: 'enabled',
    backgroundPush: backgroundPushSaved,
    ...(errorReason ? { errorReason } : {}),
  };
}

export interface DevicePushStatus {
  isStandalone: boolean;
  supported: boolean;
  pushManagerSupported: boolean;
  needsIosInstall: boolean;
  inAppBrowser: boolean;
  permission: NotificationPermission | 'unsupported';
  vapidConfigured: boolean;
  registeredInDb: boolean;
  enabledInDb: boolean;
  browserSubscribed: boolean;
  keyMatched: boolean;
  endpointMatched: boolean;
  readyForBackgroundPush: boolean;
  otherActiveCount: number;
  hasAnyActiveSubscription: boolean;
  cohortId?: string;
}

export async function getMyDevicePushStatus(uid: string): Promise<DevicePushStatus> {
  const info = getPushSupportInfo();
  const baseFail: DevicePushStatus = {
    ...info,
    registeredInDb: false,
    enabledInDb: false,
    browserSubscribed: false,
    keyMatched: false,
    endpointMatched: false,
    readyForBackgroundPush: false,
    otherActiveCount: 0,
    hasAnyActiveSubscription: false,
  };
  if (!uid || !info.isStandalone) return baseFail;

  try {
    const subDocId = getSubscriptionDocId(uid);
    const [mySubs, swReg, serverKey] = await Promise.all([
      listMyPushSubscriptions(uid),
      info.pushManagerSupported ? getActiveServiceWorkerRegistration() : Promise.resolve(undefined),
      fetchServerVapidPublicKey(),
    ]);

    const activeBrowserSub = await swReg?.pushManager?.getSubscription().catch(() => null);
    const browserEndpoint = activeBrowserSub?.endpoint || '';
    const browserSubscribed = Boolean(browserEndpoint);
    const browserKeyB64 = arrayBufferToBase64Url(
      activeBrowserSub?.options?.applicationServerKey || null
    );
    const keyMatched = Boolean(
      browserSubscribed &&
        (!serverKey?.publicKey || !browserKeyB64 || browserKeyB64 === serverKey.publicKey)
    );

    const activeSubs = mySubs.filter(
      (rec) => rec.enabled === true && extractEndpointFromToken(rec.token).length >= 20
    );

    const directData = mySubs.find((rec) => rec.id === subDocId) || null;

    const matchingRecByEndpoint = browserEndpoint
      ? activeSubs.find((rec) => extractEndpointFromToken(rec.token) === browserEndpoint)
      : undefined;

    const resolvedData =
      directData && directData.enabled === true && (!browserEndpoint || extractEndpointFromToken(directData.token) === browserEndpoint)
        ? directData
        : matchingRecByEndpoint || directData;

    if (!resolvedData) {
      return {
        ...baseFail,
        browserSubscribed,
        keyMatched,
        otherActiveCount: activeSubs.length,
        hasAnyActiveSubscription: activeSubs.length > 0,
      };
    }

    const enabledInDb = resolvedData.enabled === true;
    const dbEndpoint = extractEndpointFromToken(resolvedData.token);
    const endpointMatched = Boolean(
      browserEndpoint && dbEndpoint && browserEndpoint === dbEndpoint
    );
    const readyForBackgroundPush = Boolean(
      info.permission === 'granted' &&
        enabledInDb &&
        browserSubscribed &&
        keyMatched &&
        endpointMatched
    );

    const distinctOtherEndpoints = new Set<string>();
    for (const rec of activeSubs) {
      const ep = extractEndpointFromToken(rec.token);
      if (ep && (!readyForBackgroundPush || ep !== browserEndpoint)) {
        distinctOtherEndpoints.add(ep);
      }
    }

    return {
      ...info,
      registeredInDb: true,
      enabledInDb,
      browserSubscribed,
      keyMatched,
      endpointMatched,
      readyForBackgroundPush,
      otherActiveCount: distinctOtherEndpoints.size,
      hasAnyActiveSubscription: readyForBackgroundPush || activeSubs.length > 0,
      cohortId: resolvedData.cohortId,
    };
  } catch {
    return baseFail;
  }
}

export async function disableStudentPushNotifications(uid: string): Promise<void> {
  const defaultSubDocId = getSubscriptionDocId(uid);
  const cached = readLocalPushSyncState(uid);

  try {
    const [swReg, mySubs] = await Promise.all([
      getActiveServiceWorkerRegistration().catch(() => undefined),
      listMyPushSubscriptions(uid),
    ]);
    const sub = await swReg?.pushManager?.getSubscription().catch(() => null);
    const currentEndpoint = sub?.endpoint || '';

    const toDisableIds = new Set<string>();
    if (mySubs.some((rec) => rec.id === defaultSubDocId && rec.enabled === true)) {
      toDisableIds.add(defaultSubDocId);
    }
    if (currentEndpoint) {
      for (const rec of mySubs) {
        if (rec.enabled === true && extractEndpointFromToken(rec.token) === currentEndpoint) {
          toDisableIds.add(rec.id);
        }
      }
    }

    for (const id of toDisableIds) {
      await updateDoc(doc(db, 'pushSubscriptions', id), {
        enabled: false,
        updatedAt: serverTimestamp(),
      });
    }

    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `pushSubscriptions/${defaultSubDocId}`);
  }

  writeLocalPushSyncState(uid, {
    enabled: false,
    cohortId: cached?.cohortId || '',
    syncedAt: Date.now(),
    webPushActive: false,
    explicitlyDisabled: true,
  });
}

export async function syncPushSubscriptionIfGranted(input: {
  uid: string;
  cohortId: string;
}): Promise<void> {
  if (!input.uid || !input.cohortId) return;
  const info = getPushSupportInfo();
  if (!info.isStandalone || !info.supported || info.permission !== 'granted') return;

  const existingInFlight = inFlightPushSyncByUid.get(input.uid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const run = (async () => {
    const cached = readLocalPushSyncState(input.uid);
    if (
      cached &&
      cached.explicitlyDisabled === true &&
      Date.now() - cached.syncedAt < PUSH_SYNC_TTL_MS
    ) {
      return;
    }

    if (
      cached &&
      cached.enabled === false &&
      !cached.explicitlyDisabled &&
      Date.now() - cached.syncedAt < 30_000
    ) {
      return;
    }

    const [serverKey, swReg] = await Promise.all([
      fetchServerVapidPublicKey(),
      getActiveServiceWorkerRegistration(),
    ]);
    const activeBrowserSub = await swReg?.pushManager?.getSubscription().catch(() => null);
    const activeBrowserKeyB64 = arrayBufferToBase64Url(
      activeBrowserSub?.options?.applicationServerKey || null
    );
    const keyMatches = Boolean(
      activeBrowserSub?.endpoint &&
        serverKey?.publicKey &&
        (!activeBrowserKeyB64 || activeBrowserKeyB64 === serverKey.publicKey)
    );

    if (keyMatches && activeBrowserSub?.endpoint) {
      if (
        cached &&
        cached.enabled === true &&
        cached.cohortId === input.cohortId &&
        cached.webPushActive === true &&
        cached.vapidPublicKey === serverKey?.publicKey &&
        Date.now() - cached.syncedAt < PUSH_SYNC_TTL_MS
      ) {
        const subDocId = getSubscriptionDocId(input.uid);
        const dbSnap = await getDoc(doc(db, 'pushSubscriptions', subDocId)).catch(() => null);
        const dbData = dbSnap?.exists()
          ? (dbSnap.data() as { enabled?: boolean; cohortId?: string; token?: string })
          : null;
        if (
          dbData?.enabled === true &&
          dbData.cohortId === input.cohortId &&
          extractEndpointFromToken(dbData.token) === activeBrowserSub.endpoint
        ) {
          return;
        }
      }

      // Check if any doc for this uid already matches this browser's endpoint and cohort
      const mySubs = await listMyPushSubscriptions(input.uid);
      const alreadyMatched = mySubs.find(
        (rec) =>
          rec.enabled === true &&
          rec.cohortId === input.cohortId &&
          extractEndpointFromToken(rec.token) === activeBrowserSub.endpoint
      );
      if (alreadyMatched) {
        writeLocalPushSyncState(input.uid, {
          enabled: true,
          cohortId: input.cohortId,
          syncedAt: Date.now(),
          webPushActive: true,
          vapidPublicKey: serverKey?.publicKey || '',
        });
        return;
      }
    }

    await enableStudentPushNotifications({
      ...input,
      silentTestNotice: true,
    }).catch(() => {});
  })();

  inFlightPushSyncByUid.set(input.uid, run);
  try {
    await run;
  } finally {
    inFlightPushSyncByUid.delete(input.uid);
  }
}

export async function subscribeForegroundPushMessages(
  _onMessageReceived: (payload: ForegroundPushPayload) => void
): Promise<() => void> {
  return () => {};
}

export function readDispatchedRefs(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DISPATCHED_REFS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function writeDispatchedRef(key: string): void {
  try {
    const map = readDispatchedRefs();
    map[key] = Date.now();
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const [k, ts] of Object.entries(map)) {
      if (typeof ts !== 'number' || ts < cutoff) {
        delete map[k];
      }
    }
    localStorage.setItem(DISPATCHED_REFS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function removeDispatchedRef(key: string): void {
  try {
    const map = readDispatchedRefs();
    if (key in map) {
      delete map[key];
      localStorage.setItem(DISPATCHED_REFS_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

export interface FreeBroadcastResponse {
  ok: boolean;
  mode: 'broadcast';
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
  failedBatches?: number;
}

export interface BroadcastProgress {
  batchIndex: number;
  totalBatches: number;
  processedDevices: number;
  totalDevices: number;
  sentSoFar: number;
  failedSoFar: number;
}

const WEB_PUSH_BATCH_SIZE = 250;
const CONCURRENT_CHUNKS = 2;

async function postBroadcastChunk(bodyPayload: Record<string, unknown>, forceTokenRefresh = false) {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('يجب تسجيل الدخول كمشرف أولاً.');
  }
  const idToken = await currentUser.getIdToken(forceTokenRefresh);
  const resp = await fetch('/api/notifications/dispatch', {
    method: 'POST',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(bodyPayload),
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errMsg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `تعذر إرسال الإشعارات حالياً (HTTP ${resp.status}).`;
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }
  return data as unknown as FreeBroadcastResponse;
}

export async function dispatchFreeBroadcast(payload: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  webPushTargets: Array<{ docId: string; token: string }>;
  ntfyTopics?: string[];
  telegramTargets?: Array<{ chatId: string; botToken?: string }>;
  delayMs?: number;
  onProgress?: (progress: BroadcastProgress) => void;
}): Promise<FreeBroadcastResponse> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('يجب تسجيل الدخول كمشرف أولاً.');
  }

  const allTargets = Array.isArray(payload.webPushTargets) ? payload.webPushTargets : [];
  const chunks: Array<Array<{ docId: string; token: string }>> = [];
  if (allTargets.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < allTargets.length; i += WEB_PUSH_BATCH_SIZE) {
      chunks.push(allTargets.slice(i, i + WEB_PUSH_BATCH_SIZE));
    }
  }

  const aggregated: FreeBroadcastResponse = {
    ok: true,
    mode: 'broadcast',
    webPushSent: 0,
    webPushFailed: 0,
    webPushTotal: allTargets.length,
    webPushErrors: [],
    staleDocIds: [],
    ntfySent: 0,
    ntfyFailed: 0,
    ntfyErrors: [],
    telegramSent: 0,
    telegramFailed: 0,
    telegramErrors: [],
    failedBatches: 0,
  };

  const webPushErrSet = new Set<string>();
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  let processedDevices = 0;
  let completedChunks = 0;

  let nextIdx = 0;
  const workerCount = Math.min(CONCURRENT_CHUNKS, chunks.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= chunks.length) break;

        const chunk = chunks[idx];
        const isFirstChunk = idx === 0;
        const bodyPayload = {
          action: 'broadcast',
          title: payload.title,
          body: payload.body,
          url: payload.url || '/#/',
          appOrigin,
          tag: payload.tag,
          ...(typeof payload.delayMs === 'number' && payload.delayMs > 0
            ? { delayMs: payload.delayMs }
            : {}),
          webPushTargets: chunk,
          ntfyTopics: isFirstChunk ? payload.ntfyTopics || [] : [],
          telegramTargets: isFirstChunk ? payload.telegramTargets || [] : [],
        };

        let chunkResult: FreeBroadcastResponse | null = null;
        let lastError: unknown = null;

        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            chunkResult = await postBroadcastChunk(bodyPayload, attempt > 0);
            break;
          } catch (err) {
            lastError = err;
            const status = (err as { status?: number })?.status;
            if (status === 400 || status === 403) break;
            await new Promise((r) => setTimeout(r, 300));
          }
        }

        if (chunkResult) {
          aggregated.webPushSent += chunkResult.webPushSent || 0;
          aggregated.webPushFailed += chunkResult.webPushFailed || 0;
          if (Array.isArray(chunkResult.staleDocIds)) {
            aggregated.staleDocIds.push(...chunkResult.staleDocIds);
          }
          if (Array.isArray(chunkResult.webPushErrors)) {
            for (const msg of chunkResult.webPushErrors) {
              if (webPushErrSet.size < 5) webPushErrSet.add(msg);
            }
          }
        } else {
          if (chunks.length === 1 && lastError instanceof Error) {
            throw lastError;
          }
          aggregated.failedBatches = (aggregated.failedBatches || 0) + 1;
          aggregated.webPushFailed += chunk.length;
          if (lastError instanceof Error && webPushErrSet.size < 5) {
            webPushErrSet.add(lastError.message);
          }
        }

        processedDevices += chunk.length;
        completedChunks += 1;
        payload.onProgress?.({
          batchIndex: completedChunks,
          totalBatches: chunks.length,
          processedDevices,
          totalDevices: allTargets.length,
          sentSoFar: aggregated.webPushSent,
          failedSoFar: aggregated.webPushFailed,
        });
      }
    })
  );

  aggregated.webPushErrors = Array.from(webPushErrSet);
  return aggregated;
}

export async function isNotificationLoggedOnServer(
  refKey: string,
  cohortId?: string
): Promise<boolean> {
  if (!refKey) return false;
  try {
    const snap = await getDoc(doc(db, 'notificationLogs', refKey));
    if (snap.exists()) {
      writeDispatchedRef(refKey);
      return true;
    }
  } catch {
    // Continue to check cohort meta
  }

  if (cohortId) {
    try {
      const meta = await fetchCohortNotificationMeta(cohortId, true);
      if (Array.isArray(meta.sentRefs) && meta.sentRefs.includes(refKey)) {
        writeDispatchedRef(refKey);
        return true;
      }
    } catch {
      // Ignore cohort meta read failures
    }
  }
  return false;
}

export async function dispatchLectureNotificationIfDue(
  lec: Lecture
): Promise<{ dispatched: boolean; sentCount: number }> {
  if (!lec.isPublished || lec.notifyStudents === false) return { dispatched: false, sentCount: 0 };
  const relMs = Date.parse(lec.releaseAt);
  if (!Number.isFinite(relMs) || relMs > Date.now()) {
    return { dispatched: false, sentCount: 0 };
  }

  const refKey = `lecture_${lec.id}`;
  const dispatchedMap = readDispatchedRefs();
  if (
    inFlightDispatchRefs.has(refKey) ||
    dispatchedMap[refKey] ||
    (await isNotificationLoggedOnServer(refKey, lec.cohortId))
  ) {
    return { dispatched: false, sentCount: 0 };
  }

  inFlightDispatchRefs.add(refKey);
  writeDispatchedRef(refKey);

  try {
    const subs = await listPushSubscriptionsForCohort(lec.cohortId);
    const webPushTargets = subs.map((s) => ({ docId: s.id, token: s.token }));
    let sentCount = 0;

    if (webPushTargets.length > 0) {
      let res: FreeBroadcastResponse;
      try {
        res = await dispatchFreeBroadcast({
          title: `محاضرة جديدة في ${lec.subject}`,
          body: `${lec.title} — أصبحت متاحة الآن للاستماع والمشاهدة.`,
          url: `/#/lecture/${encodeURIComponent(lec.id)}`,
          tag: refKey,
          webPushTargets,
        });
      } catch (err) {
        removeDispatchedRef(refKey);
        throw err;
      }
      sentCount = res.webPushSent;
      if (res.staleDocIds.length > 0) {
        await disableStalePushSubscriptions(res.staleDocIds);
      }
      if (res.webPushSent === 0 && res.webPushFailed > 0) {
        removeDispatchedRef(refKey);
        return { dispatched: false, sentCount: 0 };
      }
    }

    await saveCohortNotificationMeta({
      cohortId: lec.cohortId,
      recordSentRefKeys: [refKey],
    }).catch(() => {});

    return { dispatched: true, sentCount };
  } finally {
    inFlightDispatchRefs.delete(refKey);
  }
}

export async function dispatchQuizNotificationIfDue(
  qz: Quiz
): Promise<{ dispatched: boolean; sentCount: number }> {
  if (!qz.isPublished || qz.notifyStudents === false) return { dispatched: false, sentCount: 0 };
  const nowMs = Date.now();
  const openMs = Date.parse(qz.openAt);
  const closeMs = Date.parse(qz.closeAt);
  if (!Number.isFinite(openMs) || openMs > nowMs) {
    return { dispatched: false, sentCount: 0 };
  }
  if (Number.isFinite(closeMs) && closeMs <= nowMs) {
    return { dispatched: false, sentCount: 0 };
  }

  const refKey = `quiz_${qz.id}`;
  const dispatchedMap = readDispatchedRefs();
  if (
    inFlightDispatchRefs.has(refKey) ||
    dispatchedMap[refKey] ||
    (await isNotificationLoggedOnServer(refKey, qz.cohortId))
  ) {
    return { dispatched: false, sentCount: 0 };
  }

  inFlightDispatchRefs.add(refKey);
  writeDispatchedRef(refKey);

  try {
    const subs = await listPushSubscriptionsForCohort(qz.cohortId);
    const webPushTargets = subs.map((s) => ({ docId: s.id, token: s.token }));
    let sentCount = 0;

    if (webPushTargets.length > 0) {
      let res: FreeBroadcastResponse;
      try {
        res = await dispatchFreeBroadcast({
          title: 'اختبار متاح الآن في أكاديمية زلفى',
          body: `${qz.title} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`,
          url: `/#/quiz/${encodeURIComponent(qz.id)}`,
          tag: refKey,
          webPushTargets,
        });
      } catch (err) {
        removeDispatchedRef(refKey);
        throw err;
      }
      sentCount = res.webPushSent;
      if (res.staleDocIds.length > 0) {
        await disableStalePushSubscriptions(res.staleDocIds);
      }
      if (res.webPushSent === 0 && res.webPushFailed > 0) {
        removeDispatchedRef(refKey);
        return { dispatched: false, sentCount: 0 };
      }
    }

    await saveCohortNotificationMeta({
      cohortId: qz.cohortId,
      recordSentRefKeys: [refKey],
    }).catch(() => {});

    return { dispatched: true, sentCount };
  } finally {
    inFlightDispatchRefs.delete(refKey);
  }
}

export async function dispatchDueBatchInBackground(
  lectures: Lecture[],
  quizzes: Quiz[],
  lectureLookbackMs = 12 * 60 * 60 * 1000
): Promise<number> {
  const nowMs = Date.now();
  const dispatchedMap = readDispatchedRefs();

  const candidateLectures = lectures.filter((lec) => {
    if (!lec.isPublished || lec.notifyStudents === false) return false;
    const refKey = `lecture_${lec.id}`;
    if (inFlightDispatchRefs.has(refKey) || dispatchedMap[refKey]) return false;
    const relMs = Date.parse(lec.releaseAt);
    return Number.isFinite(relMs) && relMs <= nowMs && relMs >= nowMs - lectureLookbackMs;
  });

  const candidateQuizzes = quizzes.filter((qz) => {
    if (!qz.isPublished || qz.notifyStudents === false) return false;
    const refKey = `quiz_${qz.id}`;
    if (inFlightDispatchRefs.has(refKey) || dispatchedMap[refKey]) return false;
    const openMs = Date.parse(qz.openAt);
    const closeMs = Date.parse(qz.closeAt);
    return (
      Number.isFinite(openMs) &&
      openMs <= nowMs &&
      (!Number.isFinite(closeMs) || closeMs > nowMs)
    );
  });

  if (candidateLectures.length === 0 && candidateQuizzes.length === 0) return 0;

  const [lectureLoggedFlags, quizLoggedFlags] = await Promise.all([
    Promise.all(
      candidateLectures.map((l) => isNotificationLoggedOnServer(`lecture_${l.id}`, l.cohortId))
    ),
    Promise.all(
      candidateQuizzes.map((q) => isNotificationLoggedOnServer(`quiz_${q.id}`, q.cohortId))
    ),
  ]);

  const dueLectures = candidateLectures.filter((_, idx) => !lectureLoggedFlags[idx]);
  const dueQuizzes = candidateQuizzes.filter((_, idx) => !quizLoggedFlags[idx]);

  if (dueLectures.length === 0 && dueQuizzes.length === 0) return 0;

  const claimedRefs: string[] = [];
  const filteredLectures: Lecture[] = [];
  for (const lec of dueLectures) {
    const refKey = `lecture_${lec.id}`;
    if (!inFlightDispatchRefs.has(refKey)) {
      inFlightDispatchRefs.add(refKey);
      writeDispatchedRef(refKey);
      claimedRefs.push(refKey);
      filteredLectures.push(lec);
    }
  }
  const filteredQuizzes: Quiz[] = [];
  for (const qz of dueQuizzes) {
    const refKey = `quiz_${qz.id}`;
    if (!inFlightDispatchRefs.has(refKey)) {
      inFlightDispatchRefs.add(refKey);
      writeDispatchedRef(refKey);
      claimedRefs.push(refKey);
      filteredQuizzes.push(qz);
    }
  }

  if (filteredLectures.length === 0 && filteredQuizzes.length === 0) return 0;

  try {
    const allSubs = await listPushSubscriptionsForCohort('all').catch(() => []);
    const subsByCohort = new Map<string, Array<{ docId: string; token: string }>>();
    for (const s of allSubs) {
      const arr = subsByCohort.get(s.cohortId) || [];
      arr.push({ docId: s.id, token: s.token });
      subsByCohort.set(s.cohortId, arr);
    }

    let sentItems = 0;
    const staleAll: string[] = [];
    const sentRefsByCohort = new Map<string, string[]>();

    for (const lec of filteredLectures) {
      const refKey = `lecture_${lec.id}`;
      const targets = subsByCohort.get(lec.cohortId) || [];
      let shouldRecord = true;
      if (targets.length > 0) {
        const res = await dispatchFreeBroadcast({
          title: `محاضرة جديدة في ${lec.subject}`,
          body: `${lec.title} — أصبحت متاحة الآن للاستماع والمشاهدة.`,
          url: `/#/lecture/${encodeURIComponent(lec.id)}`,
          tag: refKey,
          webPushTargets: targets,
        }).catch(() => null);
        if (res) {
          staleAll.push(...res.staleDocIds);
          if (res.webPushSent === 0 && res.webPushFailed > 0) {
            shouldRecord = false;
          }
        } else {
          shouldRecord = false;
        }
      }
      if (!shouldRecord) {
        removeDispatchedRef(refKey);
        continue;
      }
      const refs = sentRefsByCohort.get(lec.cohortId) || [];
      refs.push(refKey);
      sentRefsByCohort.set(lec.cohortId, refs);
      sentItems += 1;
    }

    for (const qz of filteredQuizzes) {
      const refKey = `quiz_${qz.id}`;
      const targets = subsByCohort.get(qz.cohortId) || [];
      let shouldRecord = true;
      if (targets.length > 0) {
        const res = await dispatchFreeBroadcast({
          title: 'اختبار متاح الآن في أكاديمية زلفى',
          body: `${qz.title} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`,
          url: `/#/quiz/${encodeURIComponent(qz.id)}`,
          tag: refKey,
          webPushTargets: targets,
        }).catch(() => null);
        if (res) {
          staleAll.push(...res.staleDocIds);
          if (res.webPushSent === 0 && res.webPushFailed > 0) {
            shouldRecord = false;
          }
        } else {
          shouldRecord = false;
        }
      }
      if (!shouldRecord) {
        removeDispatchedRef(refKey);
        continue;
      }
      const refs = sentRefsByCohort.get(qz.cohortId) || [];
      refs.push(refKey);
      sentRefsByCohort.set(qz.cohortId, refs);
      sentItems += 1;
    }

    await Promise.all([
      staleAll.length > 0 ? disableStalePushSubscriptions(staleAll) : Promise.resolve(),
      ...Array.from(sentRefsByCohort.entries()).map(([cohortId, refs]) =>
        saveCohortNotificationMeta({ cohortId, recordSentRefKeys: refs }).catch(() => {})
      ),
    ]);

    return sentItems;
  } finally {
    for (const refKey of claimedRefs) {
      inFlightDispatchRefs.delete(refKey);
    }
  }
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

export async function sendSelfTestWebPushNotification(uid: string): Promise<{
  sent: number;
  failed: number;
  error?: string;
}> {
  const defaultDocId = getSubscriptionDocId(uid);
  const [mySubs, swReg] = await Promise.all([
    listMyPushSubscriptions(uid),
    getActiveServiceWorkerRegistration().catch(() => undefined),
  ]);
  const browserSub = await swReg?.pushManager?.getSubscription().catch(() => null);
  const browserEndpoint = browserSub?.endpoint || '';

  const directData = mySubs.find((rec) => rec.id === defaultDocId) || null;
  const activeSubs = mySubs.filter(
    (rec) => rec.enabled === true && extractEndpointFromToken(rec.token).length >= 20
  );

  let targetDocId = '';
  let targetToken = '';

  if (
    directData?.enabled &&
    directData.token &&
    (!browserEndpoint || extractEndpointFromToken(directData.token) === browserEndpoint)
  ) {
    targetDocId = defaultDocId;
    targetToken = directData.token;
  } else if (browserEndpoint) {
    const matched = activeSubs.find(
      (rec) => extractEndpointFromToken(rec.token) === browserEndpoint
    );
    if (matched) {
      targetDocId = matched.id;
      targetToken = matched.token;
    }
  }

  if (!targetToken && activeSubs.length > 0) {
    targetDocId = activeSubs[0].id;
    targetToken = activeSubs[0].token;
  }

  if (!targetToken) {
    if (mySubs.length === 0) {
      throw new Error('لم يتم العثور على اشتراك هذا الجهاز في قاعدة البيانات. اضغط تفعيل الجهاز أولاً.');
    }
    throw new Error('اشتراك هذا الجهاز غير مفعّل. اضغط تفعيل الجهاز أولاً.');
  }

  const res = await dispatchFreeBroadcast({
    title: 'أكاديمية زلفى — تجربة إشعار خارج التطبيق',
    body: 'الحمد لله! إشعارات الجوال في الخلفية تعمل بنجاح حتى عند إغلاق التطبيق.',
    url: '/#/',
    tag: `zulfi-self-test-${Date.now()}`,
    delayMs: 4000,
    webPushTargets: [{ docId: targetDocId, token: targetToken }],
  });

  if (res.staleDocIds.length > 0) {
    await disableStalePushSubscriptions(res.staleDocIds);
  }

  return {
    sent: res.webPushSent,
    failed: res.webPushFailed,
    error: res.webPushErrors[0],
  };
}

export async function sendTargetTestWebPushNotification(target: {
  docId: string;
  token: string;
}): Promise<{ sent: number; failed: number; error?: string }> {
  const res = await dispatchFreeBroadcast({
    title: 'أكاديمية زلفى — رسالة اختبار مباشرة',
    body: 'هذا إشعار تجريبي للتأكد من وصول التنبيهات إلى هذا الهاتف من الخارج.',
    url: '/#/',
    tag: `zulfi-admin-target-test-${Date.now()}`,
    webPushTargets: [target],
  });

  if (res.staleDocIds.length > 0) {
    await disableStalePushSubscriptions(res.staleDocIds);
  }

  return {
    sent: res.webPushSent,
    failed: res.webPushFailed,
    error: res.webPushErrors[0],
  };
}

export interface DeviceDiagnosticResult {
  ok: boolean;
  repaired: boolean;
  readyForBackgroundPush: boolean;
  localAlertShown: boolean;
  message: string;
}

export async function diagnoseAndTestDevicePush(input: {
  uid: string;
  cohortId: string;
}): Promise<DeviceDiagnosticResult> {
  const preStatus = await getMyDevicePushStatus(input.uid);

  if (!preStatus.isStandalone) {
    return {
      ok: false,
      repaired: false,
      readyForBackgroundPush: false,
      localAlertShown: false,
      message: 'تفعيل الإشعارات متاح فقط داخل التطبيق المثبّت على الجهاز وليس عبر المتصفح.',
    };
  }

  if (preStatus.inAppBrowser) {
    return {
      ok: false,
      repaired: false,
      readyForBackgroundPush: false,
      localAlertShown: false,
      message:
        'تفتحين المنصة الآن من متصفح داخلي (مثل واتساب أو تيليجرام) وهو لا يدعم إشعارات الخلفية. انسخي الرابط وافتحيه مباشرة في Chrome أو Safari.',
    };
  }

  if (preStatus.needsIosInstall) {
    return {
      ok: false,
      repaired: false,
      readyForBackgroundPush: false,
      localAlertShown: false,
      message:
        'على الآيفون والآيباد يجب أولاً الضغط على زر المشاركة ثم «إضافة إلى الشاشة الرئيسية» وفتح المنصة من الأيقونة لتصل الإشعارات.',
    };
  }

  if (!preStatus.supported || !preStatus.pushManagerSupported) {
    return {
      ok: false,
      repaired: false,
      readyForBackgroundPush: false,
      localAlertShown: false,
      message:
        'المتصفح الحالي لا يدعم خدمة إشعارات الخلفية (PushManager). يُنصح باستخدام Chrome على أندرويد أو Safari بعد إضافته للشاشة الرئيسية على الآيفون.',
    };
  }

  if (preStatus.permission === 'denied') {
    return {
      ok: false,
      repaired: false,
      readyForBackgroundPush: false,
      localAlertShown: false,
      message:
        'إذن الإشعارات محظور في متصفح هذا الهاتف. افتحي إعدادات الموقع بجانب رابط المنصة (أو إعدادات التطبيقات في الهاتف) واسمحي بالإشعارات ثم أعيدي التجربة.',
    };
  }

  let repaired = false;
  if (!preStatus.readyForBackgroundPush) {
    const repairRes = await enableStudentPushNotifications({
      uid: input.uid,
      cohortId: input.cohortId,
      silentTestNotice: true,
    });
    if (repairRes.status === 'denied') {
      return {
        ok: false,
        repaired: false,
        readyForBackgroundPush: false,
        localAlertShown: false,
        message: 'تم رفض إذن الإشعارات في المتصفح. اسمحي بالإشعارات أولاً ثم أعيدي المحاولة.',
      };
    }
    if (repairRes.status === 'enabled' && !repairRes.backgroundPush) {
      return {
        ok: false,
        repaired: false,
        readyForBackgroundPush: false,
        localAlertShown: false,
        message:
          repairRes.errorReason ||
          'تعذر ربط هذا الهاتف بقاعدة البيانات لاستقبال إشعارات الخلفية.',
      };
    }
    repaired = true;
  }

  const postStatus = await getMyDevicePushStatus(input.uid);
  const localAlertShown = await showLocalBrowserNotification({
    title: 'أكاديمية زلفى — تجربة إشعار الهاتف',
    body: 'إذا ظهر لك هذا التنبيه، فهاتفك جاهز لاستقبال إشعارات المحاضرات والاختبارات.',
    url: '/#/',
    tag: `zulfi-device-test-${Date.now()}`,
  });

  if (!postStatus.readyForBackgroundPush) {
    return {
      ok: false,
      repaired,
      readyForBackgroundPush: false,
      localAlertShown,
      message:
        'المتصفح غير متطابق مع تسجيل الخادم بعد. أغلقي الصفحة وافتحيها من جديد في Chrome أو من أيقونة الشاشة الرئيسية ثم اضغطي تفعيل الإشعارات.',
    };
  }

  if (!localAlertShown) {
    return {
      ok: false,
      repaired,
      readyForBackgroundPush: true,
      localAlertShown: false,
      message:
        'تم تسجيل الهاتف في قاعدة البيانات لكن المتصفح منع عرض الإشعار على الشاشة. تحققي من: إعدادات الهاتف ← التطبيقات ← Chrome (أو أكاديمية زلفى) ← الإشعارات ← تأكدي أنها مفعّلة ومسموح بالعرض على شاشة القفل.',
    };
  }

  return {
    ok: true,
    repaired,
    readyForBackgroundPush: true,
    localAlertShown: true,
    message: repaired
      ? 'تم إصلاح ربط هذا الهاتف وإرسال إشعار تجريبي للتو! إذا لم يظهر الإشعار أعلى الشاشة فتأكدي من تفعيل إشعارات متصفح Chrome أو التطبيق في إعدادات الهاتف.'
      : 'ربط الهاتف سليم ومفعّل، وتم إرسال إشعار تجريبي للتو! إذا لم يظهر أعلى الشاشة فتأكدي من إعدادات إشعارات Chrome/التطبيق في نظام الهاتف وإلغاء عدم الإزعاج.',
  };
}
