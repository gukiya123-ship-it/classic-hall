/* Classic Hall service worker — app shell offline cache. Audio streams from Wikimedia Commons are NOT precached. */
const VERSION = 'classic-hall-v1.0.0';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './data.js',
  './manifest.webmanifest',
  './assets/icons/favicon-64.png',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-512-maskable.png',
  './assets/fonts/Pretendard.subset.woff2',
  './assets/fonts/GowunBatang-Regular.subset.woff2',
  './assets/fonts/GowunBatang-Bold.subset.woff2',
  './assets/composers/bach-sm.jpg', './assets/composers/vivaldi-sm.jpg', './assets/composers/mozart-sm.jpg',
  './assets/composers/beethoven-sm.jpg', './assets/composers/schubert-sm.jpg', './assets/composers/chopin-sm.jpg',
  './assets/composers/liszt-sm.jpg', './assets/composers/mendelssohn-sm.jpg', './assets/composers/schumann-sm.jpg',
  './assets/composers/brahms-sm.jpg', './assets/composers/tchaikovsky-sm.jpg', './assets/composers/dvorak-sm.jpg',
  './assets/composers/grieg-sm.jpg', './assets/composers/elgar-sm.jpg', './assets/composers/saintsaens-sm.jpg',
  './assets/composers/rachmaninoff-sm.jpg', './assets/composers/satie-sm.jpg', './assets/composers/debussy-sm.jpg',
  './assets/composers/ravel-sm.jpg',
  './assets/composers/bach.jpg', './assets/composers/vivaldi.jpg', './assets/composers/mozart.jpg',
  './assets/composers/beethoven.jpg', './assets/composers/schubert.jpg', './assets/composers/chopin.jpg',
  './assets/composers/liszt.jpg', './assets/composers/mendelssohn.jpg', './assets/composers/schumann.jpg',
  './assets/composers/brahms.jpg', './assets/composers/tchaikovsky.jpg', './assets/composers/dvorak.jpg',
  './assets/composers/grieg.jpg', './assets/composers/elgar.jpg', './assets/composers/saintsaens.jpg',
  './assets/composers/rachmaninoff.jpg', './assets/composers/satie.jpg', './assets/composers/debussy.jpg',
  './assets/composers/ravel.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Cross-origin (audio streams from Wikimedia Commons, etc.) → straight to network, never cached here.
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put('./index.html', copy)).catch(() => {});
        return res;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
