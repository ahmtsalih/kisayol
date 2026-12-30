// Uygulama dosyaları telefonda saklanır ve hep oradan açılır: çekim zayıfken site beklemez.
// SURUM uygulama dosyalarının özetidir. Dosyalar değişince değişmeli; "node --test" doğru değeri söyler.
const SURUM = 'c1114fb92e18';
const CACHE = `kisayol-${SURUM}`;
const DOSYALAR = [
  './', 'style.css', 'rota.js', 'gun.js', 'hesap.js', 'app.js', 'manifest.webmanifest', 'icon-192.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(DOSYALAR.map((f) => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kisayol-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || (url.origin !== self.location.origin && url.origin !== 'https://unpkg.com')) return;
  e.respondWith(caches.open(CACHE)
    .then((c) => c.match(e.request.mode === 'navigate' ? './' : e.request))
    .then((hit) => hit || fetch(e.request)));
});
