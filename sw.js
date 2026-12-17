// LanGo v2 service worker — precache app shell, runtime-cache map tiles & fonts.
// Strategy per web.dev PWA guidance: cache-first shell, stale-while-revalidate for tiles.
const VERSION = 'lango-v2.2.1';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css', './css/animations.css',
  './js/app.js', './js/config.js', './js/utils.js', './js/i18n.js', './js/data.js',
  './js/state.js', './js/ui.js', './js/map.js', './js/stores.js', './js/compare.js',
  './js/community.js', './js/seller.js', './js/barcode.js', './js/pos-import.js', './js/ai-extract.js', './js/cities.js', './js/image-editor.js', './js/icons.js', './js/motion.js',
  './vendor/leaflet.css', './vendor/leaflet.js', './vendor/cairo.css', './vendor/zxing.min.js', './vendor/read-excel-file.min.js',
  './vendor/firebase/firebase-app.js', './vendor/firebase/firebase-auth.js', './vendor/firebase/firebase-database.js',
  './vendor/fonts/cairo-400.ttf', './vendor/fonts/cairo-600.ttf', './vendor/fonts/cairo-700.ttf',
  './vendor/fonts/cairo-800.ttf', './vendor/fonts/cairo-900.ttf',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png', './icons/favicon-32.png'
];
const TILE_HOSTS = ['server.arcgisonline.com', 'tile.openstreetmap.org', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Firebase / OSRM / OpenFoodFacts: always network
  if (url.hostname.includes('firebase') || url.hostname.includes('googleapis.com') && url.pathname.includes('identitytoolkit')
      || url.hostname === 'router.project-osrm.org' || url.hostname === 'world.openfoodfacts.org') return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('./index.html')));
    return;
  }
  if (TILE_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(VERSION + '-tiles').then(async cache => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => hit || new Response('', { status: 504 }));
      return hit || net;
    }));
    return;
  }
  // City dataset: lazy-loaded once, then cache-first (stale-while-revalidate)
  if (url.pathname.endsWith('/data-cities.json')) {
    e.respondWith(caches.open(VERSION).then(async cache => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
