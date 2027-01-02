const CACHE_NAME = 'rallykinetics-v4';

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './fonts/font.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon.svg',
];

const VITE_DEV_PREFIXES = ['/@vite', '/@fs', '/src/', '/node_modules/'];
const STATIC_EXT_RE = /\.(glb|gltf|js|mjs|css|png|svg|webp|woff2?|webmanifest|json)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('rallykinetics-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;
  if (VITE_DEV_PREFIXES.some((prefix) => path.includes(prefix))) return;

  // Navigation requests: Network-First so new deployments arrive promptly, fallback to cached shell offline
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('./index.html').then((hit) => hit || caches.match('./')))
    );
    return;
  }

  // Static assets & 3D GLB models: Cache-First with network populate
  const isCacheableStatic =
    path.includes('/models/') ||
    path.includes('/assets/') ||
    path.includes('/icons/') ||
    STATIC_EXT_RE.test(path);

  if (!isCacheableStatic) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
