const CACHE_NAME = 'fortissimo-attendance-v9';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './tailwind.css?v=9',
  './style.css?v=9',
  './state-db.js?v=9',
  './schedule.js?v=9',
  './render.js?v=9',
  './modals.js?v=9',
  './app.js?v=9',
  './manifest.json',
  './apple-touch-icon.png',
  './apple-touch-icon-167x167.png',
  './icon-192x192.png',
  './icon-512x512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
