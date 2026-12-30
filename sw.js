// Uygulama dosyalarını saklar: çekmeyen yerde site ve kayıtlı rota yine açılır.
// Önce internet denenir, olmazsa saklanan kopya kullanılır. Harita karoları saklanmaz.
const CACHE = 'kisayol-1';
const LIBS = ['https://unpkg.com', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([
    './', 'style.css', 'rota.js', 'gun.js', 'app.js', 'manifest.webmanifest', 'icon-192.png',
    'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  ])));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const origin = new URL(e.request.url).origin;
  if (e.request.method !== 'GET' || (origin !== self.location.origin && !LIBS.includes(origin))) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(e.request, { ignoreSearch: e.request.mode === 'navigate' });
      if (hit) return hit;
      throw err;
    }
  })());
});
