self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json() || {};
  } catch {
    try {
      payload = { body: event.data.text() };
    } catch {
      payload = {};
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

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      dir: 'rtl',
      lang: 'ar',
      tag,
      renotify: true,
      vibrate: [200, 100, 200],
      data: { url: targetUrl },
    })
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
