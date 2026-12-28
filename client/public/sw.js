const CACHE_NAME = 'paperflow-v1';
const API_CACHE = 'paperflow-api-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(['/', '/index.html', '/manifest.webmanifest', '/icon.svg']).catch(() => undefined)
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== API_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // These authenticated reads must not be served from a stale PWA cache.
  if (url.pathname.startsWith('/api/translate') || url.pathname.startsWith('/api/auth') ||
      url.pathname.startsWith('/api/copilot') || url.pathname.startsWith('/api/system') ||
      url.pathname === '/api/health' ||
      /^\/api\/papers\/[^/]+\/(study-note(\/export-docx)?|pdf-marks|note-images(\/.*)?)$/.test(url.pathname)) {
    return;
  }

  // Network-first cache for paper list and paragraph reads (supports offline tablet reading!)
  if (
    url.pathname === '/api/papers' ||
    /^\/api\/papers\/[^/]+\/paragraphs/.test(url.pathname) ||
    url.pathname === '/api/folders' ||
    url.pathname === '/api/tags'
  ) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(API_CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Do not cache large PDFs automatically inside SW (avoid bloating tablet quota)
  if (url.pathname.endsWith('/pdf')) {
    return;
  }

  // Network-first for HTML navigation, cache-first for hashed assets
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((res) => {
          if (res.ok && (url.pathname.startsWith('/assets/') || url.pathname.endsWith('.svg'))) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return res;
        })
    )
  );
});
