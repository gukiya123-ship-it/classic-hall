/*!
 * Classic Hall v2.0.0 — 클래식 명곡 PWA
 * 순수 바닐라 JS (프레임워크 없음) · 577곡 · 인기순 · 모음집 · 오프라인 음원 캐시
 */
(function () {
  'use strict';

  const D = window.CH_DATA;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const trackById = new Map(D.tracks.map((t) => [t.id, t]));
  const compById = new Map(D.composers.map((c) => [c.id, c]));
  const eraById = D.eras;
  const moodKo = Object.fromEntries(D.moods.map((m) => [m.id, m.ko]));
  const kindKo = Object.fromEntries(D.kinds.map((k) => [k.id, k.ko]));
  const ERA_ORDER = ['baroque', 'classical', 'romantic', 'impressionist'];
  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
  const PAGE = 40;
  const AUDIO_CACHE = 'classic-hall-audio-v1';

  // ───────────── 저장소 ─────────────
  const store = {
    get(key, def) { try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} },
  };
  const readRaw = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const writeRaw = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  // ───────────── 상태 ─────────────
  function uid(prefix) { return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function sanitizeCollections(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => ({ id: p.id, name: p.name, ids: Array.isArray(p.ids) ? p.ids.filter((id) => trackById.has(id)) : [] }));
  }
  const S = {
    tab: 'home', composerOpen: null, playlistOpen: null, libSeg: 'fav',
    filter: 'all', search: '', sort: store.get('ch_sort_v1', 'pop'), limit: PAGE,
    queue: [], baseQueue: [], qi: -1, trackId: null, shuffle: false, repeat: 'off', speed: 1,
    favs: new Set((store.get('ch_fav_v1', []) || []).filter((id) => trackById.has(id))),
    playlists: sanitizeCollections(store.get('ch_playlists_v1', [])),
    sleep: { mode: null, endsAt: 0 },
    theme: document.documentElement.getAttribute('data-theme') === 'sepia' ? 'sepia' : 'night',
    toastTimer: null, seekDragging: false,
    addSheet: { trackId: null, playlistId: null },
    nameSheet: { mode: 'create', playlistId: null, addTrackId: null },
    autoOffline: store.get('ch_autooffline_v1', true) !== false,
  };

  // ───────────── 오프라인 음원 캐시 (Cache Storage) ─────────────
  const offline = {
    urls: new Set(), bytes: new Map(), ready: false,
    running: false, paused: false, fails: new Set(), lastError: '', yielded: false,
    get count() { let n = 0; for (const t of D.tracks) if (this.urls.has(t.url)) n++; return n; },
    get totalBytes() { let b = 0; for (const t of D.tracks) if (this.urls.has(t.url)) b += (this.bytes.get(t.url) || t.bytes || 0); return b; },
  };
  function cacheAvailable() { return typeof caches !== 'undefined' && !!(window.CacheStorage || window.caches); }
  async function openAudioCache() { return await caches.open(AUDIO_CACHE); }
  async function loadOfflineState() {
    if (!cacheAvailable()) { offline.ready = true; return; }
    try {
      const cache = await openAudioCache();
      const keys = await cache.keys();
      offline.urls = new Set(keys.map((r) => r.url));
      for (const req of keys) {
        try { const res = await cache.match(req); const len = Number(res && res.headers.get('content-length')) || 0; if (len) offline.bytes.set(req.url, len); } catch (e) {}
      }
    } catch (e) {}
    offline.ready = true;
  }
  function isOffline(t) { return offline.urls.has(t.url); }
  async function cacheTrack(t, signal) {
    if (!cacheAvailable()) throw new Error('no-cache-api');
    if (offline.urls.has(t.url)) return true;
    const res = await fetch(t.url, { cache: 'no-store', signal: signal });
    if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'err'));
    const ct = res.headers.get('content-type') || '';
    if (ct.indexOf('audio') !== 0 && ct.indexOf('video') !== 0 && ct.indexOf('ogg') < 0) throw new Error('not-audio');
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 20000) throw new Error('too-small');
    const cache = await openAudioCache();
    await cache.put(t.url, new Response(buf, { status: 200, headers: { 'Content-Type': ct || 'audio/mpeg', 'Content-Length': String(buf.byteLength), 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' } }));
    offline.urls.add(t.url);
    offline.bytes.set(t.url, buf.byteLength);
    return true;
  }
  function startAutoDownload(force) {
    if (!cacheAvailable() || !navigator.onLine) { updateOfflineUI(); return; }
    if (!force && !S.autoOffline) { updateOfflineUI(); return; }
    const conn = navigator.connection || {};
    if (!force && conn.saveData) { offline.lastError = '데이터 절약 모드(saveData)라 자동 저장을 건너뛰었어요'; updateOfflineUI(); return; }
    if (offline.running) {
      const wasPaused = offline.paused; offline.paused = false;
      if (force) { offline.fails.clear(); offline.cooldownUntil = 0; offline.streak429 = 0; offline.lastError = ''; }
      updateOfflineUI(); if (wasPaused) pumpOffline(); return;
    }
    offline.running = true; offline.paused = false; offline.lastError = ''; offline.yielded = false; offline.cooldownUntil = 0; offline.streak429 = 0;
    if (force) offline.fails.clear();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {}
    updateOfflineUI();
    setTimeout(pumpOffline, 50);
  }
  // ── 재생 우선 백그라운드 저장 ──
  // 지금 듣는 곡 버퍼링이 항상 1순위다. 재생 중 버퍼가 부족하거나 끊김 직후에는 백그라운드 저장을 멈추고 양보하며,
  // 다운로드는 항상 1곡씩만(동시성 1), 곡 사이 간격을 두고, 429가 나면 4→8→16→32→60초로 지수 백오프한다.
  function startPump(delay) { setTimeout(pumpOffline, Math.max(0, delay == null ? 60 : delay)); }
  async function pumpOffline() {
    if (!offline.running || offline.paused) { offline.yielded = false; updateOfflineUI(); return; }
    if (!navigator.onLine) { offline.paused = true; offline.lastError = '오프라인 상태 — 연결되면 이어서 저장해요'; updateOfflineUI(); return; }
    // 1) 재생이 네트워크를 아껴 써야 하면 잠시 양보 (지금 듣는 곡 버퍼링이 1순위)
    if (Date.now() < net.yieldUntil || playbackNeedsNet()) {
      if (!offline.yielded) { offline.yielded = true; updateOfflineUI(); }
      startPump(700);
      return;
    }
    if (offline.yielded) { offline.yielded = false; updateOfflineUI(); }
    // 2) 429 백오프 중이면 대기
    const coolLeft = (offline.cooldownUntil || 0) - Date.now();
    if (coolLeft > 0) { startPump(Math.max(400, coolLeft)); return; }
    // 3) 재생 중이면 '다음 곡' 하나만 먼저, 아니면 카탈로그 순서
    const next = playingNow() ? upNextTrack() : null;
    let t = null;
    if (next && !offline.urls.has(next.url) && !offline.fails.has(next.id) && !offline.inflight) t = next;
    if (!t) t = D.tracks.find((x) => !offline.urls.has(x.url) && !offline.fails.has(x.id) && x.id !== offline.inflight);
    if (!t) {
      if (offline.inflight) { startPump(500); return; }
      offline.running = false; offline.yielded = false; updateOfflineUI(); refreshOffMarks();
      if (offline.count >= D.tracks.length) toast('오프라인 저장 완료 · ' + D.tracks.length + '곡');
      return;
    }
    // 4) 한 곡씩만 받는다
    offline.inflight = t.id;
    const ctrl = new AbortController();
    net.ctrl = ctrl;
    let ok = false;
    try { await cacheTrack(t, ctrl.signal); ok = true; }
    catch (e) {
      const msg = String((e && e.message) || e);
      if (e && e.name === 'AbortError') { /* 재생 양보로 중단 — 실패 아님 */ }
      else if (msg.indexOf('quota') >= 0 || msg.indexOf('QuotaExceeded') >= 0) { offline.paused = true; offline.lastError = '저장 공간이 부족해요 — 일부만 저장했어요'; }
      else if (msg.indexOf('429') >= 0) {
        offline.streak429 = (offline.streak429 || 0) + 1;
        const cool = Math.min(60000, 4000 * Math.pow(2, Math.min(4, offline.streak429 - 1)));
        offline.cooldownUntil = Date.now() + cool;
        offline.lastError = '서버가 잠시 바쁩니다(429) — ' + Math.round(cool / 1000) + '초 쉬었다가 이어서 저장할게요';
      } else { offline.fails.add(t.id); }
    } finally {
      if (net.ctrl === ctrl) net.ctrl = null;
      offline.inflight = null;
    }
    if (ok) { offline.streak429 = 0; offline.lastError = ''; refreshOffMarks(); }
    updateOfflineUI();
    if (!offline.running || offline.paused) return;
    // 5) 곡 사이 휴식 — 재생 중이면 넉넉히(1.5초), 쉬는 중엔 짧게
    let wait = playingNow() ? 1500 : 300;
    if ((offline.cooldownUntil || 0) > Date.now()) wait = Math.max(wait, offline.cooldownUntil - Date.now());
    startPump(wait);
  }
  function upNextTrack() {
    if (!S.queue.length || S.qi < 0) return null;
    let nid = null;
    if (S.qi + 1 < S.queue.length) nid = S.queue[S.qi + 1];
    else if (S.repeat === 'all') nid = S.queue[0];
    return nid ? trackById.get(nid) || null : null;
  }
  let silentBusy = false, silentCtrl = null;
  function cacheCurrentTrackSilently() {
    // 재생 스트리밍과 대역폭을 다투지 않도록, 지금 곡이 끝까지 버퍼링되어 더 이상 네트워크를 쓰지 않게 된 뒤에만 한 곡만 조용히 캐시한다.
    if (silentBusy) return;
    const t = currentTrack();
    if (!t || isOffline(t) || !cacheAvailable() || !navigator.onLine) return;
    silentBusy = true;
    setTimeout(async () => {
      try {
        const cur = currentTrack();
        if (!cur || isOffline(cur) || !bufferedToEnd()) return;
        if (playingNow() && playbackNeedsNet()) return;
        const ctrl = new AbortController(); silentCtrl = ctrl;
        await cacheTrack(cur, ctrl.signal);
        updateOfflineUI(); refreshOffMarks();
      }
      catch (e) {}
      finally { silentBusy = false; silentCtrl = null; }
    }, 2500);
  }
  async function clearOfflineCache() {
    try { await caches.delete(AUDIO_CACHE); } catch (e) {}
    offline.urls.clear(); offline.bytes.clear(); offline.fails.clear(); offline.running = false; offline.paused = false;
    updateOfflineUI(); refreshOffMarks(); renderHomeIfNeeded();
    toast('저장된 음원을 모두 비웠어요');
  }
  function fmtMB(bytes) { const mb = bytes / 1024 / 1024; return mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : Math.round(mb) + ' MB'; }

  let offlineUITimer = null;
  function updateOfflineUI() {
    if (offlineUITimer) return;
    offlineUITimer = setTimeout(() => { offlineUITimer = null; paintOfflineUI(); }, 120);
  }
  function paintOfflineUI() {
    const total = D.tracks.length;
    const n = offline.count;
    const sub = $('#offlineSub'); if (!sub) return;
    sub.textContent = '저장됨 ' + n + ' / ' + total + '곡 · ' + fmtMB(offline.totalBytes);
    $('#offlineBar').style.width = (total ? (n / total * 100) : 0).toFixed(2) + '%';
    const st = $('#offlineStatus');
    if (offline.running && !offline.paused) {
      if (offline.yielded && !offline.lastError) st.textContent = '재생 우선 — 저장을 잠시 양보했어요 · ' + n + ' / ' + total + '곡 · ' + fmtMB(offline.totalBytes);
      else st.textContent = offline.lastError || ('오프라인 저장 중 · ' + n + ' / ' + total + '곡 · ' + fmtMB(offline.totalBytes));
    }
    else if (offline.paused && offline.running) st.textContent = offline.lastError || ('일시정지됨 · ' + n + ' / ' + total + '곡');
    else if (n >= total) st.textContent = '모든 곡이 오프라인 저장 완료 — 비행기 모드에서도 들을 수 있어요';
    else st.textContent = offline.lastError || ('대기 중 · 아직 ' + (total - n) + '곡 남음');
    const tog = $('#autoOffToggle');
    tog.classList.toggle('is-on', !!S.autoOffline); tog.setAttribute('aria-checked', String(!!S.autoOffline));
    const pauseBtn = $('#offlinePause');
    pauseBtn.textContent = (offline.running && offline.paused) ? '계속' : '일시정지';
    pauseBtn.disabled = !offline.running;
    const hasFails = offline.fails.size > 0;
    $('#offlineAll').textContent = hasFails ? ('실패 ' + offline.fails.size + '곡 재시도') : (n >= total ? '모두 저장됨 ✓' : '전체 저장');
    $('#offlineAll').disabled = (n >= total && !hasFails);
    $('#offlineClear').disabled = n === 0;
    // 저장 용량
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then((e) => {
        const q = $('#offlineQuota'); if (!q) return;
        const used = fmtMB(e.usage || 0), quota = fmtMB(e.quota || 0);
        q.textContent = '앱 사용량 ' + used + ' · 기기 여유 ' + quota + ' · 자동 오프라인 저장 ' + (S.autoOffline ? '켜짐' : '꺼짐');
      }).catch(() => {});
    }
    // 재생 화면 저장 버튼
    const t = currentTrack();
    if (t) updateOfflinePill(t);
  }
  function updateOfflinePill(t) {
    if (!t) return;
    const on = isOffline(t);
    const b = $('#btnOffline');
    b.classList.toggle('is-on', on);
    $('#offlineLabel').textContent = on ? '저장됨' : '저장';
    b.setAttribute('aria-label', on ? '오프라인 저장됨' : '오프라인 저장');
  }
  function refreshOffMarks() {
    $$('.track-row').forEach((r) => {
      const t = trackById.get(r.dataset.id);
      if (t) r.classList.toggle('is-off', isOffline(t));
    });
    updateOfflinePill(currentTrack());
    if (S.tab === 'home') renderChips();
  }
  function renderHomeIfNeeded() { if (S.tab === 'home') { renderChips(); renderTrackList(); } }

  // ───────────── 오디오 ─────────────
  const audio = $('#audio');
  audio.preload = 'auto';
  audio.setAttribute('playsinline', '');
  const wa = { ctx: null, gain: null, src: null, tried: false, failed: false };
  let errorStreak = 0;
  let pendingSeek = 0;
  let lastSave = 0;
  // 재생 우선 네트워크 양보 상태
  const net = { yieldUntil: 0, ctrl: null };
  let playIntent = false;      // 사용자가 지금 재생을 원하는 상태인가
  let stallSince = 0;          // 버퍼가 부족한 상태가 시작된 시각
  let recoveries = 0;
  let lastRecoveryAt = 0;

  function bufferedAhead() {
    try {
      const ct = audio.currentTime || 0, b = audio.buffered;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= ct + 0.3 && b.end(i) > ct) return Math.max(0, b.end(i) - ct);
      }
    } catch (e) {}
    return 0;
  }
  function bufferedToEnd() {
    const d = audioDur(currentTrack());
    if (!(d > 0)) return false;
    return bufferedAhead() + (audio.currentTime || 0) >= d - 0.75;
  }
  function playingNow() { return !!S.trackId && !audio.paused && !audio.ended; }
  function currentCached() { const t = currentTrack(); return !!(t && isOffline(t)); }
  // 지금 재생이 네트워크를 써야 하고 아직 버퍼가 넉넉하지 않은가
  function playbackNeedsNet() {
    if (!playingNow()) return false;
    if (currentCached()) return false;
    if (bufferedToEnd()) return false;
    return audio.readyState < 4 || bufferedAhead() < 25;
  }
  function abortBackground() {
    if (net.ctrl) { try { net.ctrl.abort(); } catch (e) {} }
    if (silentCtrl) { try { silentCtrl.abort(); } catch (e) {} }
  }
  // 백그라운드 저장을 즉시 멈추고 일정 시간 양보
  function yieldBackground(ms) {
    net.yieldUntil = Math.max(net.yieldUntil, Date.now() + (ms || 5000));
    abortBackground();
  }
  function clearStallWatch() { stallSince = 0; }
  // 버퍼가 부족한 상태(readyState<3)가 계속되면 감시 구간에서 복구를 시도한다
  setInterval(() => {
    if (!S.trackId || !playIntent || audio.paused || audio.ended) { stallSince = 0; return; }
    if (audio.readyState >= 3) { stallSince = 0; return; }
    const now = Date.now();
    if (!stallSince) { stallSince = now; return; }
    const limit = audio.readyState >= 2 ? 3500 : 8000;
    if (now - stallSince >= limit) { stallSince = 0; recoverPlayback('watchdog'); }
  }, 800);
  // 끊김(stalled)이나 로드 오류 시: 백그라운드 다운로드를 끊고, 같은 위치에서 스트림을 다시 연다.
  function recoverPlayback(reason) {
    if (!S.trackId) return;
    const t = currentTrack(); if (!t) return;
    clearStallWatch();
    if (recoveries >= 4) {
      recoveries = 0; playIntent = false;
      toast('네트워크가 불안정해 이 곡을 넘어갈게요');
      if (S.queue.length > 1) nextTrack(true); else stopAtEnd();
      return;
    }
    recoveries += 1; lastRecoveryAt = Date.now();
    const pos = audio.currentTime || 0;
    yieldBackground(6000);
    try { audio.pause(); } catch (e) {}
    pendingSeek = pos;
    try { audio.load(); } catch (e) {}
    doPlay();
  }

  // ───────────── 유틸 ─────────────
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec); const m = Math.floor(s / 60); const r = s % 60;
    if (m >= 60) { const h = Math.floor(m / 60); return h + ':' + String(m % 60).padStart(2, '0') + ':' + String(r).padStart(2, '0'); }
    return m + ':' + String(r).padStart(2, '0');
  }
  function fmtMin(sec) {
    const m = Math.round(sec / 60);
    if (m >= 60) { const h = Math.floor(m / 60); return h + '시간 ' + (m % 60 ? (m % 60) + '분' : ''); }
    return m + '분';
  }
  function tracksOfComposer(cid) { return D.tracks.filter((t) => t.c === cid); }
  function tracksOfMood(mood) { return D.tracks.filter((t) => t.moods.includes(mood)); }
  function sumDur(list) { return list.reduce((a, t) => a + (t.dur || 0), 0); }
  function currentTrack() { return S.trackId ? trackById.get(S.trackId) : null; }
  function composerOf(t) { return compById.get(t.c); }
  function eraOf(t) { return eraById[composerOf(t).era]; }
  function isFav(id) { return S.favs.has(id); }
  function favIds() { return D.tracks.filter((t) => S.favs.has(t.id)).map((t) => t.id); }
  function playlistById(id) { return S.playlists.find((p) => p.id === id) || null; }
  function artHTML(comp) {
    if (comp.imgSm) return '<img src="' + comp.imgSm + '" alt="' + esc(comp.ko) + '" loading="lazy" decoding="async">';
    return '<span class="mono">' + esc(comp.initial) + '</span>';
  }
  function artBigHTML(comp) {
    if (comp.img) return '<img src="' + comp.img + '" alt="' + esc(comp.ko) + '" decoding="async">';
    return '<span class="mono">' + esc(comp.initial) + '</span>';
  }

  // ───────────── 토스트 · 시트 ─────────────
  function toast(msg) {
    const el = $('#toast'); el.textContent = msg; el.hidden = false;
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    clearTimeout(S.toastTimer); S.toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }
  function openSheet(el) { $$('.sheet').forEach((s) => { s.hidden = true; }); $('#sheetBackdrop').hidden = false; el.hidden = false; }
  function closeSheets() { $$('.sheet').forEach((s) => { s.hidden = true; }); $('#sheetBackdrop').hidden = true; }

  // ───────────── 테마 ─────────────
  function applyTheme(next) {
    S.theme = next === 'sepia' ? 'sepia' : 'night';
    document.documentElement.setAttribute('data-theme', S.theme);
    $('#themeColorMeta').setAttribute('content', S.theme === 'sepia' ? '#f4efe4' : '#070b09');
    writeRaw('ch_theme_v1', S.theme);
  }
  $('#themeBtn').addEventListener('click', () => { applyTheme(S.theme === 'sepia' ? 'night' : 'sepia'); toast(S.theme === 'sepia' ? '세피아 테마로 바꿨어요' : '다크 테마로 바꿨어요'); });

  // ───────────── 라우팅 ─────────────
  function go(hash) { if (location.hash === hash) route(hash); else location.hash = hash; }
  function route(hash) {
    const h = String(hash || '').replace(/^#/, '');
    let tab = 'home', composerOpen = null, playlistOpen = null;
    if (h.indexOf('composer/') === 0) { tab = 'composers'; composerOpen = decodeURIComponent(h.slice(9)); if (!compById.has(composerOpen)) composerOpen = null; }
    else if (h === 'composers') tab = 'composers';
    else if (h === 'now') tab = 'now';
    else if (h.indexOf('library/pl/') === 0) { tab = 'library'; playlistOpen = h.slice(11); S.libSeg = 'pl'; if (!playlistById(playlistOpen)) playlistOpen = null; }
    else if (h === 'library') tab = 'library';
    S.tab = tab; S.composerOpen = composerOpen; S.playlistOpen = playlistOpen;
    renderAll(); window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', () => route(location.hash));

  // ───────────── 홈 ─────────────
  function greeting() {
    const h = new Date().getHours();
    if (h >= 5 && h < 11) return { en: 'GOOD MORNING', mood: 'morning', label: '아침 추천 재생', title: '상쾌한 아침, 클래식과 함께' };
    if (h >= 11 && h < 17) return { en: 'GOOD AFTERNOON', mood: 'focus', label: '집중 추천 재생', title: '오늘은 어떤 클래식이 좋을까요?' };
    if (h >= 17 && h < 22) return { en: 'GOOD EVENING', mood: 'rest', label: '휴식 추천 재생', title: '하루의 끝, 클래식으로 쉬어 가요' };
    return { en: 'GOOD NIGHT', mood: 'sleep', label: '수면 추천 재생', title: '오늘 밤은 이 멜로디와 함께' };
  }
  function deckTracks(mood) { return tracksOfMood(mood); }

  function renderDecks() {
    $('#deckRow').innerHTML = D.decks.map((d) => {
      const list = deckTracks(d.mood);
      const faces = d.composers.map((cid) => { const c = compById.get(cid); return '<span class="deck-face">' + artHTML(c) + '</span>'; }).join('');
      const firstComp = compById.get(d.composers[0]);
      return '<article class="deck-card" data-era="' + firstComp.era + '" data-deckview="' + d.id + '" style="--deck-color:var(--era-c);--deck-glow:var(--era-glow)">' +
        '<span class="deck-tag">' + esc(d.tag) + '</span>' +
        '<h3 class="deck-name">' + esc(d.name) + '</h3>' +
        '<p class="deck-desc">' + esc(d.desc) + '</p>' +
        '<div class="deck-foot"><div class="deck-faces" aria-hidden="true">' + faces + '</div>' +
        '<span class="deck-count">' + list.length + '곡</span>' +
        '<button class="deck-play" data-deck="' + d.mood + '"><svg class="ico"><use href="#i-play"/></svg>재생</button></div></article>';
    }).join('');
  }

  function renderChips() {
    const total = D.tracks.length;
    const items = [{ id: 'all', ko: '전체', n: total }];
    D.moods.forEach((m) => items.push({ id: m.id, ko: m.ko, n: tracksOfMood(m.id).length }));
    D.kinds.forEach((k) => items.push({ id: k.id, ko: k.ko, n: D.tracks.filter((t) => t.kind === k.id).length }));
    items.push({ id: 'offline', ko: '오프라인', n: offline.count });
    $('#filterChips').innerHTML = items.map((it) =>
      '<button class="chip' + (S.filter === it.id ? ' is-on' : '') + '" role="tab" aria-selected="' + (S.filter === it.id) + '" data-chip="' + it.id + '">' + esc(it.ko) + '<span class="chip-count">' + it.n + '</span></button>'
    ).join('');
  }

  function renderSort() {
    const items = [{ id: 'pop', ko: '인기순' }, { id: 'composer', ko: '작곡가순' }, { id: 'short', ko: '짧은순' }];
    $('#sortRow').innerHTML = items.map((it) =>
      '<button class="sort-pill' + (S.sort === it.id ? ' is-on' : '') + '" data-sort="' + it.id + '" role="tab" aria-selected="' + (S.sort === it.id) + '">' + it.ko + '</button>'
    ).join('');
  }

  function visibleTracks() {
    let arr = D.tracks.slice();
    if (S.filter !== 'all') {
      if (S.filter === 'offline') arr = arr.filter((t) => isOffline(t));
      else if (moodKo[S.filter]) arr = arr.filter((t) => t.moods.includes(S.filter));
      else arr = arr.filter((t) => t.kind === S.filter);
    }
    const q = S.search.trim().toLowerCase();
    if (q) {
      arr = arr.filter((t) => {
        const c = composerOf(t);
        return (t.ko + ' ' + t.orig + ' ' + t.work + ' ' + c.ko + ' ' + c.orig + ' ' + t.performer + ' ' + eraById[c.era].ko).toLowerCase().indexOf(q) >= 0;
      });
    }
    if (S.sort === 'composer') { const order = new Map(D.composers.map((c, i) => [c.id, i])); arr.sort((a, b) => (order.get(a.c) - order.get(b.c)) || (b.pop - a.pop)); }
    else if (S.sort === 'short') arr.sort((a, b) => a.dur - b.dur);
    else arr.sort((a, b) => b.pop - a.pop);
    return arr;
  }

  function trackRowHTML(t, ctx, opts) {
    opts = opts || {};
    const c = composerOf(t); const era = eraById[c.era]; const fav = isFav(t.id); const cur = S.trackId === t.id;
    const sub = opts.sub || (esc(era.ko) + ' · ' + esc(kindKo[t.kind]) + (t.moods[0] ? ' · ' + esc(moodKo[t.moods[0]]) : ''));
    let side = '<span class="track-dur">' + fmt(t.dur) + (isOffline(t) ? '<span class="off-mark" title="오프라인 저장됨">✓</span>' : '') + '</span>';
    if (opts.reorder) {
      side += '<button class="row-btn" data-action="plUp" data-id="' + t.id + '" aria-label="위로"><svg class="ico"><use href="#i-up"/></svg></button>' +
              '<button class="row-btn" data-action="plDown" data-id="' + t.id + '" aria-label="아래로"><svg class="ico"><use href="#i-down"/></svg></button>' +
              '<button class="row-btn" data-action="plRemove" data-id="' + t.id + '" aria-label="빼기"><svg class="ico"><use href="#i-x"/></svg></button>';
    } else if (opts.removeAction) {
      side += '<button class="fav-btn" data-action="' + opts.removeAction + '" data-id="' + t.id + '" aria-label="빼기"><svg class="ico"><use href="#i-x"/></svg></button>';
    } else {
      side += '<button class="row-btn add-btn" data-action="addto" data-id="' + t.id + '" aria-label="모음집에 담기"><svg class="ico"><use href="#i-plus"/></svg></button>' +
              '<button class="fav-btn' + (fav ? ' is-on' : '') + '" data-action="fav" data-id="' + t.id + '" aria-label="좋아요" aria-pressed="' + fav + '"><svg class="ico ico-heart"><use href="#i-heart"/></svg><svg class="ico ico-heart-on"><use href="#i-heart-fill"/></svg></button>';
    }
    return '<div class="track-row' + (cur ? ' is-playing' : '') + (isOffline(t) ? ' is-off' : '') + '" data-era="' + c.era + '" data-id="' + t.id + '">' +
      '<button class="track-main" data-play="' + t.id + '" data-ctx="' + ctx + '" aria-label="' + esc(t.ko + ' 재생') + '">' +
        '<span class="track-art">' + artHTML(c) + '<span class="track-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span></span>' +
        '<span class="track-info"><span class="track-title">' + esc(t.ko) + '</span>' +
          '<span class="track-sub"><span class="sub-composer">' + esc(c.ko) + '</span><span class="track-dot"></span><span class="sub-mood">' + sub + '</span></span></span>' +
      '</button>' +
      '<span class="track-side">' + side + '</span></div>';
  }

  function renderTrackList() {
    const arr = visibleTracks();
    $('#trackCountMeta').textContent = arr.length + '곡 · ' + fmtMin(sumDur(arr));
    const shown = arr.slice(0, S.limit);
    $('#trackList').innerHTML = shown.map((t) => trackRowHTML(t, 'home')).join('');
    $('#trackEmpty').hidden = arr.length > 0;
    const lm = $('#loadMore');
    if (arr.length > S.limit) { lm.hidden = false; $('#loadMoreLabel').textContent = '더 보기 (' + shown.length + ' / ' + arr.length + '곡)'; }
    else lm.hidden = true;
  }

  function renderHome() {
    const g = greeting();
    $('#heroEyebrow').textContent = g.en;
    $('#heroTitle').textContent = g.title;
    $('#heroPlayLabel').textContent = g.label;
    $('#heroPlay').dataset.mood = g.mood;
    $('#heroSub').textContent = '바흐부터 라벨까지, ' + D.composers.length + '인의 작곡가 · ' + D.tracks.length + '곡의 명곡.';
    renderDecks(); renderChips(); renderSort();
    $('#searchInput').value = S.search;
    $('#searchClear').hidden = !S.search;
    renderTrackList();
  }

  // ───────────── 작곡가 ─────────────
  function renderComposerIndex() {
    $('#eraSections').innerHTML = ERA_ORDER.map((eraId) => {
      const era = eraById[eraId];
      const list = D.composers.filter((c) => c.era === eraId);
      const cards = list.map((c) => {
        const ts = tracksOfComposer(c.id);
        const photo = c.img ? '<img src="' + c.imgSm + '" alt="' + esc(c.ko) + ' 초상" loading="lazy" decoding="async">' : '<span class="mono">' + esc(c.initial) + '</span>';
        return '<button class="composer-card" data-era="' + c.era + '" data-composer="' + c.id + '" aria-label="' + esc(c.ko + ' 작곡가 보기') + '">' +
          '<span class="composer-photo">' + photo + '<span class="era-badge">' + esc(era.ko) + '</span></span>' +
          '<span class="composer-name">' + esc(c.ko) + '</span>' +
          '<span class="composer-orig">' + esc(c.orig) + '</span>' +
          '<span class="composer-meta">' + esc(c.years) + ' · ' + esc(c.nat) + ' · <b>' + ts.length + '곡</b></span>' +
          '<span class="composer-blurb">' + esc(c.blurb) + '</span></button>';
      }).join('');
      return '<section class="era-section" data-era="' + eraId + '">' +
        '<div class="era-head"><span class="era-badge">' + esc(era.ko) + '</span><span class="era-name">' + esc(era.ko) + '</span><span class="era-en">' + esc(era.en) + ' · ' + esc(era.years) + '</span><span class="era-bar"></span><span class="era-n">' + list.length + '인</span></div>' +
        '<div class="composer-grid">' + cards + '</div></section>';
    }).join('');
  }

  function renderComposerDetail(cid) {
    const c = compById.get(cid); const era = eraById[c.era];
    const ts = tracksOfComposer(cid).slice().sort((a, b) => b.pop - a.pop);
    const photo = c.img ? '<img src="' + c.img + '" alt="' + esc(c.ko) + ' 초상">' : '<span class="mono">' + esc(c.initial) + '</span>';
    const offN = ts.filter(isOffline).length;
    $('#composerDetail').innerHTML =
      '<button class="composer-back" data-action="composerBack"><svg class="ico"><use href="#i-back"/></svg>작곡가</button>' +
      '<div data-era="' + c.era + '">' +
        '<div class="composer-hero">' +
          '<div class="composer-hero-photo">' + photo + '</div>' +
          '<div class="composer-hero-text">' +
            '<span class="era-badge">' + esc(era.ko) + ' · ' + esc(era.en) + '</span>' +
            '<h1 class="composer-hero-name">' + esc(c.ko) + '</h1>' +
            '<p class="composer-hero-orig">' + esc(c.orig) + '</p>' +
            '<p class="composer-hero-facts"><span>' + esc(c.years) + '</span><span>·</span><span>' + esc(c.nat) + '</span></p>' +
          '</div></div>' +
        '<p class="composer-hero-blurb">' + esc(c.blurb) + '</p>' +
        '<div class="composer-stats">' +
          '<div class="stat-box"><b>' + ts.length + '곡</b><span>수록된 명곡</span></div>' +
          '<div class="stat-box"><b>' + fmtMin(sumDur(ts)) + '</b><span>총 재생 시간</span></div>' +
          '<div class="stat-box"><b>' + offN + ' / ' + ts.length + '</b><span>오프라인 저장</span></div>' +
        '</div>' +
        '<div class="composer-actions">' +
          '<button class="btn-primary" data-action="composerPlay" data-composer="' + c.id + '" style="flex:1"><svg class="ico"><use href="#i-play"/></svg>전체 재생</button>' +
          '<button class="btn-ghost" data-action="composerShuffle" data-composer="' + c.id + '"><svg class="ico"><use href="#i-shuffle"/></svg>셔플</button>' +
          '<button class="btn-ghost" data-action="composerOffline" data-composer="' + c.id + '" aria-label="오프라인 저장"><svg class="ico"><use href="#i-check"/></svg></button>' +
        '</div>' +
        '<div class="section-head"><h2>' + esc(c.ko.split(' ').pop()) + '의 명곡</h2><span class="section-meta">' + ts.length + ' TRACKS · 인기순</span></div>' +
        '<div class="track-list">' + ts.map((t) => trackRowHTML(t, 'composer')).join('') + '</div>' +
      '</div>';
  }

  function renderComposers() {
    const idx = $('#composerIndex'), det = $('#composerDetail');
    if (S.composerOpen) { renderComposerDetail(S.composerOpen); idx.hidden = true; det.hidden = false; }
    else { renderComposerIndex(); idx.hidden = false; det.hidden = true; }
  }

  // ───────────── 재생 화면 ─────────────
  function renderNowView() {
    const t = currentTrack();
    $('#nowEmpty').hidden = !!t; $('#nowPlayer').hidden = !t;
    if (t) updateNowUI(t, false);
  }
  function updateNowUI(t, updateMedia) {
    const c = composerOf(t); const era = eraById[c.era];
    $('#nowPlayer').dataset.era = c.era; $('#miniPlayer').dataset.era = c.era;
    const eb = $('#nowEra'); eb.dataset.era = c.era; eb.textContent = era.ko;
    $('#nowTitle').textContent = t.ko; $('#nowOrig').textContent = t.orig.replace(/,/g, ', ');
    $('#nowWork').textContent = '작품 · ' + t.work;
    $('#nowComposerArt').innerHTML = artHTML(c);
    $('#nowComposerName').textContent = c.ko;
    $('#nowComposerSub').textContent = c.years + ' · ' + c.nat + ' · ' + era.ko + ' · ' + t.performer;
    $('#vinylArt').innerHTML = artBigHTML(c);
    const fav = isFav(t.id);
    $('#nowFav').classList.toggle('is-on', fav); $('#nowFav').setAttribute('aria-pressed', String(fav));
    $('#miniArt').innerHTML = artHTML(c); $('#miniTitle').textContent = t.ko; $('#miniComposer').textContent = c.ko + ' · ' + era.ko;
    $('#speedLabel').textContent = S.speed + '×';
    syncRepeatUI(); syncShuffleUI(); syncSleepUI(); updateOfflinePill(t);
    const total = S.queue.length;
    $('#nowQueueLabel').textContent = total > 1 ? ('NOW PLAYING · ' + (S.qi + 1) + '/' + total) : 'NOW PLAYING';
    if (updateMedia !== false) updateMediaSession(t);
    updateProgressUI();
  }
  function updateProgressUI() {
    const t = currentTrack(); const dur = audioDur(t); const cur = audio.currentTime || 0;
    const ratio = dur > 0 ? Math.min(1, cur / dur) : 0; const seek = $('#seekRange');
    if (!S.seekDragging) { seek.value = String(Math.round(ratio * 1000)); seek.style.setProperty('--p', (ratio * 100).toFixed(2) + '%'); $('#timeCur').textContent = fmt(cur); }
    $('#timeDur').textContent = fmt(dur); $('#miniBar').style.width = (ratio * 100).toFixed(2) + '%';
  }
  function audioDur(t) { if (isFinite(audio.duration) && audio.duration > 0) return audio.duration; return t ? t.dur : 0; }

  // ───────────── 재생 제어 ─────────────
  function shuffleFrom(ids, firstId) {
    const rest = ids.filter((id) => id !== firstId);
    for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = rest[i]; rest[i] = rest[j]; rest[j] = tmp; }
    return firstId ? [firstId].concat(rest) : rest;
  }
  function setQueue(ids, startIndex, useShuffle) {
    S.baseQueue = ids.slice(); const startId = ids[startIndex] || ids[0];
    if (useShuffle) { S.queue = shuffleFrom(ids, startId); S.qi = 0; }
    else { S.queue = ids.slice(); S.qi = Math.max(0, ids.indexOf(startId)); }
  }

  // 수면 타이머 페이드아웃 때만 Web Audio 게인을 쓴다 (일반 재생은 순수 HTMLAudioElement 유지 → Android 미디어 알림 호환)
  function ensureWebAudio() {
    if (wa.tried) { if (wa.ctx && wa.ctx.state === 'suspended') wa.ctx.resume().catch(() => {}); return; }
    wa.tried = true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) { wa.failed = true; return; }
      const ctx = new AC(); const src = ctx.createMediaElementSource(audio); const gain = ctx.createGain(); gain.gain.value = 1;
      src.connect(gain); gain.connect(ctx.destination);
      wa.ctx = ctx; wa.gain = gain; wa.src = src;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (e) { wa.failed = true; }
  }
  function setOutputGain(v) { v = Math.max(0, Math.min(1, v)); if (wa.gain) { try { wa.gain.gain.value = v; } catch (e) {} } else { try { audio.volume = v; } catch (e) {} } }
  function resetOutputGain() { if (wa.gain) { try { wa.gain.gain.value = 1; } catch (e) {} } try { audio.volume = 1; } catch (e) {} }

  function loadTrack(id, opts) {
    opts = opts || {};
    const t = trackById.get(id); if (!t) return;
    const sameTrack = S.trackId === id;
    S.trackId = id; errorStreak = 0; resetOutputGain(); pendingSeek = opts.seekTo || 0; clearStallWatch();
    if (!sameTrack) recoveries = 0;
    if (!sameTrack || !audio.src) { audio.preload = opts.autoplay ? 'auto' : 'metadata'; audio.src = t.url; audio.load(); }
    try { audio.playbackRate = S.speed; } catch (e) {}
    document.body.classList.add('has-track');
    if (!sameTrack) { $('#seekRange').value = '0'; $('#miniBar').style.width = '0%'; $('#timeCur').textContent = '0:00'; }
    updateMiniVisibility(); updateNowUI(t, true); updateActiveRows();
    if (opts.autoplay) doPlay(); else playIntent = false;
    if (S.tab === 'now') renderNowView();
    saveLast(true);
  }
  function doPlay() {
    try { audio.preload = 'auto'; } catch (e) {}
    playIntent = true;
    const p = audio.play();
    if (p && p.catch) p.catch((err) => {
      if (err && err.name === 'NotAllowedError') { playIntent = false; toast('한 번 더 누르면 재생을 시작해요'); }
      else if (err && err.name !== 'AbortError') toast('재생을 시작하지 못했어요');
      syncPlayState();
    });
  }
  function syncPlayState() {
    const playing = !audio.paused && !audio.ended;
    document.body.classList.toggle('is-playing', playing);
    const v = $('#vinyl'); v.classList.toggle('spinning', !audio.paused); v.classList.toggle('paused', audio.paused);
    $('#waveform').classList.toggle('is-on', playing);
    const nb = $('.nav-btn[data-tab="now"]'); if (nb) nb.classList.toggle('is-playing', playing);
    if ('mediaSession' in navigator) { try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch (e) {} }
    if (playing) cacheCurrentTrackSilently();
  }
  function togglePlay() {
    if (!S.trackId) { playDeck(greeting().mood, true); return; }
    if (audio.paused || audio.ended) { if (audio.ended) audio.currentTime = 0; doPlay(); }
    else { playIntent = false; audio.pause(); }
  }
  function nextTrack(auto) {
    if (!S.queue.length) return;
    if (S.shuffle && S.queue.length > 1) { let idx = S.qi; while (idx === S.qi) idx = Math.floor(Math.random() * S.queue.length); S.qi = idx; }
    else {
      let idx = S.qi + 1;
      if (idx >= S.queue.length) { if (auto && S.repeat !== 'all') { stopAtEnd(); return; } idx = 0; }
      S.qi = idx;
    }
    loadTrack(S.queue[S.qi], { autoplay: true });
  }
  function prevTrack() {
    if (audio.currentTime > 3) { audio.currentTime = 0; updateProgressUI(); return; }
    if (!S.queue.length) return;
    let idx = S.qi - 1; if (idx < 0) idx = S.queue.length - 1;
    S.qi = idx; loadTrack(S.queue[S.qi], { autoplay: true });
  }
  function stopAtEnd() { playIntent = false; clearStallWatch(); audio.pause(); try { audio.currentTime = 0; } catch (e) {} resetOutputGain(); syncPlayState(); updateProgressUI(); }
  function onEnded() {
    if (S.sleep.mode === 'track') { playIntent = false; try { audio.currentTime = 0; } catch (e) {} clearSleep(true); audio.pause(); syncPlayState(); toast('수면 타이머: 곡이 끝나 재생을 멈췄어요'); return; }
    if (S.repeat === 'one') { try { audio.currentTime = 0; } catch (e) {} doPlay(); return; }
    nextTrack(true);
  }
  function onError() {
    if (!S.trackId) return;
    clearStallWatch();
    if (wa.gain) resetOutputGain();
    yieldBackground(6000);
    if (playIntent && recoveries < 3) { recoverPlayback('error'); return; }
    recoveries = 0; errorStreak += 1;
    if (errorStreak <= 3) { playIntent = false; toast('이 곡을 불러오지 못했어요. 다음 곡으로 넘어갈게요'); if (S.queue.length > 1) nextTrack(true); else stopAtEnd(); }
    else { playIntent = false; toast('음원을 불러오지 못했어요. 인터넷 연결을 확인해 주세요'); stopAtEnd(); }
  }

  // ───────────── 대기열 시작 ─────────────
  function queueForCtx(ctx) {
    if (ctx === 'home') return visibleTracks().map((t) => t.id);
    if (ctx === 'composer') return S.composerOpen ? tracksOfComposer(S.composerOpen).map((t) => t.id) : D.tracks.map((t) => t.id);
    if (ctx === 'fav') return favIds();
    if (ctx === 'playlist') { const pl = playlistById(S.playlistOpen); return pl ? pl.ids.slice() : []; }
    return D.tracks.map((t) => t.id);
  }
  function playFromList(trackId, ctx) {
    const ids = queueForCtx(ctx); if (!ids.length) return;
    if (S.trackId === trackId) { if (audio.paused || audio.ended) doPlay(); else audio.pause(); return; }
    setQueue(ids, Math.max(0, ids.indexOf(trackId)), S.shuffle);
    loadTrack(trackId, { autoplay: true });
  }
  function playDeck(mood, useShuffle) {
    const list = tracksOfMood(mood); if (!list.length) return;
    const ids = list.map((t) => t.id); let firstId = ids[0];
    if (useShuffle) { const order = shuffleFrom(ids, null); firstId = order[0]; S.baseQueue = ids.slice(); S.queue = order; S.qi = 0; }
    else { S.baseQueue = ids.slice(); S.queue = ids.slice(); S.qi = 0; }
    loadTrack(firstId, { autoplay: true });
    toast(D.decks.find((d) => d.mood === mood).name + ' · ' + list.length + '곡을 재생해요');
  }
  function playComposer(cid, useShuffle) {
    const list = tracksOfComposer(cid).slice().sort((a, b) => b.pop - a.pop); if (!list.length) return;
    const ids = list.map((t) => t.id); let firstId = ids[0];
    if (useShuffle) { const order = shuffleFrom(ids, null); firstId = order[0]; S.baseQueue = ids.slice(); S.queue = order; S.qi = 0; }
    else { S.baseQueue = ids.slice(); S.queue = ids.slice(); S.qi = 0; }
    loadTrack(firstId, { autoplay: true });
  }
  function playIds(ids, useShuffle, label) {
    if (!ids.length) { toast('먼저 곡을 담아 주세요'); return false; }
    let firstId = ids[0];
    if (useShuffle) { const order = shuffleFrom(ids, null); firstId = order[0]; S.baseQueue = ids.slice(); S.queue = order; S.qi = 0; }
    else { S.baseQueue = ids.slice(); S.queue = ids.slice(); S.qi = 0; }
    loadTrack(firstId, { autoplay: true });
    if (label) toast(label);
    return true;
  }
  function toggleShuffle() {
    S.shuffle = !S.shuffle; const cur = S.trackId;
    if (S.baseQueue.length) {
      if (S.shuffle) { S.queue = shuffleFrom(S.baseQueue, cur || S.baseQueue[0]); S.qi = Math.max(0, S.queue.indexOf(cur)); }
      else { S.queue = S.baseQueue.slice(); S.qi = Math.max(0, S.queue.indexOf(cur)); }
    }
    syncShuffleUI(); if (currentTrack()) updateNowUI(currentTrack(), false);
    toast(S.shuffle ? '셔플 켜짐' : '셔플 꺼짐');
  }
  function syncShuffleUI() { const b = $('#btnShuffle'); b.classList.toggle('is-on', S.shuffle); b.setAttribute('aria-pressed', String(S.shuffle)); }
  function toggleRepeat() { S.repeat = S.repeat === 'off' ? 'all' : (S.repeat === 'all' ? 'one' : 'off'); syncRepeatUI(); toast(S.repeat === 'off' ? '반복 끔' : (S.repeat === 'all' ? '전체 반복' : '한 곡 반복')); }
  function syncRepeatUI() {
    const b = $('#btnRepeat'); b.classList.toggle('is-on', S.repeat !== 'off'); b.setAttribute('aria-pressed', String(S.repeat !== 'off'));
    b.setAttribute('aria-label', S.repeat === 'off' ? '반복 끔' : (S.repeat === 'all' ? '전체 반복' : '한 곡 반복'));
    b.querySelector('use').setAttribute('href', S.repeat === 'one' ? '#i-repeat1' : '#i-repeat');
  }
  function cycleSpeed() {
    const i = SPEEDS.indexOf(S.speed); S.speed = SPEEDS[(i + 1) % SPEEDS.length];
    try { audio.playbackRate = S.speed; } catch (e) {}
    $('#speedLabel').textContent = S.speed + '×'; toast('재생 속도 ' + S.speed + '×'); updatePositionState(); saveLast(true);
  }

  // ───────────── 수면 타이머 ─────────────
  function setSleep(opt) {
    if (opt === 'off') { clearSleep(); closeSheets(); toast('수면 타이머를 껐어요'); return; }
    if (opt === 'track') { S.sleep = { mode: 'track', endsAt: 0 }; resetOutputGain(); toast('이 곡이 끝나면 재생을 멈춰요'); }
    else {
      const min = parseInt(opt, 10); if (!min) return;
      ensureWebAudio(); resetOutputGain();
      S.sleep = { mode: 'min', endsAt: Date.now() + min * 60000, min: min };
      toast(min + '분 뒤 볼륨이 서서히 줄며 멈춰요');
    }
    closeSheets(); syncSleepUI();
  }
  function clearSleep(silent) { S.sleep = { mode: null, endsAt: 0 }; resetOutputGain(); syncSleepUI(); }
  function finishSleep() {
    playIntent = false; clearStallWatch();
    audio.pause(); try { audio.currentTime = 0; } catch (e) {}
    resetOutputGain(); S.sleep = { mode: null, endsAt: 0 }; syncSleepUI(); syncPlayState(); updateProgressUI();
    toast('수면 타이머가 끝나 재생을 멈췄어요');
  }
  function syncSleepUI() {
    const btn = $('#btnSleep'), label = $('#sleepLabel'), status = $('#sleepStatus');
    if (S.sleep.mode === 'track') { btn.classList.add('is-on'); label.textContent = '곡 끝까지'; status.hidden = false; status.textContent = '이 곡이 끝나면 멈춰요 · ' + (currentTrack() ? currentTrack().ko : ''); }
    else if (S.sleep.mode === 'min') {
      const remain = Math.max(0, S.sleep.endsAt - Date.now());
      btn.classList.add('is-on'); label.textContent = '수면 ' + fmt(remain / 1000);
      status.hidden = false; status.textContent = '수면 타이머 · ' + fmt(remain / 1000) + ' 뒤 볼륨이 서서히 줄며 멈춰요';
    } else { btn.classList.remove('is-on'); label.textContent = '수면 타이머'; status.hidden = true; status.textContent = ''; }
    $$('.sleep-opt').forEach((o) => { const on = (o.dataset.sleep === 'track' && S.sleep.mode === 'track') || (S.sleep.mode === 'min' && o.dataset.sleep === String(S.sleep.min)); o.classList.toggle('is-on', on); });
  }
  function sleepTick() {
    if (S.sleep.mode === 'min') {
      const remain = S.sleep.endsAt - Date.now();
      if (remain <= 0) { finishSleep(); return; }
      if (remain <= 15000) setOutputGain(Math.max(0.0001, remain / 15000)); else if (wa.gain) setOutputGain(1);
      syncSleepUI(); updateProgressUI();
    }
  }
  setInterval(sleepTick, 250);

  // ───────────── Media Session ─────────────
  function updateMediaSession(t) {
    if (!('mediaSession' in navigator) || !t) return;
    try {
      const c = composerOf(t), e = eraById[c.era]; const art = []; const abs = (p) => new URL(p, location.href).href;
      if (c.img) art.push({ src: abs(c.img), sizes: '360x360', type: 'image/jpeg' });
      if (c.imgSm) art.push({ src: abs(c.imgSm), sizes: '144x144', type: 'image/jpeg' });
      art.push({ src: abs('assets/icons/icon-192.png'), sizes: '192x192', type: 'image/png' });
      art.push({ src: abs('assets/icons/icon-512.png'), sizes: '512x512', type: 'image/png' });
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.ko, artist: c.ko + ' · ' + e.ko, album: 'Classic Hall — ' + t.work, artwork: art });
      updatePositionState();
    } catch (e) {}
  }
  function updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const t = currentTrack(); if (!t) return; const d = audioDur(t); if (!isFinite(d) || d <= 0) return;
    try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: S.speed, position: Math.min(Math.max(0, audio.currentTime || 0), d) }); } catch (e) {}
  }
  function setMediaHandlers() {
    if (!('mediaSession' in navigator)) return; const ms = navigator.mediaSession;
    const safe = (action, fn) => { try { ms.setActionHandler(action, fn); } catch (e) {} };
    const resumeWa = () => { if (wa.ctx && wa.ctx.state === 'suspended') wa.ctx.resume().catch(() => {}); };
    safe('play', () => { resumeWa(); doPlay(); });
    safe('pause', () => { playIntent = false; audio.pause(); });
    safe('previoustrack', () => { prevTrack(); });
    safe('nexttrack', () => { nextTrack(false); });
    safe('stop', () => { playIntent = false; audio.pause(); try { audio.currentTime = 0; } catch (e) {} });
    safe('seekbackward', (d) => { audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10)); updateProgressUI(); });
    safe('seekforward', (d) => { audio.currentTime = Math.min(audioDur(currentTrack()), audio.currentTime + ((d && d.seekOffset) || 10)); updateProgressUI(); });
    safe('seekto', (d) => { if (d && typeof d.seekTime === 'number') { audio.currentTime = d.seekTime; updateProgressUI(); } });
  }
  setMediaHandlers();

  // ───────────── 오디오 이벤트 ─────────────
  audio.addEventListener('play', () => {
    syncPlayState();
    // 재생 시작·곡 전환 순간에는 백그라운드 저장을 끊고 버퍼링에 대역폭을 몰아준다
    if (net.ctrl || silentCtrl) abortBackground();
    net.yieldUntil = Math.max(net.yieldUntil, Date.now() + 3000);
  });
  audio.addEventListener('pause', () => { clearStallWatch(); syncPlayState(); });
  audio.addEventListener('playing', () => { errorStreak = 0; clearStallWatch(); hideLoading(); syncPlayState(); });
  audio.addEventListener('canplay', () => { hideLoading(); if (audio.readyState >= 3) clearStallWatch(); });
  audio.addEventListener('waiting', () => { showLoading(); if (playIntent) net.yieldUntil = Math.max(net.yieldUntil, Date.now() + 6000); });
  audio.addEventListener('stalled', () => { showLoading(); if (playIntent) net.yieldUntil = Math.max(net.yieldUntil, Date.now() + 6000); });
  audio.addEventListener('loadedmetadata', () => {
    if (pendingSeek > 0) {
      const d = audioDur(currentTrack());
      try { audio.currentTime = Math.min(pendingSeek, Math.max(0, (isFinite(audio.duration) ? audio.duration : d) - 1)); } catch (e) {}
      pendingSeek = 0;
    }
    updateProgressUI(); updatePositionState();
  });
  audio.addEventListener('durationchange', updateProgressUI);
  audio.addEventListener('timeupdate', () => { updateProgressUI(); const now = Date.now(); if (now - lastSave > 4000) { saveLast(); lastSave = now; } if (recoveries && now - lastRecoveryAt > 6000) recoveries = 0; });
  audio.addEventListener('seeked', () => { updateProgressUI(); updatePositionState(); });
  audio.addEventListener('ratechange', updatePositionState);
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('error', onError);
  function showLoading() { const b = $('#btnPlay'); if (b) b.classList.add('is-loading'); }
  function hideLoading() { const b = $('#btnPlay'); if (b) b.classList.remove('is-loading'); }

  const seekRange = $('#seekRange');
  seekRange.addEventListener('input', () => {
    S.seekDragging = true; const t = currentTrack(); if (!t) return; const dur = audioDur(t);
    const sec = (Number(seekRange.value) / 1000) * dur;
    seekRange.style.setProperty('--p', ((Number(seekRange.value) / 10)).toFixed(2) + '%');
    $('#timeCur').textContent = fmt(sec);
  });
  const commitSeek = () => {
    const t = currentTrack(); S.seekDragging = false; if (!t) return; const dur = audioDur(t);
    const sec = (Number(seekRange.value) / 1000) * dur;
    try { audio.currentTime = Math.max(0, Math.min(sec, dur - 0.05)); } catch (e) {}
    updateProgressUI(); updatePositionState(); saveLast(true);
  };
  seekRange.addEventListener('change', commitSeek);
  seekRange.addEventListener('pointerup', () => { if (S.seekDragging) commitSeek(); });
  seekRange.addEventListener('touchend', () => { if (S.seekDragging) commitSeek(); });

  // ───────────── 좋아요 · 모음집 ─────────────
  function saveFavs() { store.set('ch_fav_v1', Array.from(S.favs)); }
  function savePlaylists() { store.set('ch_playlists_v1', S.playlists); }
  function toggleFav(id) {
    if (S.favs.has(id)) { S.favs.delete(id); toast('좋아요에서 뺐어요'); } else { S.favs.add(id); toast('좋아요에 담았어요'); }
    saveFavs(); refreshFavUI(id);
  }
  function refreshFavUI(id) {
    const on = isFav(id);
    $$('.fav-btn[data-action="fav"][data-id="' + id + '"]').forEach((b) => { b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); });
    if (S.trackId === id) { $('#nowFav').classList.toggle('is-on', on); $('#nowFav').setAttribute('aria-pressed', String(on)); }
    if (S.tab === 'library') renderLibrary();
    updateFavCount();
  }
  function updateFavCount() {
    $('#favCount').textContent = String(S.favs.size); $('#plCount').textContent = String(S.playlists.length);
    const fm = $('#favMeta'); if (fm) fm.textContent = S.favs.size + '곡 · ' + fmtMin(sumDur(favIds().map((id) => trackById.get(id))));
    const fp = $('#favPlay'), fs = $('#favShuffle');
    if (fp) { fp.disabled = S.favs.size === 0; fs.disabled = S.favs.size === 0; }
  }
  function addTrackToPlaylist(pid, trackId) {
    const pl = playlistById(pid); if (!pl) return false;
    if (pl.ids.includes(trackId)) return false;
    pl.ids.push(trackId); savePlaylists(); toast('‘' + pl.name + '’에 담았어요 (' + pl.ids.length + '곡)'); return true;
  }
  function removeTrackFromPlaylist(pid, trackId) {
    const pl = playlistById(pid); if (!pl) return; pl.ids = pl.ids.filter((id) => id !== trackId);
    savePlaylists(); renderLibrary(); toast('곡을 뺐어요');
  }
  function moveInPlaylist(pid, trackId, dir) {
    const pl = playlistById(pid); if (!pl) return; const i = pl.ids.indexOf(trackId); const j = i + dir;
    if (i < 0 || j < 0 || j >= pl.ids.length) return;
    const tmp = pl.ids[i]; pl.ids[i] = pl.ids[j]; pl.ids[j] = tmp; savePlaylists(); renderLibrary();
  }
  function createPlaylist(name, addTrackId) {
    name = String(name || '').trim().slice(0, 30); if (!name) { toast('이름을 입력해 주세요'); return null; }
    const pl = { id: uid('pl'), name: name, ids: addTrackId ? [addTrackId] : [] };
    S.playlists.push(pl); savePlaylists(); updateFavCount(); return pl;
  }
  function deletePlaylist(pid) {
    S.playlists = S.playlists.filter((p) => p.id !== pid); savePlaylists();
    if (S.playlistOpen === pid) go('#library');
    renderLibrary(); updateFavCount(); toast('모음집을 삭제했어요');
  }

  // ───────────── 보관함 렌더 ─────────────
  function renderLibrary() {
    updateFavCount(); paintOfflineUI();
    $$('#libSeg .seg-btn').forEach((b) => b.classList.toggle('is-on', b.dataset.lib === S.libSeg));
    const detail = !!S.playlistOpen;
    $('#libFav').hidden = S.libSeg !== 'fav' || detail;
    $('#libPl').hidden = S.libSeg !== 'pl' || detail;
    $('#playlistDetail').hidden = !detail;
    if (detail) { renderPlaylistDetail(S.playlistOpen); return; }
    if (S.libSeg === 'fav') {
      const ids = favIds();
      $('#favList').innerHTML = ids.map((id) => trackRowHTML(trackById.get(id), 'fav')).join('');
      $('#favEmpty').hidden = ids.length > 0;
      $('#favPlay').disabled = !ids.length; $('#favShuffle').disabled = !ids.length;
    } else renderPlaylistCards();
  }
  function renderPlaylistCards() {
    $('#playlistCards').innerHTML = S.playlists.map((p) => {
      const list = p.ids.map((id) => trackById.get(id)).filter(Boolean);
      const offN = list.filter(isOffline).length;
      return '<div class="pl-card">' +
        '<button class="pl-card-main" data-action="plOpen" data-id="' + p.id + '"><span class="pl-card-name">' + esc(p.name) + '</span>' +
        '<span class="pl-card-meta">' + list.length + '곡 · ' + fmtMin(sumDur(list)) + ' · 오프라인 ' + offN + '/' + list.length + '</span></button>' +
        '<button class="pl-play" data-action="plPlay" data-id="' + p.id + '" aria-label="' + esc(p.name) + ' 재생" ' + (list.length ? '' : 'disabled') + '><svg class="ico"><use href="#i-play"/></svg></button>' +
        '<button class="icon-btn" data-action="plDelete" data-id="' + p.id + '" aria-label="모음집 삭제"><svg class="ico"><use href="#i-trash"/></svg></button></div>';
    }).join('');
    $('#plEmpty').hidden = S.playlists.length > 0;
  }
  function renderPlaylistDetail(pid) {
    const p = playlistById(pid); if (!p) { go('#library'); return; }
    const list = p.ids.map((id) => trackById.get(id)).filter(Boolean);
    const offN = list.filter(isOffline).length;
    $('#playlistDetail').innerHTML =
      '<div class="pl-head"><button class="composer-back" data-action="plBack"><svg class="ico"><use href="#i-back"/></svg>보관함</button>' +
      '<button class="icon-btn" data-action="plRename" data-id="' + p.id + '" aria-label="이름 바꾸기"><svg class="ico"><use href="#i-list"/></svg></button></div>' +
      '<h1 class="pl-title">' + esc(p.name) + '</h1>' +
      '<p class="pl-sub">' + list.length + '곡 · ' + fmtMin(sumDur(list)) + ' · 오프라인 저장 ' + offN + '/' + list.length + '</p>' +
      '<div class="pl-actions">' +
        '<button class="btn-primary" data-action="plPlay" data-id="' + p.id + '" style="flex:1"' + (list.length ? '' : ' disabled') + '><svg class="ico"><use href="#i-play"/></svg>전체 재생</button>' +
        '<button class="btn-ghost" data-action="plShuffle" data-id="' + p.id + '"><svg class="ico"><use href="#i-shuffle"/></svg>셔플</button>' +
        '<button class="btn-ghost" data-action="plAddTracks" data-id="' + p.id + '" aria-label="곡 추가"><svg class="ico"><use href="#i-plus"/></svg></button>' +
        '<button class="btn-ghost" data-action="plOffline" data-id="' + p.id + '" aria-label="오프라인 저장"><svg class="ico"><use href="#i-check"/></svg></button>' +
        '<button class="btn-ghost" data-action="plDeleteArmed" data-id="' + p.id + '" aria-label="모음집 삭제"><svg class="ico"><use href="#i-trash"/></svg></button>' +
      '</div>' +
      (list.length
        ? '<p class="pl-hint">▲▼ 버튼으로 순서를 바꿀 수 있어요. 이 모음집의 곡만 연속 재생돼요.</p><div class="track-list">' + list.map((t) => trackRowHTML(t, 'playlist', { reorder: true })).join('') + '</div>'
        : '<p class="pl-empty-note">아직 곡이 없어요. ‘+’로 명곡을 담아 보세요.</p>');
  }

  function renderCredits() {
    const body = $('#creditsBody'); if (body.dataset.done) return;
    body.innerHTML = '<p class="credit-item" style="border-top:0">모든 음원은 Wikimedia Commons에 공개된 퍼블릭 도메인 · 크리에이티브 커먼즈(CC) 녹음 ' + D.tracks.length + '곡이며, 각 곡의 파일 페이지에서 원본과 라이선스를 확인할 수 있어요.</p>' +
      D.tracks.map((t) => '<div class="credit-item"><b>' + esc(t.ko) + '</b> — ' + esc(composerOf(t).ko) + '<br>연주: ' + esc(t.performer) + ' · 라이선스: ' + esc(t.lic) + ' · <a href="' + t.page + '" target="_blank" rel="noopener">Wikimedia Commons ↗</a></div>').join('');
    body.dataset.done = '1';
  }

  // ───────────── 시트 ─────────────
  function openNameSheet(mode, opts) {
    opts = opts || {};
    S.nameSheet = { mode: mode, playlistId: opts.playlistId || null, addTrackId: opts.addTrackId || null };
    $('#plSheetTitle').textContent = mode === 'rename' ? '모음집 이름 바꾸기' : '새 모음집';
    const pl = opts.playlistId ? playlistById(opts.playlistId) : null;
    $('#plNameInput').value = mode === 'rename' && pl ? pl.name : '';
    $('#plNameSave').textContent = mode === 'rename' ? '저장' : '만들기';
    openSheet($('#plNameSheet')); setTimeout(() => { try { $('#plNameInput').focus(); } catch (e) {} }, 120);
  }
  function saveNameSheet() {
    const name = $('#plNameInput').value.trim(); if (!name) { toast('이름을 입력해 주세요'); return; }
    if (S.nameSheet.mode === 'rename') {
      const pl = playlistById(S.nameSheet.playlistId);
      if (pl) { pl.name = name.slice(0, 30); savePlaylists(); renderLibrary(); toast('이름을 바꿨어요'); }
      closeSheets(); return;
    }
    const pl = createPlaylist(name, S.nameSheet.addTrackId || null);
    closeSheets();
    if (pl) { toast('‘' + pl.name + '’ 모음집을 만들었어요'); S.libSeg = 'pl'; go('#library/pl/' + pl.id); }
  }
  function openAddTrackSheet(trackId) {
    const t = trackById.get(trackId); if (!t) return;
    S.addSheet = { trackId: trackId, playlistId: null };
    $('#addSheetTitle').textContent = '모음집에 담기';
    $('#addSheetSub').textContent = '‘' + t.ko + '’을(를) 담을 모음집을 골라 주세요. 여러 개 선택할 수 있어요.';
    renderAddTrackSheet();
    openSheet($('#addTrackSheet'));
  }
  function renderAddTrackSheet() {
    const tid = S.addSheet.trackId;
    let html = '<div class="quick-pl"><input class="text-input" id="quickPlInput" type="text" maxlength="30" placeholder="새 모음집 이름 (예: CPA 집중)" autocomplete="off">' +
      '<button class="btn-primary" id="quickPlBtn">만들기</button></div>';
    html += S.playlists.map((p) => {
      const inIt = p.ids.includes(tid);
      return '<button class="add-row' + (inIt ? ' is-in' : '') + '" data-addpl="' + p.id + '">' +
        '<span class="add-check"><svg class="ico"><use href="#i-check"/></svg></span>' +
        '<span class="track-info"><span class="track-title">' + esc(p.name) + '</span><span class="track-sub">' + p.ids.length + '곡</span></span></button>';
    }).join('');
    if (!S.playlists.length) html += '<p class="pl-empty-note">아직 모음집이 없어요. 위에서 이름을 지어 바로 담아 보세요.</p>';
    $('#addTrackList').innerHTML = html;
  }
  function openAddTrackSheetForPlaylist(pid) {
    const pl = playlistById(pid); if (!pl) return;
    S.addSheet = { trackId: null, playlistId: pid };
    $('#addSheetTitle').textContent = '곡 추가';
    $('#addSheetSub').textContent = '‘' + pl.name + '’에 담을 명곡을 골라 주세요 (인기순)';
    $('#addTrackList').innerHTML = D.tracks.map((t) => {
      const c = composerOf(t); const inIt = pl.ids.includes(t.id);
      return '<button class="add-row' + (inIt ? ' is-in' : '') + '" data-pick="' + t.id + '" data-era="' + c.era + '" data-id="' + t.id + '">' +
        '<span class="add-check"><svg class="ico"><use href="#i-check"/></svg></span>' +
        '<span class="track-art">' + artHTML(c) + '</span>' +
        '<span class="track-info"><span class="track-title">' + esc(t.ko) + '</span><span class="track-sub"><span class="sub-composer">' + esc(c.ko) + '</span><span class="track-dot"></span>' + fmt(t.dur) + '</span></span></button>';
    }).join('');
    openSheet($('#addTrackSheet'));
  }

  // ───────────── 렌더 전체 ─────────────
  function updateMiniVisibility() { $('#miniPlayer').hidden = !S.trackId || S.tab === 'now'; }
  function updateActiveRows() {
    $$('.track-row').forEach((r) => { r.classList.toggle('is-playing', r.dataset.id === S.trackId); const t = trackById.get(r.dataset.id); if (t) r.classList.toggle('is-off', isOffline(t)); });
  }
  function renderAll() {
    $$('.view').forEach((v) => v.classList.toggle('is-on', v.id === 'view-' + S.tab));
    $$('.nav-btn').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === S.tab));
    updateMiniVisibility();
    if (S.tab === 'home') renderHome();
    else if (S.tab === 'composers') renderComposers();
    else if (S.tab === 'now') renderNowView();
    else if (S.tab === 'library') { renderLibrary(); renderCredits(); }
    updateActiveRows(); syncPlayState();
  }

  // ───────────── 이벤트 위임 ─────────────
  document.addEventListener('click', (ev) => {
    const t = ev.target; const el = (sel) => t.closest(sel);
    const deckPlay = el('[data-deck]'); if (deckPlay) { ev.stopPropagation(); playDeck(deckPlay.dataset.deck, true); return; }
    const deckView = el('[data-deckview]');
    if (deckView) { const d = D.decks.find((x) => x.id === deckView.dataset.deckview); if (d) { S.filter = d.mood; S.search = ''; S.limit = PAGE; renderHome(); const head = $('#allTracksHead'); if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' }); } return; }
    const chip = el('[data-chip]'); if (chip) { S.filter = chip.dataset.chip; S.limit = PAGE; renderChips(); renderTrackList(); updateActiveRows(); return; }
    const sp = el('[data-sort]'); if (sp) { S.sort = sp.dataset.sort; store.set('ch_sort_v1', S.sort); S.limit = PAGE; renderSort(); renderTrackList(); updateActiveRows(); return; }
    const ply = el('[data-play]'); if (ply) { playFromList(ply.dataset.play, ply.dataset.ctx || 'home'); return; }
    const fav = el('[data-action="fav"]'); if (fav) { toggleFav(fav.dataset.id); return; }
    const addto = el('[data-action="addto"]'); if (addto) { openAddTrackSheet(addto.dataset.id); return; }
    const cc = el('[data-composer]'); if (cc && cc.classList.contains('composer-card')) { go('#composer/' + cc.dataset.composer); return; }
    const seg = el('#libSeg .seg-btn'); if (seg) { S.libSeg = seg.dataset.lib; S.playlistOpen = null; if (location.hash !== '#library') go('#library'); else renderLibrary(); return; }
    const act = el('[data-action]');
    if (act) {
      const a = act.dataset.action, id = act.dataset.id;
      if (a === 'composerBack') { go('#composers'); return; }
      if (a === 'composerPlay') { playComposer(act.dataset.composer, false); return; }
      if (a === 'composerShuffle') { playComposer(act.dataset.composer, true); return; }
      if (a === 'composerOffline') { saveTracksOffline(tracksOfComposer(act.dataset.composer), compById.get(act.dataset.composer).ko + ' 곡'); return; }
      if (a === 'plOpen') { go('#library/pl/' + id); return; }
      if (a === 'plPlay') { const pl = playlistById(id); if (pl) playIds(pl.ids.slice(), false, '‘' + pl.name + '’ 전체 재생'); return; }
      if (a === 'plShuffle') { const pl = playlistById(id); if (pl) playIds(pl.ids.slice(), true, '‘' + pl.name + '’ 셔플 재생'); return; }
      if (a === 'plOffline') { const pl = playlistById(id); if (pl) saveTracksOffline(pl.ids.map((x) => trackById.get(x)).filter(Boolean), '‘' + pl.name + '’'); return; }
      if (a === 'plAddTracks') { openAddTrackSheetForPlaylist(id); return; }
      if (a === 'plBack') { go('#library'); return; }
      if (a === 'plRename') { openNameSheet('rename', { playlistId: id }); return; }
      if (a === 'plRemove') { removeTrackFromPlaylist(S.playlistOpen, id); return; }
      if (a === 'plUp') { moveInPlaylist(S.playlistOpen, id, -1); return; }
      if (a === 'plDown') { moveInPlaylist(S.playlistOpen, id, 1); return; }
      if (a === 'plDelete') { deletePlaylist(id); return; }
      if (a === 'plDeleteArmed') {
        if (act.dataset.armed === '1') { deletePlaylist(id); return; }
        act.dataset.armed = '1'; act.style.color = 'var(--danger)'; act.style.borderColor = 'var(--danger)';
        toast('한 번 더 누르면 모음집을 삭제해요');
        setTimeout(() => { try { act.dataset.armed = ''; act.style.color = ''; act.style.borderColor = ''; } catch (e) {} }, 3500); return;
      }
    }
    const so = el('.sleep-opt'); if (so) { setSleep(so.dataset.sleep); return; }
    const sOff = el('#sleepSheet [data-sleep="off"]'); if (sOff) { setSleep('off'); return; }
    const ap = el('[data-addpl]');
    if (ap) {
      const pid = ap.dataset.addpl; const pl = playlistById(pid); if (!pl) return;
      const tid = S.addSheet.trackId; if (!tid) return;
      if (pl.ids.includes(tid)) { pl.ids = pl.ids.filter((x) => x !== tid); savePlaylists(); ap.classList.remove('is-in'); toast('‘' + pl.name + '’에서 뺐어요'); }
      else { pl.ids.push(tid); savePlaylists(); ap.classList.add('is-in'); toast('‘' + pl.name + '’에 담았어요 (' + pl.ids.length + '곡)'); }
      return;
    }
    const pk = el('[data-pick]');
    if (pk) {
      const pid = S.addSheet.playlistId; const pl = playlistById(pid); const tid = pk.dataset.pick; if (!pl) return;
      if (pl.ids.includes(tid)) pl.ids = pl.ids.filter((x) => x !== tid); else pl.ids.push(tid);
      savePlaylists();
      $$('#addTrackList [data-pick]').forEach((r) => r.classList.toggle('is-in', pl.ids.includes(r.dataset.pick)));
      if (S.playlistOpen === pid) { const scrollY = window.scrollY; renderPlaylistDetail(pid); }
      return;
    }
    const qp = el('#quickPlBtn');
    if (qp) {
      const inp = $('#quickPlInput'); const name = (inp && inp.value || '').trim(); if (!name) { toast('모음집 이름을 입력해 주세요'); return; }
      const pl = createPlaylist(name, S.addSheet.trackId || null);
      if (pl) { toast('‘' + pl.name + '’ 모음집에 담았어요'); renderAddTrackSheet(); }
      return;
    }
  });

  async function saveTracksOffline(list, label) {
    if (!cacheAvailable()) { toast('이 브라우저에서는 오프라인 저장을 지원하지 않아요'); return; }
    const pend = list.filter((t) => t && !isOffline(t));
    if (!pend.length) { toast('이미 모두 오프라인 저장됐어요'); return; }
    if (!navigator.onLine) { toast('인터넷에 연결되면 저장할 수 있어요'); return; }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {}
    toast((label || '') + ' 오프라인 저장 시작 · ' + pend.length + '곡');
    let done = 0;
    for (let i = 0; i < pend.length; i += 2) {
      await Promise.all(pend.slice(i, i + 2).map(async (t) => { try { await cacheTrack(t); done += 1; } catch (e) {} }));
      updateOfflineUI();
    }
    refreshOffMarks(); paintOfflineUI();
    toast((label || '') + ' 오프라인 저장 ' + done + '곡 완료');
  }

  function playPlaylist(pid, useShuffle) { const pl = playlistById(pid); if (!pl) return; playIds(pl.ids.slice(), useShuffle, null); }

  // 폼 · 버튼
  $('#heroPlay').addEventListener('click', () => playDeck($('#heroPlay').dataset.mood || greeting().mood, true));
  $('#heroShuffle').addEventListener('click', () => { const ids = D.tracks.map((t) => t.id); playIds(ids, true, '전체 ' + ids.length + '곡 셔플 재생'); });
  $('#nowEmptyPlay').addEventListener('click', () => playDeck(greeting().mood, true));
  $('#brandBtn').addEventListener('click', () => go('#home'));
  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => {
    const tab = b.dataset.tab;
    if (tab === 'home') go('#home');
    else if (tab === 'composers') go(S.composerOpen ? '#composer/' + S.composerOpen : '#composers');
    else if (tab === 'now') go('#now');
    else if (tab === 'library') go(S.playlistOpen ? '#library/pl/' + S.playlistOpen : '#library');
  }));
  $('#searchInput').addEventListener('input', (e) => { S.search = e.target.value; S.limit = PAGE; $('#searchClear').hidden = !S.search; renderTrackList(); updateActiveRows(); });
  $('#searchClear').addEventListener('click', () => { S.search = ''; $('#searchInput').value = ''; $('#searchClear').hidden = true; S.limit = PAGE; renderTrackList(); updateActiveRows(); });
  $('#loadMore').addEventListener('click', () => { S.limit += PAGE; renderTrackList(); updateActiveRows(); });

  $('#btnPlay').addEventListener('click', togglePlay);
  $('#miniPlay').addEventListener('click', togglePlay);
  $('#btnNext').addEventListener('click', () => nextTrack(false));
  $('#miniNext').addEventListener('click', () => nextTrack(false));
  $('#btnPrev').addEventListener('click', prevTrack);
  $('#btnShuffle').addEventListener('click', toggleShuffle);
  $('#btnRepeat').addEventListener('click', toggleRepeat);
  $('#btnSpeed').addEventListener('click', cycleSpeed);
  $('#btnSleep').addEventListener('click', () => openSheet($('#sleepSheet')));
  $('#btnAddPl').addEventListener('click', () => { if (S.trackId) openAddTrackSheet(S.trackId); });
  $('#btnOffline').addEventListener('click', () => { const t = currentTrack(); if (!t) return; if (isOffline(t)) toast('이미 오프라인 저장됐어요'); else saveTracksOffline([t], '이 곡'); });
  $('#nowFav').addEventListener('click', () => { if (S.trackId) toggleFav(S.trackId); });
  $('#miniOpen').addEventListener('click', () => go('#now'));
  $('#nowComposer').addEventListener('click', () => { const t = currentTrack(); if (t) go('#composer/' + t.c); });
  $('#newPlaylistBtn').addEventListener('click', () => openNameSheet('create'));
  $('#plNameCancel').addEventListener('click', closeSheets);
  $('#plNameSave').addEventListener('click', saveNameSheet);
  $('#plNameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveNameSheet(); } });
  $('#addSheetClose').addEventListener('click', closeSheets);
  $('#sheetBackdrop').addEventListener('click', closeSheets);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheets(); if (e.key === 'Enter' && e.target && e.target.id === 'quickPlInput') { const b = $('#quickPlBtn'); if (b) b.click(); } });

  // 보관함: 좋아요 모음집 재생 · 오프라인 컨트롤
  $('#favPlay').addEventListener('click', () => playIds(favIds(), false, '좋아요한 곡 전체 재생'));
  $('#favShuffle').addEventListener('click', () => playIds(favIds(), true, '좋아요한 곡 셔플 재생'));
  $('#autoOffToggle').addEventListener('click', () => {
    S.autoOffline = !S.autoOffline; store.set('ch_autooffline_v1', S.autoOffline);
    toast(S.autoOffline ? '자동 오프라인 저장 켜짐' : '자동 오프라인 저장 꺼짐');
    if (S.autoOffline) startAutoDownload(false); else { offline.paused = true; offline.yielded = false; abortBackground(); }
    paintOfflineUI();
  });
  $('#offlinePause').addEventListener('click', () => {
    if (!offline.running) return;
    offline.paused = !offline.paused; if (!offline.paused) { offline.lastError = ''; offline.yielded = false; pumpOffline(); } else abortBackground();
    paintOfflineUI();
  });
  $('#offlineAll').addEventListener('click', () => { startAutoDownload(true); toast('전체 오프라인 저장을 시작해요'); });
  $('#offlineClear').addEventListener('click', () => { clearOfflineCache(); });

  // ───────────── 상태 저장 / 복원 ─────────────
  function saveLast(force) {
    if (!S.trackId) return; if (!force && audio.paused) return;
    store.set('ch_last_v1', { trackId: S.trackId, position: audio.currentTime || 0, queue: S.queue, baseQueue: S.baseQueue, qi: S.qi, shuffle: S.shuffle, repeat: S.repeat, speed: S.speed });
  }
  window.addEventListener('pagehide', () => saveLast(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveLast(true); });
  window.addEventListener('online', () => { if (offline.running && offline.paused) { offline.paused = false; offline.lastError = ''; pumpOffline(); } if (S.autoOffline && !offline.running) startAutoDownload(false); });

  function restoreLast() {
    const last = store.get('ch_last_v1', null); if (!last || !trackById.has(last.trackId)) return;
    S.shuffle = !!last.shuffle; S.repeat = ['off', 'all', 'one'].includes(last.repeat) ? last.repeat : 'off'; S.speed = SPEEDS.includes(last.speed) ? last.speed : 1;
    const q = Array.isArray(last.queue) ? last.queue.filter((id) => trackById.has(id)) : [];
    const bq = Array.isArray(last.baseQueue) ? last.baseQueue.filter((id) => trackById.has(id)) : [];
    S.queue = q.length ? q : [last.trackId]; S.baseQueue = bq.length ? bq : S.queue.slice();
    S.qi = Math.max(0, Math.min(S.queue.indexOf(last.trackId), S.queue.length - 1));
    loadTrack(last.trackId, { autoplay: false, seekTo: Number(last.position) || 0 });
  }

  function buildWaveform() {
    const n = 25; let html = '';
    for (let i = 0; i < n; i++) { const h = 6 + Math.round(Math.abs(Math.sin(i * 1.7)) * 14); html += '<i style="height:' + h + 'px;animation-delay:' + ((i % 7) * 0.12).toFixed(2) + 's;animation-duration:' + (0.9 + (i % 5) * 0.16).toFixed(2) + 's"></i>'; }
    $('#waveform').innerHTML = html;
  }

  async function init() {
    buildWaveform();
    $('#themeColorMeta').setAttribute('content', S.theme === 'sepia' ? '#f4efe4' : '#070b09');
    restoreLast();
    if (S.trackId) document.body.classList.add('has-track');
    syncPlayState();
    const params = new URLSearchParams(location.search);
    let initialHash = location.hash;
    if (!initialHash) { const tp = params.get('tab'); if (tp === 'composers' || tp === 'library' || tp === 'now') { initialHash = '#' + tp; history.replaceState(null, '', location.pathname + location.search + initialHash); } }
    route(initialHash || '#home');
    const deckParam = params.get('deck'); if (deckParam && moodKo[deckParam]) { S.filter = deckParam; renderHome(); renderTrackList(); updateActiveRows(); }
    // 오프라인 상태 로드 → 자동 오프라인 저장(기본 켜짐)
    await loadOfflineState();
    paintOfflineUI(); refreshOffMarks();
    if (S.autoOffline) setTimeout(() => startAutoDownload(false), 1200);
    // 서비스워커
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').then((reg) => { if (reg && reg.update) reg.update(); }).catch(() => {}); });
    }
  }

  window.__ch = { S: S, audio: audio, wa: wa, D: D, route: route, playDeck: playDeck, setSleep: setSleep, toggleFav: toggleFav, applyTheme: applyTheme, saveLast: saveLast, loadTrack: loadTrack, offline: offline, cacheTrack: cacheTrack, startAutoDownload: startAutoDownload, clearOfflineCache: clearOfflineCache, paintOfflineUI: paintOfflineUI, visibleTracks: visibleTracks, net: net, pumpOffline: pumpOffline, recoverPlayback: recoverPlayback, bufferedAhead: bufferedAhead, bufferedToEnd: bufferedToEnd, playbackNeedsNet: playbackNeedsNet, debug: () => ({ playIntent: playIntent, recoveries: recoveries, inflight: offline.inflight, yielded: offline.yielded, yieldUntil: net.yieldUntil, readyState: audio.readyState, bufferedAhead: bufferedAhead(), bufferedToEnd: bufferedToEnd(), needsNet: playbackNeedsNet(), streak429: offline.streak429 || 0, cooldownUntil: offline.cooldownUntil || 0 }) };

  init();
})();
