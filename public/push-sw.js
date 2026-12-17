self.addEventListener('install', () => {
  if (typeof self.skipWaiting === 'function') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  if (self.clients && typeof self.clients.claim === 'function') {
    event.waitUntil(self.clients.claim());
  }
});

const RECENT_PUSH_TAGS = new Map();
const DEDUP_WINDOW_MS = 10 * 60 * 1000;

function isTestNotificationTag(tag) {
  return (
    typeof tag === 'string' &&
    (tag.startsWith('zulfi-self-test-') ||
      tag.startsWith('zulfi-admin-target-test-') ||
      tag.startsWith('zulfi-device-test-'))
  );
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const notif = payload.notification || {};
  const data = payload.data || {};
  const title = payload.title || notif.title || data.title || 'أكاديمية زلفى للعلم الشرعي';
  const body =
    payload.body ||
    notif.body ||
    data.body ||
    'يتوفر محتوى علمي جديد الآن في منصة أكاديمية زلفى.';
  const targetUrl = payload.url || data.url || notif.click_action || '/#/';
  const tag = payload.tag || data.tag || notif.tag || `zulfi-alert-${Date.now()}`;
  const isTest = isTestNotificationTag(tag);

  const iconUrl = new URL('/pwa-192x192.png', self.location.origin).href;
  const badgeUrl = new URL('/notification-badge.png', self.location.origin).href;

  event.waitUntil(
    (async () => {
      const now = Date.now();
      for (const [k, ts] of RECENT_PUSH_TAGS.entries()) {
        if (now - ts > DEDUP_WINDOW_MS) {
          RECENT_PUSH_TAGS.delete(k);
        }
      }

      if (!isTest) {
        const prevTs = RECENT_PUSH_TAGS.get(tag);
        if (prevTs && now - prevTs < DEDUP_WINDOW_MS) {
          return undefined;
        }
      }

      if (!isTest && typeof self.registration.getNotifications === 'function') {
        try {
          const existing = await self.registration.getNotifications({ tag });
          if (existing && existing.length > 0) {
            RECENT_PUSH_TAGS.set(tag, now);
            return undefined;
          }
        } catch {
          // Ignore getNotifications failures and proceed to showNotification
        }
      }

      const notifOptions = {
        body,
        icon: iconUrl,
        badge: badgeUrl,
        dir: 'rtl',
        lang: 'ar',
        tag,
        vibrate: [200, 100, 200],
        data: { url: targetUrl },
        ...(isTest ? { renotify: true } : {}),
      };

      try {
        const result = await self.registration.showNotification(title, notifOptions);
        if (!isTest) RECENT_PUSH_TAGS.set(tag, Date.now());
        return result;
      } catch {
        const result = await self.registration.showNotification(title, {
          body,
          tag,
          data: { url: targetUrl },
        });
        if (!isTest) RECENT_PUSH_TAGS.set(tag, Date.now());
        return result;
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawTarget =
    (event.notification && event.notification.data && event.notification.data.url) || '/#/';

  let resolvedHref = self.location.origin + '/#/';
  try {
    resolvedHref = new URL(rawTarget, self.location.origin).href;
  } catch {
    resolvedHref = self.location.origin + '/#/';
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (client.url && client.url.startsWith(self.location.origin)) {
            if ('navigate' in client && typeof client.navigate === 'function') {
              try {
                await client.navigate(resolvedHref);
              } catch {
                // Ignore navigation failures on focused client
              }
            }
            try {
              client.postMessage({ type: 'ZULFI_PUSH_NAVIGATE', url: rawTarget });
            } catch {
              // Ignore messaging errors
            }
            if ('focus' in client && typeof client.focus === 'function') {
              return client.focus();
            }
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(resolvedHref);
        }
        return undefined;
      })
  );
});
