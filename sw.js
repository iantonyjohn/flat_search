// Cache our own app shell only. OSM tiles use normal browser HTTP caching;
// never prefetch tiles or offer offline map downloads.
const CACHE = 'between-shell-v1';
const FILES = ['./', './index.html', './styles.css', './src/app.js', './src/core.js', './vendor/leaflet.js', './vendor/leaflet.css', './icon.svg', './manifest.webmanifest', './config.json', './data/apartments.geojson', './data/zone.geojson'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('between-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then(cache => cache.put(event.request, copy))); }
    return response;
  }).catch(() => caches.match(event.request).then(cached => cached || (event.request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});
