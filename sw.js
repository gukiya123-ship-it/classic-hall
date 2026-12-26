/* Classic Hall Service Worker — 앱 셸 + 오프라인 음원 캐시(Range 요청 지원) */
const VERSION = 'classic-hall-v2.1.0';
const SHELL_CACHE = 'classic-hall-shell-2.1.0';
const AUDIO_CACHE = 'classic-hall-audio-v1';   // 앱 업데이트와 무관하게 보존되는 음원 캐시
const PRECACHE = [
 './',
 './index.html',
 './styles.css?v=2.1.0',
 './app.js?v=2.1.0',
 './data.js?v=2.1.0',
 './sw.js',
 './manifest.webmanifest',
 './assets/icons/icon-192.png',
 './assets/icons/icon-512.png',
 './assets/icons/icon-512-maskable.png',
 './assets/icons/apple-touch-icon.png',
 './assets/icons/favicon-64.png',
 './assets/fonts/Pretendard.subset.woff2',
 './assets/fonts/GowunBatang-Regular.subset.woff2',
 './assets/fonts/GowunBatang-Bold.subset.woff2',
 './assets/composers/albinoni-sm.jpg',
 './assets/composers/albinoni.jpg',
 './assets/composers/bach-sm.jpg',
 './assets/composers/bach.jpg',
 './assets/composers/beethoven-sm.jpg',
 './assets/composers/beethoven.jpg',
 './assets/composers/bizet-sm.jpg',
 './assets/composers/bizet.jpg',
 './assets/composers/borodin-sm.jpg',
 './assets/composers/borodin.jpg',
 './assets/composers/brahms-sm.jpg',
 './assets/composers/brahms.jpg',
 './assets/composers/chopin-sm.jpg',
 './assets/composers/chopin.jpg',
 './assets/composers/corelli-sm.jpg',
 './assets/composers/corelli.jpg',
 './assets/composers/debussy-sm.jpg',
 './assets/composers/debussy.jpg',
 './assets/composers/dvorak-sm.jpg',
 './assets/composers/dvorak.jpg',
 './assets/composers/elgar-sm.jpg',
 './assets/composers/elgar.jpg',
 './assets/composers/faure-sm.jpg',
 './assets/composers/faure.jpg',
 './assets/composers/franck-sm.jpg',
 './assets/composers/franck.jpg',
 './assets/composers/grieg-sm.jpg',
 './assets/composers/grieg.jpg',
 './assets/composers/handel-sm.jpg',
 './assets/composers/handel.jpg',
 './assets/composers/haydn-sm.jpg',
 './assets/composers/haydn.jpg',
 './assets/composers/liszt-sm.jpg',
 './assets/composers/liszt.jpg',
 './assets/composers/mahler-sm.jpg',
 './assets/composers/mahler.jpg',
 './assets/composers/masssenet-sm.jpg',
 './assets/composers/masssenet.jpg',
 './assets/composers/mendelssohn-sm.jpg',
 './assets/composers/mendelssohn.jpg',
 './assets/composers/mozart-sm.jpg',
 './assets/composers/mozart.jpg',
 './assets/composers/mussorgsky-sm.jpg',
 './assets/composers/mussorgsky.jpg',
 './assets/composers/offenbach-sm.jpg',
 './assets/composers/offenbach.jpg',
 './assets/composers/paganini-sm.jpg',
 './assets/composers/paganini.jpg',
 './assets/composers/purcell-sm.jpg',
 './assets/composers/purcell.jpg',
 './assets/composers/rachmaninoff-sm.jpg',
 './assets/composers/rachmaninoff.jpg',
 './assets/composers/ravel-sm.jpg',
 './assets/composers/ravel.jpg',
 './assets/composers/rimsky-sm.jpg',
 './assets/composers/rimsky.jpg',
 './assets/composers/saintsaens-sm.jpg',
 './assets/composers/saintsaens.jpg',
 './assets/composers/satie-sm.jpg',
 './assets/composers/satie.jpg',
 './assets/composers/scarlatti-sm.jpg',
 './assets/composers/scarlatti.jpg',
 './assets/composers/schubert-sm.jpg',
 './assets/composers/schubert.jpg',
 './assets/composers/schumann-sm.jpg',
 './assets/composers/schumann.jpg',
 './assets/composers/smetana-sm.jpg',
 './assets/composers/smetana.jpg',
 './assets/composers/strauss2-sm.jpg',
 './assets/composers/strauss2.jpg',
 './assets/composers/tchaikovsky-sm.jpg',
 './assets/composers/tchaikovsky.jpg',
 './assets/composers/telemann-sm.jpg',
 './assets/composers/telemann.jpg',
 './assets/composers/vivaldi-sm.jpg',
 './assets/composers/vivaldi.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // 개별 실패가 전체 설치를 막지 않도록 하나씩
    await Promise.all(PRECACHE.map(async (url) => {
      try { const res = await fetch(url, { cache: 'reload' }); if (res && res.ok) await cache.put(url, res); } catch (e) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => {
      if (k !== SHELL_CACHE && k !== AUDIO_CACHE && k.indexOf('classic-hall') === 0) return caches.delete(k);
      return null;
    }));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.disable(); } catch (e) {} }
    await self.clients.claim();
  })());
});

function parseRange(header, size) {
  if (!header) return null;
  const m = /bytes=(\d*)-(\d*)/.exec(header);
  if (!m) return null;
  let start, end;
  if (m[1] === '' && m[2] === '') return null;
  if (m[1] === '') { // suffix: last N bytes
    const n = parseInt(m[2], 10); start = Math.max(0, size - n); end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  }
  if (isNaN(start) || start >= size || end < start) return null;
  return { start: start, end: end };
}

async function handleAudio(req) {
  if (req.method !== 'GET') return fetch(req);
  let cache = null, hit = null;
  try { cache = await caches.open(AUDIO_CACHE); hit = await cache.match(req.url); } catch (e) {}
  if (!hit) {
    // 캐시에 없으면 원본 서버로 그대로 통과 (스트리밍)
    return fetch(req);
  }
  const type = hit.headers.get('content-type') || 'audio/mpeg';
  const rangeHeader = req.headers.get('range');
  const common = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
    'Cache-Control': 'public, max-age=31536000',
  };
  if (!rangeHeader) {
    try {
      const buf = await hit.arrayBuffer();
      return new Response(buf, { status: 200, statusText: 'OK', headers: Object.assign({}, common, { 'Content-Length': String(buf.byteLength) }) });
    } catch (e) { return hit; }
  }
  let blob;
  try { blob = await hit.blob(); } catch (e) { return hit; }
  const size = blob.size;
  const range = parseRange(rangeHeader, size);
  if (!range) {
    return new Response(null, { status: 416, statusText: 'Range Not Satisfiable', headers: Object.assign({}, common, { 'Content-Range': 'bytes */' + size }) });
  }
  const chunk = blob.slice(range.start, range.end + 1, type);
  return new Response(chunk, {
    status: 206, statusText: 'Partial Content',
    headers: Object.assign({}, common, {
      'Content-Length': String(chunk.size),
      'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size,
    }),
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 다른 출처(위키미디어 음원) → 오프라인 음원 캐시 우선
  if (url.origin !== self.location.origin) {
    if (req.headers.get('range') || /upload\.wikimedia\.org$/.test(url.hostname) || url.pathname.match(/\.(mp3|ogg|oga|flac|opus)$/i)) {
      event.respondWith(handleAudio(req));
    }
    return;
  }
  // 같은 출처 → 앱 셸 캐시 우선
  event.respondWith((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok && (res.type === 'basic' || res.type === 'default')) { cache.put(req, res.clone()).catch(() => {}); }
      return res;
    } catch (e) {
      try { const cache = await caches.open(SHELL_CACHE); const idx = await cache.match('./index.html', { ignoreSearch: true }); if (idx) return idx; } catch (e2) {}
      return new Response('오프라인 상태예요', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
