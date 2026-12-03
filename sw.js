// Offline support: the app files are served from the cache at once (the app opens without
// network), and refreshed in the background. VERSION is replaced by the build: a new version
// replaces the cache. Google requests are never cached.
const VERSION = '2.1.1-202612022301';
const CACHE = `portefeuille-${VERSION}`;
const SHELL = [
  './', 'index.html', 'app.css', 'manifest.webmanifest', 'js/app.js', 'js/drive.js', 'js/crypt.js',
  'shared/state.js', 'shared/finance.js', 'shared/utils.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('portefeuille-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const key = e.request.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.href.split('#')[0].split('?')[0];
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(key);
    const net = fetch(e.request, { cache: 'no-store' }).then((r) => { if (r.ok) cache.put(key, r.clone()); return r; });
    if (hit) { net.catch(() => {}); return hit; }
    return net.catch(() => Response.error());
  })());
});
