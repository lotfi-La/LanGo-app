// LanGo v2 service worker — proper PWA update flow (round 14).
// Navigations: network-first (HTML never stale). Static assets:
// stale-while-revalidate under a versioned cache. A new SW version
// WAITS until the user taps «تحديث الآن» (SKIP_WAITING message),
// then activates, claims clients and the page reloads once —
// installed apps update without reinstalling.
const VERSION = 'lango-v2.3.23';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css', './css/animations.css',
  './js/app.js', './js/config.js', './js/utils.js', './js/i18n.js', './js/data.js', './js/geo-fetch.js',
  './js/state.js', './js/ui.js', './js/map.js', './js/stores.js', './js/compare.js',
  './js/community.js', './js/seller.js', './js/match.js', './js/synonyms.js', './js/autocomplete.js', './js/features20.js', './js/barcode.js', './js/pos-import.js', './js/ai-extract.js', './js/cities.js', './js/image-editor.js', './js/icons.js', './js/motion.js', './js/opening-sound.js', './js/splash.js',
  './vendor/leaflet.css', './vendor/leaflet.js', './vendor/cairo.css', './vendor/zxing.min.js', './vendor/read-excel-file.min.js',
  './vendor/firebase/firebase-app.js', './vendor/firebase/firebase-auth.js', './vendor/firebase/firebase-database.js',
  './vendor/fonts/cairo-400.ttf', './vendor/fonts/cairo-600.ttf', './vendor/fonts/cairo-700.ttf',
  './vendor/fonts/cairo-800.ttf', './vendor/fonts/cairo-900.ttf',
  './icons/icon-192-v234.png', './icons/icon-512-v234.png', './icons/icon-maskable-512-v234.png',
  './icons/apple-touch-icon-v234.png', './icons/favicon-32-v234.png', './icons/favicon-16-v234.png', './icons/favicon-48-v234.png', './icons/favicon-v234.ico'
];
const TILE_HOSTS = ['server.arcgisonline.com', 'tile.openstreetmap.org', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  // Precache with cache:'reload' so a deploy's new files are fetched
  // fresh (never HTTP-cache stale), then WAIT: activation happens on
  // the user's «تحديث الآن» tap (or automatically on first install).
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u =>
    fetch(u, { cache: 'reload' }).then(r => { if (r.ok) return c.put(u, r); }).catch(() => {})
  ))));
});
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== VERSION + '-tiles' && k !== VERSION + '-photos').map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Split photos (round 19): full-size photo payloads are immutable
  // per store/product until replaced — stale-while-revalidate keeps
  // drawer opens instant without re-downloading base64 every time.
  if (url.hostname.includes('firebaseio.com') && url.pathname.startsWith('/photos/')) {
    e.respondWith(caches.open(VERSION + '-photos').then(async cache => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => hit || new Response('', { status: 504 }));
      return hit || net;
    }));
    return;
  }
  // Firebase / OSRM / barcode databases: always network (never cached)
  if (url.hostname.includes('firebase') || url.hostname.includes('googleapis.com') && url.pathname.includes('identitytoolkit')
      || url.hostname === 'router.project-osrm.org' || url.hostname === 'world.openfoodfacts.org'
      || url.hostname === 'world.openproductsfacts.org' || url.hostname === 'world.openbeautyfacts.org'
      || url.hostname === 'api.upcitemdb.com') return;
  if (e.request.mode === 'navigate') {
    // Stale-while-revalidate: cached shell opens instantly (splash +
    // sound immediate, no network wait); fresh HTML lands in cache
    // for the next open. Update tap still forces the new version.
    e.respondWith(caches.open(VERSION).then(async cache => {
      const hit = await cache.match('./index.html');
      const net = fetch(e.request).then(res => {
        if (res.ok) cache.put('./index.html', res.clone());
        return res;
      }).catch(() => hit);
      return hit || net;
    }));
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
  // Same-origin static assets (JS/CSS/vendor/icons/cities): stale-while-
  // revalidate — instant from cache, refreshed in the background, so a
  // deploy lands on the next load even before the SW version changes.
  if (url.origin === self.location.origin) {
    e.respondWith(caches.open(VERSION).then(async cache => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
