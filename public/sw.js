const CACHE_NAME = 'm-nas-agrisphere-pwa-v10';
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


const BADGE_DB = 'mnas-agrisphere-badge';
const BADGE_STORE = 'state';
function openBadgeDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(BADGE_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(BADGE_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function updateStoredBadge(value, increment = false) {
  const db = await openBadgeDb();
  const count = await new Promise((resolve, reject) => {
    const tx = db.transaction(BADGE_STORE, 'readwrite');
    const store = tx.objectStore(BADGE_STORE);
    const get = store.get('unread');
    get.onsuccess = () => {
      const next = increment ? Math.max(0, Number(get.result || 0)) + 1 : Math.max(0, Number(value || 0));
      store.put(next, 'unread');
      resolve(next);
    };
    get.onerror = () => reject(get.error);
  });
  db.close();
  if (self.registration.setAppBadge) {
    if (count > 0) await self.registration.setAppBadge(count);
    else if (self.registration.clearAppBadge) await self.registration.clearAppBadge();
  }
  return count;
}
self.addEventListener('message', event => {
  if (event.data?.type !== 'MN_AGRI_BADGE_COUNT') return;
  event.waitUntil(updateStoredBadge(event.data.count).catch(error => console.warn('Could not update app badge:', error)));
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
    try { await updateStoredBadge(undefined, true); } catch (error) { console.warn('Could not increment app badge:', error); }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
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
