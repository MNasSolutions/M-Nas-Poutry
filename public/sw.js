const CACHE_NAME = 'm-nas-agrisphere-pwa-v9';
const APP_SHELL = ['/'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});


self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let payload = {};
    try { payload = event.data ? event.data.json() : {}; } catch { payload = { body: event.data?.text?.() || 'You have a new AgriSphere notification.' }; }
    const title = String(payload.title || 'M Nas AgriSphere').slice(0, 100);
    const options = {
      body: String(payload.body || 'You have a new notification.').slice(0, 240),
      icon: '/api/app-icon',
      badge: '/api/app-icon',
      tag: String(payload.tag || 'mnas-agrisphere-notification').slice(0, 120),
      renotify: false,
      data: { url: typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/?notifications=1#app' }
    };
    await self.registration.showNotification(title, options);
    if (self.registration.setAppBadge) {
      try { await self.registration.setAppBadge(1); } catch {}
    }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    if (self.registration.clearAppBadge) {
      try { await self.registration.clearAppBadge(); } catch {}
    }
    const target = new URL(event.notification.data?.url || '/?notifications=1#app', self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && 'focus' in client) {
        if ('navigate' in client) await client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Network-first keeps installed phones on the latest deployed application.
  // The previous cache is used only when the network is genuinely unavailable.
  event.respondWith(
    fetch(request)
      .then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          return (await caches.match('/')) || Response.error();
        }
        return Response.error();
      })
  );
});
