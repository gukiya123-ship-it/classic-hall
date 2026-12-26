/*!
 * Classic Hall v1.0.0 — 클래식 명곡 PWA
 * 순수 바닐라 JS (프레임워크 없음)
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

  // ───────────── 저장소 ─────────────
  const store = {
    get(key, def) {
      try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (e) { return def; }
    },
    set(key, val) {
      try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
    },
  };
  const readRaw = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const writeRaw = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  // ───────────── 상태 ─────────────
  function uid(prefix) { return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function sanitizePlaylists(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => ({ id: p.id, name: p.name, ids: Array.isArray(p.ids) ? p.ids.filter((id) => trackById.has(id)) : [] }));
  }
  const S = {
    tab: 'home',
    composerOpen: null,
    playlistOpen: null,
    libSeg: 'fav',
    filter: 'all',
    search: '',
    queue: [],
    baseQueue: [],
    qi: -1,
    trackId: null,
    shuffle: false,
    repeat: 'off',
    speed: 1,
    favs: new Set((store.get('ch_fav_v1', []) || []).filter((id) => trackById.has(id))),
    playlists: sanitizePlaylists(store.get('ch_playlists_v1', [])),
    sleep: { mode: null, endsAt: 0 },
    theme: document.documentElement.getAttribute('data-theme') === 'sepia' ? 'sepia' : 'night',
    toastTimer: null,
    seekDragging: false,
    addSheet: { mode: null, playlistId: null, trackId: null },
    nameSheet: { mode: 'create', playlistId: null, addTrackId: null },
  };

  // ───────────── 오디오 ─────────────
  const audio = $('#audio');
  audio.preload = 'auto';
  audio.setAttribute('playsinline', '');
  const wa = { ctx: null, gain: null, src: null, tried: false, failed: false };
  let errorStreak = 0;
  let pendingSeek = 0;
  let lastSave = 0;

  // ───────────── 유틸 ─────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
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

  function artHTML(comp, cls) {
    if (comp.imgSm) return '<img src="' + comp.imgSm + '" alt="' + esc(comp.ko) + '" loading="lazy" decoding="async">';
    return '<span class="mono">' + esc(comp.initial) + '</span>';
  }
  function artBigHTML(comp) {
    if (comp.img) return '<img src="' + comp.img + '" alt="' + esc(comp.ko) + '" decoding="async">';
    return '<span class="mono">' + esc(comp.initial) + '</span>';
  }

  // ───────────── 토스트 · 시트 ─────────────
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }
  function openSheet(el) {
    $$('.sheet').forEach((s) => { s.hidden = true; });
    $('#sheetBackdrop').hidden = false;
    el.hidden = false;
  }
  function closeSheets() {
    $$('.sheet').forEach((s) => { s.hidden = true; });
    $('#sheetBackdrop').hidden = true;
  }

  // ───────────── 테마 ─────────────
  function applyTheme(next) {
    S.theme = next === 'sepia' ? 'sepia' : 'night';
    document.documentElement.setAttribute('data-theme', S.theme);
    $('#themeColorMeta').setAttribute('content', S.theme === 'sepia' ? '#f4efe4' : '#070b09');
    writeRaw('ch_theme_v1', S.theme);
  }
  $('#themeBtn').addEventListener('click', () => {
    applyTheme(S.theme === 'sepia' ? 'night' : 'sepia');
    toast(S.theme === 'sepia' ? '세피아 테마로 바꿨어요' : '다크 테마로 바꿨어요');
  });

  // ───────────── 라우팅 ─────────────
  function go(hash) {
    if (location.hash === hash) route(hash);
    else location.hash = hash;
  }
  function route(hash) {
    const h = String(hash || '').replace(/^#/, '');
    let tab = 'home', composerOpen = null, playlistOpen = null;
    if (h.indexOf('composer/') === 0) { tab = 'composers'; composerOpen = decodeURIComponent(h.slice(9)); if (!compById.has(composerOpen)) composerOpen = null; }
    else if (h === 'composers') tab = 'composers';
    else if (h === 'now') tab = 'now';
    else if (h.indexOf('library/pl/') === 0) { tab = 'library'; playlistOpen = h.slice(11); S.libSeg = 'pl'; if (!playlistById(playlistOpen)) playlistOpen = null; }
    else if (h === 'library') tab = 'library';
    S.tab = tab; S.composerOpen = composerOpen; S.playlistOpen = playlistOpen;
    renderAll();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', () => route(location.hash));

  // ───────────── 홈 ─────────────
  function greeting() {
    const h = new Date().getHours();
    if (h >= 5 && h < 11) return { en: 'GOOD MORNING', ko: '좋은 아침이에요', mood: 'morning', label: '아침 추천 재생', title: '상쾌한 아침, 클래식과 함께' };
    if (h >= 11 && h < 17) return { en: 'GOOD AFTERNOON', ko: '편안한 오후예요', mood: 'focus', label: '집중 추천 재생', title: '오늘은 어떤 클래식이 좋을까요?' };
    if (h >= 17 && h < 22) return { en: 'GOOD EVENING', ko: '고요한 저녁이에요', mood: 'rest', label: '휴식 추천 재생', title: '하루의 끝, 클래식으로 쉬어 가요' };
    return { en: 'GOOD NIGHT', ko: '잠이 오는 밤이에요', mood: 'sleep', label: '수면 추천 재생', title: '오늘 밤은 이 멜로디와 함께' };
  }
  function deckTracks(mood) { return tracksOfMood(mood); }

  function renderDecks() {
    const row = $('#deckRow');
    row.innerHTML = D.decks.map((d) => {
      const list = deckTracks(d.mood);
      const eraOfFirst = eraById[compById.get(d.composers[0]).era];
      const faces = d.composers.map((cid) => {
        const c = compById.get(cid);
        return '<span class="deck-face">' + artHTML(c) + '</span>';
      }).join('');
      return '<article class="deck-card" data-era="' + compById.get(d.composers[0]).era + '" data-deckview="' + d.id + '" style="--deck-color:var(--era-c);--deck-glow:var(--era-glow)">' +
        '<span class="deck-tag">' + esc(d.tag) + '</span>' +
        '<h3 class="deck-name">' + esc(d.name) + '</h3>' +
        '<p class="deck-desc">' + esc(d.desc) + '</p>' +
        '<div class="deck-foot">' +
          '<div class="deck-faces" aria-hidden="true">' + faces + '</div>' +
          '<span class="deck-count">' + list.length + '곡</span>' +
          '<button class="deck-play" data-deck="' + d.mood + '"><svg class="ico"><use href="#i-play"/></svg>재생</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function renderChips() {
    const total = D.tracks.length;
    const items = [{ id: 'all', ko: '전체', n: total }];
    D.moods.forEach((m) => items.push({ id: m.id, ko: m.ko, n: tracksOfMood(m.id).length }));
    D.kinds.forEach((k) => items.push({ id: k.id, ko: k.ko, n: D.tracks.filter((t) => t.kind === k.id).length }));
    $('#filterChips').innerHTML = items.map((it) =>
      '<button class="chip' + (S.filter === it.id ? ' is-on' : '') + '" role="tab" aria-selected="' + (S.filter === it.id) + '" data-chip="' + it.id + '">' + esc(it.ko) + '<span class="chip-count">' + it.n + '</span></button>'
    ).join('');
  }

  function visibleTracks() {
    let arr = D.tracks.slice();
    if (S.filter !== 'all') {
      if (moodKo[S.filter]) arr = arr.filter((t) => t.moods.includes(S.filter));
      else arr = arr.filter((t) => t.kind === S.filter);
    }
    const q = S.search.trim().toLowerCase();
    if (q) {
      arr = arr.filter((t) => {
        const c = composerOf(t);
        return (t.ko + ' ' + t.orig + ' ' + t.work + ' ' + c.ko + ' ' + c.orig + ' ' + t.performer + ' ' + eraById[c.era].ko).toLowerCase().indexOf(q) >= 0;
      });
    }
    return arr;
  }

  function trackRowHTML(t, ctx, opts) {
    opts = opts || {};
    const c = composerOf(t);
    const era = eraById[c.era];
    const fav = isFav(t.id);
    const cur = S.trackId === t.id;
    const sub = opts.sub || (esc(era.ko) + ' · ' + esc(kindKo[t.kind]) + (t.moods[0] ? ' · ' + esc(moodKo[t.moods[0]]) : ''));
    const removeBtn = opts.removeAction
      ? '<button class="fav-btn" data-action="' + opts.removeAction + '" data-id="' + t.id + '" aria-label="빼기"><svg class="ico"><use href="#i-x"/></svg></button>'
      : '';
    return '<div class="track-row' + (cur ? ' is-playing' : '') + '" data-era="' + c.era + '" data-id="' + t.id + '">' +
      '<button class="track-main" data-play="' + t.id + '" data-ctx="' + ctx + '" aria-label="' + esc(t.ko + ' 재생') + '">' +
        '<span class="track-art">' + artHTML(c) + '<span class="track-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span></span>' +
        '<span class="track-info">' +
          '<span class="track-title">' + esc(t.ko) + '</span>' +
          '<span class="track-sub"><span class="sub-composer">' + esc(c.ko) + '</span><span class="track-dot"></span><span class="sub-mood">' + sub + '</span></span>' +
        '</span>' +
      '</button>' +
      '<span class="track-side">' +
        '<span class="track-dur">' + fmt(t.dur) + '</span>' +
        (opts.removeAction ? '' : '<button class="fav-btn' + (fav ? ' is-on' : '') + '" data-action="fav" data-id="' + t.id + '" aria-label="좋아요" aria-pressed="' + fav + '"><svg class="ico ico-heart"><use href="#i-heart"/></svg><svg class="ico ico-heart-on"><use href="#i-heart-fill"/></svg></button>') +
        removeBtn +
      '</span>' +
    '</div>';
  }

  function renderTrackList() {
    const arr = visibleTracks();
    $('#trackCountMeta').textContent = arr.length + '곡 · ' + fmtMin(sumDur(arr));
    $('#trackList').innerHTML = arr.map((t) => trackRowHTML(t, 'home')).join('');
    $('#trackEmpty').hidden = arr.length > 0;
  }

  function renderHome() {
    const g = greeting();
    $('#heroEyebrow').textContent = g.en;
    $('#heroTitle').textContent = g.title;
    $('#heroPlayLabel').textContent = g.label;
    $('#heroPlay').dataset.mood = g.mood;
    renderDecks();
    renderChips();
    $('#searchInput').value = S.search;
    $('#searchClear').hidden = !S.search;
    renderTrackList();
  }

  // ───────────── 작곡가 ─────────────
  function renderComposerIndex() {
    const wrap = $('#eraSections');
    wrap.innerHTML = ERA_ORDER.map((eraId) => {
      const era = eraById[eraId];
      const list = D.composers.filter((c) => c.era === eraId);
      const cards = list.map((c) => {
        const ts = tracksOfComposer(c.id);
        const photo = c.img
          ? '<img src="' + c.imgSm + '" alt="' + esc(c.ko) + ' 초상" loading="lazy" decoding="async">'
          : '<span class="mono">' + esc(c.initial) + '</span>';
        return '<button class="composer-card" data-era="' + c.era + '" data-composer="' + c.id + '" aria-label="' + esc(c.ko + ' 작곡가 보기') + '">' +
          '<span class="composer-photo">' + photo + '<span class="era-badge">' + esc(era.ko) + '</span></span>' +
          '<span class="composer-name">' + esc(c.ko) + '</span>' +
          '<span class="composer-orig">' + esc(c.orig) + '</span>' +
          '<span class="composer-meta">' + esc(c.years) + ' · ' + esc(c.nat) + ' · <b>' + ts.length + '곡</b></span>' +
          '<span class="composer-blurb">' + esc(c.blurb) + '</span>' +
        '</button>';
      }).join('');
      return '<section class="era-section" data-era="' + eraId + '">' +
        '<div class="era-head"><span class="era-badge">' + esc(era.ko) + '</span><span class="era-name">' + esc(era.ko) + '</span><span class="era-en">' + esc(era.en) + ' · ' + esc(era.years) + '</span><span class="era-bar"></span><span class="era-n">' + list.length + '인</span></div>' +
        '<div class="composer-grid">' + cards + '</div>' +
      '</section>';
    }).join('');
  }

  function renderComposerDetail(cid) {
    const c = compById.get(cid);
    const era = eraById[c.era];
    const ts = tracksOfComposer(cid);
    const photo = c.img
      ? '<img src="' + c.img + '" alt="' + esc(c.ko) + ' 초상">'
      : '<span class="mono">' + esc(c.initial) + '</span>';
    const yearsAlive = c.years;
    $('#composerDetail').innerHTML =
      '<button class="composer-back" data-action="composerBack"><svg class="ico"><use href="#i-back"/></svg>작곡가</button>' +
      '<div data-era="' + c.era + '">' +
        '<div class="composer-hero">' +
          '<div class="composer-hero-photo">' + photo + '</div>' +
          '<div class="composer-hero-text">' +
            '<span class="era-badge">' + esc(era.ko) + ' · ' + esc(era.en) + '</span>' +
            '<h1 class="composer-hero-name">' + esc(c.ko) + '</h1>' +
            '<p class="composer-hero-orig">' + esc(c.orig) + '</p>' +
            '<p class="composer-hero-facts"><span>' + esc(yearsAlive) + '</span><span>·</span><span>' + esc(c.nat) + '</span></p>' +
          '</div>' +
        '</div>' +
        '<p class="composer-hero-blurb">' + esc(c.blurb) + '</p>' +
        '<div class="composer-stats">' +
          '<div class="stat-box"><b>' + ts.length + '곡</b><span>수록된 명곡</span></div>' +
          '<div class="stat-box"><b>' + fmtMin(sumDur(ts)) + '</b><span>총 재생 시간</span></div>' +
          '<div class="stat-box"><b>' + esc(era.ko) + '</b><span>' + esc(era.years) + '</span></div>' +
        '</div>' +
        '<div class="composer-actions">' +
          '<button class="btn-primary" data-action="composerPlay" data-composer="' + c.id + '" style="flex:1"><svg class="ico"><use href="#i-play"/></svg>전체 재생</button>' +
          '<button class="btn-ghost" data-action="composerShuffle" data-composer="' + c.id + '"><svg class="ico"><use href="#i-shuffle"/></svg>셔플</button>' +
        '</div>' +
        '<div class="section-head"><h2>' + esc(c.ko.split(' ').pop()) + '의 명곡</h2><span class="section-meta">' + ts.length + ' TRACKS</span></div>' +
        '<div class="track-list">' + ts.map((t) => trackRowHTML(t, 'composer')).join('') + '</div>' +
      '</div>';
  }

  function renderComposers() {
    const idx = $('#composerIndex');
    const det = $('#composerDetail');
    if (S.composerOpen) {
      renderComposerDetail(S.composerOpen);
      idx.hidden = true; det.hidden = false;
    } else {
      renderComposerIndex();
      idx.hidden = false; det.hidden = true;
    }
  }

  // ───────────── 재생 화면 ─────────────
  function renderNowView() {
    const t = currentTrack();
    $('#nowEmpty').hidden = !!t;
    $('#nowPlayer').hidden = !t;
    if (t) updateNowUI(t, false);
  }

  function updateNowUI(t, updateMedia) {
    const c = composerOf(t);
    const era = eraById[c.era];
    $('#nowPlayer').dataset.era = c.era;
    $('#miniPlayer').dataset.era = c.era;
    const eb = $('#nowEra');
    eb.dataset.era = c.era;
    eb.textContent = era.ko;
    $('#nowTitle').textContent = t.ko;
    $('#nowOrig').textContent = t.orig;
    $('#nowWork').textContent = '작품 · ' + t.work;
    $('#nowComposerArt').innerHTML = artHTML(c);
    $('#nowComposerName').textContent = c.ko;
    $('#nowComposerSub').textContent = c.years + ' · ' + c.nat + ' · ' + era.ko + ' · ' + t.performer;
    $('#vinylArt').innerHTML = artBigHTML(c);
    const fav = isFav(t.id);
    $('#nowFav').classList.toggle('is-on', fav);
    $('#nowFav').setAttribute('aria-pressed', String(fav));
    // 미니 플레이어
    $('#miniArt').innerHTML = artHTML(c);
    $('#miniTitle').textContent = t.ko;
    $('#miniComposer').textContent = c.ko + ' · ' + era.ko;
    // 수면 타이머 · 속도 · 반복 등
    $('#speedLabel').textContent = S.speed + '×';
    syncRepeatUI();
    syncShuffleUI();
    syncSleepUI();
    // 대기열 라벨
    const total = S.queue.length;
    $('#nowQueueLabel').textContent = total > 1 ? ('NOW PLAYING · ' + (S.qi + 1) + '/' + total) : 'NOW PLAYING';
    if (updateMedia !== false) updateMediaSession(t);
    updateProgressUI();
  }

  function updateProgressUI() {
    const t = currentTrack();
    const dur = audioDur(t);
    const cur = audio.currentTime || 0;
    const ratio = dur > 0 ? Math.min(1, cur / dur) : 0;
    const seek = $('#seekRange');
    if (!S.seekDragging) {
      seek.value = String(Math.round(ratio * 1000));
      seek.style.setProperty('--p', (ratio * 100).toFixed(2) + '%');
      $('#timeCur').textContent = fmt(cur);
    }
    $('#timeDur').textContent = fmt(dur);
    $('#miniBar').style.width = (ratio * 100).toFixed(2) + '%';
  }
  function audioDur(t) {
    if (isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    return t ? t.dur : 0;
  }

  // ───────────── 재생 제어 ─────────────
  function shuffleFrom(ids, firstId) {
    const rest = ids.filter((id) => id !== firstId);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = rest[i]; rest[i] = rest[j]; rest[j] = tmp;
    }
    return firstId ? [firstId].concat(rest) : rest;
  }

  function setQueue(ids, startIndex, useShuffle) {
    S.baseQueue = ids.slice();
    const startId = ids[startIndex] || ids[0];
    if (useShuffle) { S.queue = shuffleFrom(ids, startId); S.qi = 0; }
    else { S.queue = ids.slice(); S.qi = Math.max(0, ids.indexOf(startId)); }
  }

  function ensureWebAudio() {
    if (wa.tried) {
      if (wa.ctx && wa.ctx.state === 'suspended') wa.ctx.resume().catch(() => {});
      return;
    }
    wa.tried = true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { wa.failed = true; return; }
      const ctx = new AC();
      const src = ctx.createMediaElementSource(audio);
      const gain = ctx.createGain();
      gain.gain.value = 1;
      src.connect(gain);
      gain.connect(ctx.destination);
      wa.ctx = ctx; wa.gain = gain; wa.src = src;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (e) { wa.failed = true; }
  }
  function setOutputGain(v) {
    v = Math.max(0, Math.min(1, v));
    if (wa.gain) { try { wa.gain.gain.value = v; } catch (e) {} }
    else { try { audio.volume = v; } catch (e) {} }
  }
  function resetOutputGain() {
    if (wa.gain) { try { wa.gain.gain.value = 1; } catch (e) {} }
    try { audio.volume = 1; } catch (e) {}
  }

  function loadTrack(id, opts) {
    opts = opts || {};
    const t = trackById.get(id);
    if (!t) return;
    const sameTrack = S.trackId === id;
    S.trackId = id;
    errorStreak = 0;
    resetOutputGain();
    pendingSeek = opts.seekTo || 0;
    if (!sameTrack || !audio.src) {
      audio.preload = opts.autoplay ? 'auto' : 'metadata';
      audio.src = t.url;
      audio.load();
    }
    try { audio.playbackRate = S.speed; } catch (e) {}
    document.body.classList.add('has-track');
    if (!sameTrack) { $('#seekRange').value = '0'; $('#miniBar').style.width = '0%'; $('#timeCur').textContent = '0:00'; }
    updateMiniVisibility();
    updateNowUI(t, true);
    updateActiveRows();
    if (opts.autoplay) doPlay();
    if (S.tab === 'now') renderNowView();
    saveLast(true);
  }

  function doPlay() {
    try { audio.preload = 'auto'; } catch (e) {}
    const p = audio.play();
    if (p && p.catch) {
      p.catch((err) => {
        if (err && err.name === 'NotAllowedError') toast('한 번 더 누르면 재생을 시작해요');
        else if (err && err.name !== 'AbortError') toast('재생을 시작하지 못했어요');
        syncPlayState();
      });
    }
  }

  function syncPlayState() {
    const playing = !audio.paused && !audio.ended;
    document.body.classList.toggle('is-playing', playing);
    const v = $('#vinyl');
    v.classList.toggle('spinning', !audio.paused);
    v.classList.toggle('paused', audio.paused);
    $('#waveform').classList.toggle('is-on', playing);
    $('.nav-btn[data-tab="now"]').classList.toggle('is-playing', playing);
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch (e) {}
    }
  }

  function togglePlay() {
    if (!S.trackId) { playDeck(greeting().mood, true); return; }
    if (audio.paused || audio.ended) {
      if (audio.ended) audio.currentTime = 0;
      ensureWebAudio();
      doPlay();
    } else {
      audio.pause();
    }
  }

  function nextTrack(auto) {
    if (!S.queue.length) return;
    if (S.shuffle && S.queue.length > 1) {
      let idx = S.qi;
      while (idx === S.qi) idx = Math.floor(Math.random() * S.queue.length);
      S.qi = idx;
    } else {
      let idx = S.qi + 1;
      if (idx >= S.queue.length) {
        if (auto && S.repeat !== 'all') { stopAtEnd(); return; }
        idx = 0;
      }
      S.qi = idx;
    }
    loadTrack(S.queue[S.qi], { autoplay: true });
  }

  function prevTrack() {
    if (audio.currentTime > 3) { audio.currentTime = 0; updateProgressUI(); return; }
    if (!S.queue.length) return;
    let idx = S.qi - 1;
    if (idx < 0) idx = S.queue.length - 1;
    S.qi = idx;
    loadTrack(S.queue[S.qi], { autoplay: true });
  }

  function stopAtEnd() {
    audio.pause();
    try { audio.currentTime = 0; } catch (e) {}
    resetOutputGain();
    syncPlayState();
    updateProgressUI();
  }

  function onEnded() {
    if (S.sleep.mode === 'track') {
      try { audio.currentTime = 0; } catch (e) {}
      clearSleep(true);
      audio.pause();
      syncPlayState();
      toast('수면 타이머: 곡이 끝나 재생을 멈췄어요');
      return;
    }
    if (S.repeat === 'one') { try { audio.currentTime = 0; } catch (e) {} doPlay(); return; }
    nextTrack(true);
  }

  function onError() {
    if (!S.trackId) return;
    errorStreak += 1;
    if (wa.gain) resetOutputGain();
    if (errorStreak <= 3) {
      toast('이 곡을 불러오지 못했어요. 다음 곡으로 넘어갈게요');
      if (S.queue.length > 1) nextTrack(true); else stopAtEnd();
    } else {
      toast('음원을 불러오지 못했어요. 인터넷 연결을 확인해 주세요');
      stopAtEnd();
    }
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
    const ids = queueForCtx(ctx);
    if (!ids.length) return;
    if (S.trackId === trackId) {
      if (audio.paused || audio.ended) { ensureWebAudio(); doPlay(); } else { audio.pause(); }
      return;
    }
    setQueue(ids, Math.max(0, ids.indexOf(trackId)), S.shuffle);
    loadTrack(trackId, { autoplay: true });
  }

  function playDeck(mood, useShuffle) {
    const list = tracksOfMood(mood);
    if (!list.length) return;
    const ids = list.map((t) => t.id);
    let firstId = ids[0];
    if (useShuffle) {
      const order = shuffleFrom(ids, null);
      firstId = order[0];
      S.baseQueue = ids.slice(); S.queue = order; S.qi = 0;
    } else {
      S.baseQueue = ids.slice(); S.queue = ids.slice(); S.qi = 0;
    }
    ensureWebAudio();
    loadTrack(firstId, { autoplay: true });
    toast(D.decks.find((d) => d.mood === mood).name + ' · ' + list.length + '곡을 재생해요');
  }

  function playComposer(cid, useShuffle) {
    const list = tracksOfComposer(cid);
    if (!list.length) return;
    const ids = list.map((t) => t.id);
    let firstId = ids[0];
    if (useShuffle) { const order = shuffleFrom(ids, null); firstId = order[0]; S.baseQueue = ids.slice(); S.queue = order; S.qi = 0; }
    else { S.baseQueue = ids.slice(); S.queue = ids.slice(); S.qi = 0; }
    ensureWebAudio();
    loadTrack(firstId, { autoplay: true });
  }

  function toggleShuffle() {
    S.shuffle = !S.shuffle;
    const cur = S.trackId;
    if (S.baseQueue.length) {
      if (S.shuffle) { S.queue = shuffleFrom(S.baseQueue, cur || S.baseQueue[0]); S.qi = Math.max(0, S.queue.indexOf(cur)); }
      else { S.queue = S.baseQueue.slice(); S.qi = Math.max(0, S.queue.indexOf(cur)); }
    }
    syncShuffleUI();
    if (currentTrack()) updateNowUI(currentTrack(), false);
    toast(S.shuffle ? '셔플 켜짐' : '셔플 꺼짐');
  }
  function syncShuffleUI() {
    const b = $('#btnShuffle');
    b.classList.toggle('is-on', S.shuffle);
    b.setAttribute('aria-pressed', String(S.shuffle));
  }
  function toggleRepeat() {
    S.repeat = S.repeat === 'off' ? 'all' : (S.repeat === 'all' ? 'one' : 'off');
    syncRepeatUI();
    toast(S.repeat === 'off' ? '반복 끔' : (S.repeat === 'all' ? '전체 반복' : '한 곡 반복'));
  }
  function syncRepeatUI() {
    const b = $('#btnRepeat');
    b.classList.toggle('is-on', S.repeat !== 'off');
    b.setAttribute('aria-pressed', String(S.repeat !== 'off'));
    b.setAttribute('aria-label', S.repeat === 'off' ? '반복 끔' : (S.repeat === 'all' ? '전체 반복' : '한 곡 반복'));
    const use = b.querySelector('use');
    use.setAttribute('href', S.repeat === 'one' ? '#i-repeat1' : '#i-repeat');
  }
  function cycleSpeed() {
    const i = SPEEDS.indexOf(S.speed);
    S.speed = SPEEDS[(i + 1) % SPEEDS.length];
    try { audio.playbackRate = S.speed; } catch (e) {}
    $('#speedLabel').textContent = S.speed + '×';
    toast('재생 속도 ' + S.speed + '×');
    updatePositionState();
    saveLast(true);
  }

  // ───────────── 수면 타이머 ─────────────
  function setSleep(opt) {
    if (opt === 'off') {
      clearSleep();
      closeSheets();
      toast('수면 타이머를 껐어요');
      return;
    }
    if (opt === 'track') {
      S.sleep = { mode: 'track', endsAt: 0 };
      resetOutputGain();
      toast('이 곡이 끝나면 재생을 멈춰요');
    } else {
      const min = parseInt(opt, 10);
      if (!min) return;
      ensureWebAudio();
      resetOutputGain();
      S.sleep = { mode: 'min', endsAt: Date.now() + min * 60000, min: min };
      toast(min + '분 뒤 볼륨이 서서히 줄며 멈춰요');
    }
    closeSheets();
    syncSleepUI();
  }
  function clearSleep(silent) {
    S.sleep = { mode: null, endsAt: 0 };
    resetOutputGain();
    if (!silent) syncSleepUI();
    syncSleepUI();
  }
  function finishSleep() {
    audio.pause();
    try { audio.currentTime = 0; } catch (e) {}
    resetOutputGain();
    S.sleep = { mode: null, endsAt: 0 };
    syncSleepUI();
    syncPlayState();
    updateProgressUI();
    toast('수면 타이머가 끝나 재생을 멈췄어요');
  }
  function syncSleepUI() {
    const btn = $('#btnSleep');
    const label = $('#sleepLabel');
    const status = $('#sleepStatus');
    if (S.sleep.mode === 'track') {
      btn.classList.add('is-on'); label.textContent = '곡 끝까지';
      status.hidden = false; status.textContent = '이 곡이 끝나면 멈춰요 · ' + (currentTrack() ? currentTrack().ko : '');
    } else if (S.sleep.mode === 'min') {
      const remain = Math.max(0, S.sleep.endsAt - Date.now());
      btn.classList.add('is-on'); label.textContent = '수면 ' + fmt(remain / 1000);
      status.hidden = false; status.textContent = '수면 타이머 · ' + fmt(remain / 1000) + ' 뒤 볼륨이 서서히 줄며 멈춰요';
    } else {
      btn.classList.remove('is-on'); label.textContent = '수면 타이머';
      status.hidden = true; status.textContent = '';
    }
    $$('.sleep-opt').forEach((o) => {
      const on = (o.dataset.sleep === 'track' && S.sleep.mode === 'track') || (S.sleep.mode === 'min' && o.dataset.sleep === String(S.sleep.min));
      o.classList.toggle('is-on', on);
    });
  }
  function sleepTick() {
    if (S.sleep.mode === 'min') {
      const remain = S.sleep.endsAt - Date.now();
      if (remain <= 0) { finishSleep(); return; }
      if (remain <= 15000) setOutputGain(Math.max(0.0001, remain / 15000));
      else if (wa.gain) setOutputGain(1);
      syncSleepUI();
      updateProgressUI();
    }
  }
  setInterval(sleepTick, 250);

  // ───────────── Media Session ─────────────
  function updateMediaSession(t) {
    if (!('mediaSession' in navigator) || !t) return;
    try {
      const c = composerOf(t), e = eraById[c.era];
      const art = [];
      const abs = (p) => new URL(p, location.href).href;
      if (c.img) art.push({ src: abs(c.img), sizes: '360x360', type: 'image/jpeg' });
      if (c.imgSm) art.push({ src: abs(c.imgSm), sizes: '144x144', type: 'image/jpeg' });
      art.push({ src: abs('assets/icons/icon-192.png'), sizes: '192x192', type: 'image/png' });
      art.push({ src: abs('assets/icons/icon-512.png'), sizes: '512x512', type: 'image/png' });
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.ko,
        artist: c.ko + ' · ' + e.ko,
        album: 'Classic Hall — ' + t.work,
        artwork: art,
      });
      updatePositionState();
    } catch (e) {}
  }
  function updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const t = currentTrack(); if (!t) return;
    const d = audioDur(t);
    if (!isFinite(d) || d <= 0) return;
    try {
      navigator.mediaSession.setPositionState({ duration: d, playbackRate: S.speed, position: Math.min(Math.max(0, audio.currentTime || 0), d) });
    } catch (e) {}
  }
  function setMediaHandlers() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const safe = (action, fn) => { try { ms.setActionHandler(action, fn); } catch (e) {} };
    const resumeWa = () => { if (wa.ctx && wa.ctx.state === 'suspended') wa.ctx.resume().catch(() => {}); };
    safe('play', () => { resumeWa(); doPlay(); });
    safe('pause', () => { audio.pause(); });
    safe('previoustrack', () => { prevTrack(); });
    safe('nexttrack', () => { nextTrack(false); });
    safe('stop', () => { audio.pause(); try { audio.currentTime = 0; } catch (e) {} });
    safe('seekbackward', (d) => { audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10)); updateProgressUI(); });
    safe('seekforward', (d) => { audio.currentTime = Math.min(audioDur(currentTrack()), audio.currentTime + ((d && d.seekOffset) || 10)); updateProgressUI(); });
    safe('seekto', (d) => { if (d && typeof d.seekTime === 'number') { audio.currentTime = d.seekTime; updateProgressUI(); } });
  }
  setMediaHandlers();

  // ───────────── 오디오 이벤트 ─────────────
  audio.addEventListener('play', syncPlayState);
  audio.addEventListener('pause', syncPlayState);
  audio.addEventListener('playing', () => { errorStreak = 0; hideLoading(); syncPlayState(); });
  audio.addEventListener('canplay', hideLoading);
  audio.addEventListener('waiting', showLoading);
  audio.addEventListener('stalled', showLoading);
  audio.addEventListener('loadedmetadata', () => {
    if (pendingSeek > 0) {
      const d = audioDur(currentTrack());
      try { audio.currentTime = Math.min(pendingSeek, Math.max(0, (isFinite(audio.duration) ? audio.duration : d) - 1)); } catch (e) {}
      pendingSeek = 0;
    }
    updateProgressUI();
    updatePositionState();
  });
  audio.addEventListener('durationchange', updateProgressUI);
  audio.addEventListener('timeupdate', () => {
    updateProgressUI();
    const now = Date.now();
    if (now - lastSave > 4000) { saveLast(); lastSave = now; }
  });
  audio.addEventListener('seeked', () => { updateProgressUI(); updatePositionState(); });
  audio.addEventListener('ratechange', updatePositionState);
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('error', onError);
  function showLoading() { const b = $('#btnPlay'); if (b) b.classList.add('is-loading'); }
  function hideLoading() { const b = $('#btnPlay'); if (b) b.classList.remove('is-loading'); }

  // ───────────── 진행 바 조작 ─────────────
  const seekRange = $('#seekRange');
  seekRange.addEventListener('input', () => {
    S.seekDragging = true;
    const t = currentTrack(); if (!t) return;
    const dur = audioDur(t);
    const sec = (Number(seekRange.value) / 1000) * dur;
    seekRange.style.setProperty('--p', ((Number(seekRange.value) / 10)).toFixed(2) + '%');
    $('#timeCur').textContent = fmt(sec);
  });
  const commitSeek = () => {
    const t = currentTrack(); S.seekDragging = false; if (!t) return;
    const dur = audioDur(t);
    const sec = (Number(seekRange.value) / 1000) * dur;
    try { audio.currentTime = Math.max(0, Math.min(sec, dur - 0.05)); } catch (e) {}
    updateProgressUI(); updatePositionState(); saveLast(true);
  };
  seekRange.addEventListener('change', commitSeek);
  seekRange.addEventListener('pointerup', () => { if (S.seekDragging) commitSeek(); });
  seekRange.addEventListener('touchend', () => { if (S.seekDragging) commitSeek(); });

  // ───────────── 좋아요 · 플레이리스트 ─────────────
  function saveFavs() { store.set('ch_fav_v1', Array.from(S.favs)); }
  function savePlaylists() { store.set('ch_playlists_v1', S.playlists); }

  function toggleFav(id) {
    if (S.favs.has(id)) { S.favs.delete(id); toast('좋아요에서 뺐어요'); }
    else { S.favs.add(id); toast('좋아요에 담았어요'); }
    saveFavs();
    refreshFavUI(id);
  }
  function refreshFavUI(id) {
    const on = isFav(id);
    $$('.fav-btn[data-action="fav"][data-id="' + id + '"]').forEach((b) => { b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); });
    if (S.trackId === id) { $('#nowFav').classList.toggle('is-on', on); $('#nowFav').setAttribute('aria-pressed', String(on)); }
    if (S.tab === 'library') renderLibrary();
    updateFavCount();
  }
  function updateFavCount() { $('#favCount').textContent = String(S.favs.size); $('#plCount').textContent = String(S.playlists.length); }

  function addTrackToPlaylist(pid, trackId) {
    const pl = playlistById(pid); if (!pl) return false;
    if (pl.ids.includes(trackId)) { toast('이미 담겨 있어요'); return false; }
    pl.ids.push(trackId);
    savePlaylists();
    toast('‘' + pl.name + '’에 담았어요 (' + pl.ids.length + '곡)');
    return true;
  }
  function removeTrackFromPlaylist(pid, trackId) {
    const pl = playlistById(pid); if (!pl) return;
    pl.ids = pl.ids.filter((id) => id !== trackId);
    savePlaylists();
    renderLibrary();
    toast('곡을 뺐어요');
  }
  function createPlaylist(name, addTrackId) {
    name = String(name || '').trim().slice(0, 30);
    if (!name) { toast('이름을 입력해 주세요'); return null; }
    const pl = { id: uid('pl'), name: name, ids: addTrackId ? [addTrackId] : [] };
    S.playlists.push(pl);
    savePlaylists();
    updateFavCount();
    return pl;
  }
  function deletePlaylist(pid) {
    S.playlists = S.playlists.filter((p) => p.id !== pid);
    savePlaylists();
    if (S.playlistOpen === pid) go('#library');
    renderLibrary();
    updateFavCount();
    toast('플레이리스트를 삭제했어요');
  }

  // ───────────── 보관함 렌더 ─────────────
  function renderLibrary() {
    updateFavCount();
    $$('#libSeg .seg-btn').forEach((b) => b.classList.toggle('is-on', b.dataset.lib === S.libSeg));
    $('#libFav').hidden = S.libSeg !== 'fav' || !!S.playlistOpen;
    $('#libPl').hidden = S.libSeg !== 'pl' || !!S.playlistOpen;
    $('#playlistDetail').hidden = !S.playlistOpen;
    if (S.playlistOpen) {
      $('#libFav').hidden = true; $('#libPl').hidden = true;
      renderPlaylistDetail(S.playlistOpen);
      return;
    }
    if (S.libSeg === 'fav') {
      const ids = favIds();
      $('#favList').innerHTML = ids.map((id) => trackRowHTML(trackById.get(id), 'fav')).join('');
      $('#favEmpty').hidden = ids.length > 0;
    } else {
      renderPlaylistCards();
    }
  }
  function renderPlaylistCards() {
    const wrap = $('#playlistCards');
    wrap.innerHTML = S.playlists.map((p) => {
      const list = p.ids.map((id) => trackById.get(id)).filter(Boolean);
      return '<div class="pl-card">' +
        '<button class="pl-card-main" data-action="plOpen" data-id="' + p.id + '">' +
          '<span class="pl-card-name">' + esc(p.name) + '</span>' +
          '<span class="pl-card-meta">' + list.length + '곡 · ' + fmtMin(sumDur(list)) + '</span>' +
        '</button>' +
        '<button class="pl-play" data-action="plPlay" data-id="' + p.id + '" aria-label="' + esc(p.name) + ' 재생" ' + (list.length ? '' : 'disabled') + '><svg class="ico"><use href="#i-play"/></svg></button>' +
        '<button class="icon-btn" data-action="plDelete" data-id="' + p.id + '" aria-label="플레이리스트 삭제"><svg class="ico"><use href="#i-trash"/></svg></button>' +
      '</div>';
    }).join('');
    $('#plEmpty').hidden = S.playlists.length > 0;
  }
  function renderPlaylistDetail(pid) {
    const p = playlistById(pid); if (!p) { go('#library'); return; }
    const list = p.ids.map((id) => trackById.get(id)).filter(Boolean);
    const el = $('#playlistDetail');
    el.innerHTML =
      '<div class="pl-head">' +
        '<button class="composer-back" data-action="plBack"><svg class="ico"><use href="#i-back"/></svg>보관함</button>' +
        '<button class="icon-btn" data-action="plRename" data-id="' + p.id + '" aria-label="이름 바꾸기"><svg class="ico"><use href="#i-list"/></svg></button>' +
      '</div>' +
      '<h1 class="pl-title">' + esc(p.name) + '</h1>' +
      '<p class="pl-sub">' + list.length + '곡 · ' + fmtMin(sumDur(list)) + '</p>' +
      '<div class="pl-actions">' +
        '<button class="btn-primary" data-action="plPlay" data-id="' + p.id + '" style="flex:1"' + (list.length ? '' : ' disabled') + '><svg class="ico"><use href="#i-play"/></svg>전체 재생</button>' +
        '<button class="btn-ghost" data-action="plShuffle" data-id="' + p.id + '"><svg class="ico"><use href="#i-shuffle"/></svg>셔플</button>' +
        '<button class="btn-ghost" data-action="plAddTracks" data-id="' + p.id + '"><svg class="ico"><use href="#i-plus"/></svg>곡 추가</button>' +
        '<button class="btn-ghost" data-action="plDeleteArmed" data-id="' + p.id + '" aria-label="플레이리스트 삭제"><svg class="ico"><use href="#i-trash"/></svg></button>' +
      '</div>' +
      (list.length
        ? '<div class="track-list">' + list.map((t) => trackRowHTML(t, 'playlist', { removeAction: 'plRemove' })).join('') + '</div>'
        : '<p class="pl-empty-note">아직 곡이 없어요. ‘곡 추가’로 명곡을 담아 보세요.</p>');
    el.dataset.era = 'classical';
  }

  function renderCredits() {
    const body = $('#creditsBody');
    if (body.dataset.done) return;
    body.innerHTML = '<p class="credit-item" style="border-top:0">모든 음원은 Wikimedia Commons에 공개된 퍼블릭 도메인 · 크리에이티브 커먼즈(CC) 녹음이며, 각 곡의 파일 페이지에서 원본과 라이선스를 확인할 수 있어요.</p>' +
      D.tracks.map((t) => {
        const c = composerOf(t);
        return '<div class="credit-item"><b>' + esc(t.ko) + '</b> — ' + esc(c.ko) + '<br>연주: ' + esc(t.performer) + ' · 라이선스: ' + esc(t.lic) + ' · <a href="' + t.page + '" target="_blank" rel="noopener">Wikimedia Commons ↗</a></div>';
      }).join('');
    body.dataset.done = '1';
  }

  // ───────────── 시트 오픈 ─────────────
  function openSleepSheet() {
    openSheet($('#sleepSheet'));
  }
  function openNameSheet(mode, opts) {
    opts = opts || {};
    S.nameSheet = { mode: mode, playlistId: opts.playlistId || null, addTrackId: opts.addTrackId || null };
    $('#plSheetTitle').textContent = mode === 'rename' ? '플레이리스트 이름 바꾸기' : '새 플레이리스트';
    const pl = opts.playlistId ? playlistById(opts.playlistId) : null;
    $('#plNameInput').value = mode === 'rename' && pl ? pl.name : '';
    $('#plNameSave').textContent = mode === 'rename' ? '저장' : '만들기';
    openSheet($('#plNameSheet'));
    setTimeout(() => { try { $('#plNameInput').focus(); } catch (e) {} }, 120);
  }
  function saveNameSheet() {
    const name = $('#plNameInput').value.trim();
    if (!name) { toast('이름을 입력해 주세요'); return; }
    if (S.nameSheet.mode === 'rename') {
      const pl = playlistById(S.nameSheet.playlistId);
      if (pl) { pl.name = name.slice(0, 30); savePlaylists(); renderLibrary(); toast('이름을 바꿨어요'); }
      closeSheets();
      return;
    }
    const pl = createPlaylist(name, S.nameSheet.addTrackId || null);
    closeSheets();
    if (pl) {
      toast('‘' + pl.name + '’ 플레이리스트를 만들었어요');
      S.libSeg = 'pl';
      go('#library/pl/' + pl.id);
    }
  }
  function openAddTrackSheetForCurrent() {
    const t = currentTrack(); if (!t) return;
    S.addSheet = { mode: 'toPlaylists', trackId: t.id, playlistId: null };
    $('#addSheetTitle').textContent = '플레이리스트에 담기';
    $('#addSheetSub').textContent = '‘' + t.ko + '’을(를) 어디에 담을까요?';
    const wrap = $('#addTrackList');
    let html = S.playlists.map((p) => {
      const inIt = p.ids.includes(t.id);
      return '<button class="add-row' + (inIt ? ' is-in' : '') + '" data-addpl="' + p.id + '">' +
        '<span class="add-check"><svg class="ico"><use href="#i-check"/></svg></span>' +
        '<span class="track-info"><span class="track-title">' + esc(p.name) + '</span><span class="track-sub">' + p.ids.length + '곡</span></span>' +
      '</button>';
    }).join('');
    html += '<button class="add-row" data-addpl="__new">' +
      '<span class="add-check" style="border-style:dashed"><svg class="ico"><use href="#i-plus"/></svg></span>' +
      '<span class="track-info"><span class="track-title">새 플레이리스트 만들기</span><span class="track-sub">이름을 짓고 이 곡을 바로 담아요</span></span>' +
    '</button>';
    wrap.innerHTML = html;
    openSheet($('#addTrackSheet'));
  }
  function openAddTrackSheetForPlaylist(pid) {
    const pl = playlistById(pid); if (!pl) return;
    S.addSheet = { mode: 'pickTracks', playlistId: pid, trackId: null };
    $('#addSheetTitle').textContent = '곡 추가';
    $('#addSheetSub').textContent = '‘' + pl.name + '’에 담을 명곡을 골라 주세요';
    const wrap = $('#addTrackList');
    wrap.innerHTML = D.tracks.map((t) => {
      const c = composerOf(t);
      const inIt = pl.ids.includes(t.id);
      return '<button class="add-row' + (inIt ? ' is-in' : '') + '" data-pick="' + t.id + '" data-era="' + c.era + '">' +
        '<span class="add-check"><svg class="ico"><use href="#i-check"/></svg></span>' +
        '<span class="track-art">' + artHTML(c) + '</span>' +
        '<span class="track-info"><span class="track-title">' + esc(t.ko) + '</span><span class="track-sub"><span class="sub-composer">' + esc(c.ko) + '</span><span class="track-dot"></span>' + fmt(t.dur) + '</span></span>' +
      '</button>';
    }).join('');
    openSheet($('#addTrackSheet'));
  }

  // ───────────── 렌더 전체 ─────────────
  function updateActiveRows() {
    $$('.track-row').forEach((r) => r.classList.toggle('is-playing', r.dataset.id === S.trackId));
  }
  function updateMiniVisibility() {
    $('#miniPlayer').hidden = !S.trackId || S.tab === 'now';
  }
  function renderAll() {
    $$('.view').forEach((v) => v.classList.toggle('is-on', v.id === 'view-' + S.tab));
    $$('.nav-btn').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === S.tab));
    updateMiniVisibility();
    if (S.tab === 'home') renderHome();
    else if (S.tab === 'composers') renderComposers();
    else if (S.tab === 'now') renderNowView();
    else if (S.tab === 'library') { renderLibrary(); renderCredits(); }
    updateActiveRows();
    syncPlayState();
  }

  // ───────────── 이벤트 위임 ─────────────
  document.addEventListener('click', (ev) => {
    const t = ev.target;
    const el = (sel) => t.closest(sel);

    // 덱: 재생 버튼
    const deckPlay = el('[data-deck]');
    if (deckPlay) { ev.stopPropagation(); playDeck(deckPlay.dataset.deck, true); return; }
    const deckView = el('[data-deckview]');
    if (deckView) {
      const d = D.decks.find((x) => x.id === deckView.dataset.deckview);
      if (d) { S.filter = d.mood; S.search = ''; renderHome(); const head = $('#allTracksHead'); if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      return;
    }

    // 필터 칩
    const chip = el('[data-chip]');
    if (chip) { S.filter = chip.dataset.chip; renderChips(); renderTrackList(); updateActiveRows(); return; }

    // 곡 재생
    const ply = el('[data-play]');
    if (ply) { playFromList(ply.dataset.play, ply.dataset.ctx || 'home'); return; }

    // 좋아요
    const fav = el('[data-action="fav"]');
    if (fav) { toggleFav(fav.dataset.id); return; }

    // 작곡가 카드
    const cc = el('[data-composer]');
    if (cc && cc.classList.contains('composer-card')) { go('#composer/' + cc.dataset.composer); return; }

    // 보관함 세그
    const seg = el('#libSeg .seg-btn');
    if (seg) { S.libSeg = seg.dataset.lib; S.playlistOpen = null; if (location.hash !== '#library') go('#library'); else renderLibrary(); return; }

    // data-action 일반 처리
    const act = el('[data-action]');
    if (act) {
      const a = act.dataset.action, id = act.dataset.id;
      if (a === 'composerBack') { go('#composers'); return; }
      if (a === 'composerPlay') { playComposer(act.dataset.composer, false); return; }
      if (a === 'composerShuffle') { playComposer(act.dataset.composer, true); return; }
      if (a === 'plOpen') { go('#library/pl/' + id); return; }
      if (a === 'plPlay') { playPlaylist(id, false); return; }
      if (a === 'plShuffle') { playPlaylist(id, true); return; }
      if (a === 'plAddTracks') { openAddTrackSheetForPlaylist(id); return; }
      if (a === 'plBack') { go('#library'); return; }
      if (a === 'plRename') { openNameSheet('rename', { playlistId: id }); return; }
      if (a === 'plRemove') { removeTrackFromPlaylist(S.playlistOpen, id); return; }
      if (a === 'plDelete') { deletePlaylist(id); return; }
      if (a === 'plDeleteArmed') {
        if (act.dataset.armed === '1') { deletePlaylist(id); return; }
        act.dataset.armed = '1'; act.style.color = 'var(--danger)'; act.style.borderColor = 'var(--danger)';
        toast('한 번 더 누르면 플레이리스트를 삭제해요');
        setTimeout(() => { if (act) { act.dataset.armed = ''; act.style.color = ''; act.style.borderColor = ''; } }, 3500);
        return;
      }
    }

    // 시트 옵션: 수면
    const so = el('.sleep-opt');
    if (so) { setSleep(so.dataset.sleep); return; }
    const sOff = el('#sleepSheet [data-sleep="off"]');
    if (sOff) { setSleep('off'); return; }

    // 시트: 담기
    const ap = el('[data-addpl]');
    if (ap) {
      const pid = ap.dataset.addpl;
      if (pid === '__new') { openNameSheet('create', { addTrackId: S.addSheet.trackId }); return; }
      addTrackToPlaylist(pid, S.addSheet.trackId);
      closeSheets();
      return;
    }
    const pk = el('[data-pick]');
    if (pk) {
      const pid = S.addSheet.playlistId; const pl = playlistById(pid); const tid = pk.dataset.pick;
      if (!pl) return;
      if (pl.ids.includes(tid)) { pl.ids = pl.ids.filter((x) => x !== tid); savePlaylists(); pk.classList.remove('is-in'); }
      else { pl.ids.push(tid); savePlaylists(); pk.classList.add('is-in'); }
      if (S.tab === 'library' && S.playlistOpen === pid) renderPlaylistDetail(pid);
      // 시트 목록의 배지는 다시 그리지 않고 상태만 갱신
      $$('#addTrackList [data-pick]').forEach((r) => r.classList.toggle('is-in', pl.ids.includes(r.dataset.pick)));
      return;
    }
  });

  function playPlaylist(pid, useShuffle) {
    const pl = playlistById(pid); if (!pl || !pl.ids.length) { toast('먼저 곡을 담아 주세요'); return; }
    const ids = pl.ids.slice();
    let firstId = ids[0];
    if (useShuffle) { const order = shuffleFrom(ids, null); firstId = order[0]; S.baseQueue = ids; S.queue = order; S.qi = 0; }
    else { S.baseQueue = ids; S.queue = ids.slice(); S.qi = 0; }
    S.playlistOpen = pid;
    ensureWebAudio();
    loadTrack(firstId, { autoplay: true });
  }

  // 폼 · 버튼 바인딩
  $('#heroPlay').addEventListener('click', () => { ensureWebAudio(); playDeck($('#heroPlay').dataset.mood || greeting().mood, true); });
  $('#heroShuffle').addEventListener('click', () => { ensureWebAudio(); playAllShuffled(); });
  function playAllShuffled() {
    const ids = D.tracks.map((t) => t.id);
    const order = shuffleFrom(ids, null);
    S.baseQueue = ids.slice(); S.queue = order; S.qi = 0;
    ensureWebAudio();
    loadTrack(order[0], { autoplay: true });
    toast('전체 40곡 셔플 재생');
  }
  $('#nowEmptyPlay').addEventListener('click', () => { ensureWebAudio(); playDeck(greeting().mood, true); });
  $('#brandBtn').addEventListener('click', () => go('#home'));

  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => {
    const tab = b.dataset.tab;
    if (tab === 'home') go('#home');
    else if (tab === 'composers') go(S.composerOpen ? '#composer/' + S.composerOpen : '#composers');
    else if (tab === 'now') go('#now');
    else if (tab === 'library') go(S.playlistOpen ? '#library/pl/' + S.playlistOpen : '#library');
  }));

  $('#searchInput').addEventListener('input', (e) => {
    S.search = e.target.value;
    $('#searchClear').hidden = !S.search;
    renderTrackList(); updateActiveRows();
  });
  $('#searchClear').addEventListener('click', () => { S.search = ''; $('#searchInput').value = ''; $('#searchClear').hidden = true; renderTrackList(); updateActiveRows(); });

  $('#btnPlay').addEventListener('click', togglePlay);
  $('#miniPlay').addEventListener('click', togglePlay);
  $('#btnNext').addEventListener('click', () => nextTrack(false));
  $('#miniNext').addEventListener('click', () => nextTrack(false));
  $('#btnPrev').addEventListener('click', prevTrack);
  $('#btnShuffle').addEventListener('click', toggleShuffle);
  $('#btnRepeat').addEventListener('click', toggleRepeat);
  $('#btnSpeed').addEventListener('click', cycleSpeed);
  $('#btnSleep').addEventListener('click', openSleepSheet);
  $('#btnAddPl').addEventListener('click', openAddTrackSheetForCurrent);
  $('#nowFav').addEventListener('click', () => { if (S.trackId) toggleFav(S.trackId); });
  $('#miniOpen').addEventListener('click', () => go('#now'));
  $('#nowComposer').addEventListener('click', () => { const t = currentTrack(); if (t) go('#composer/' + t.c); });
  $('#newPlaylistBtn').addEventListener('click', () => openNameSheet('create'));
  $('#plNameCancel').addEventListener('click', closeSheets);
  $('#plNameSave').addEventListener('click', saveNameSheet);
  $('#plNameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveNameSheet(); } });
  $('#addSheetClose').addEventListener('click', closeSheets);
  $('#sheetBackdrop').addEventListener('click', closeSheets);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheets(); });

  // ───────────── 상태 저장 / 복원 ─────────────
  function saveLast(force) {
    if (!S.trackId) return;
    if (!force && audio.paused) return;
    store.set('ch_last_v1', {
      trackId: S.trackId, position: audio.currentTime || 0, queue: S.queue, baseQueue: S.baseQueue, qi: S.qi,
      shuffle: S.shuffle, repeat: S.repeat, speed: S.speed,
    });
  }
  window.addEventListener('pagehide', () => saveLast(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveLast(true); });

  function restoreLast() {
    const last = store.get('ch_last_v1', null);
    if (!last || !trackById.has(last.trackId)) return;
    S.shuffle = !!last.shuffle;
    S.repeat = ['off', 'all', 'one'].includes(last.repeat) ? last.repeat : 'off';
    S.speed = SPEEDS.includes(last.speed) ? last.speed : 1;
    const q = Array.isArray(last.queue) ? last.queue.filter((id) => trackById.has(id)) : [];
    const bq = Array.isArray(last.baseQueue) ? last.baseQueue.filter((id) => trackById.has(id)) : [];
    S.queue = q.length ? q : [last.trackId];
    S.baseQueue = bq.length ? bq : S.queue.slice();
    S.qi = Math.max(0, Math.min(S.queue.indexOf(last.trackId), S.queue.length - 1));
    loadTrack(last.trackId, { autoplay: false, seekTo: Number(last.position) || 0 });
  }

  // ───────────── 파형 · 초기화 ─────────────
  function buildWaveform() {
    const wf = $('#waveform');
    const n = 25;
    let html = '';
    for (let i = 0; i < n; i++) {
      const h = 6 + Math.round(Math.abs(Math.sin(i * 1.7)) * 14);
      html += '<i style="height:' + h + 'px;animation-delay:' + ((i % 7) * 0.12).toFixed(2) + 's;animation-duration:' + (0.9 + (i % 5) * 0.16).toFixed(2) + 's"></i>';
    }
    wf.innerHTML = html;
  }

  function init() {
    buildWaveform();
    $('#themeColorMeta').setAttribute('content', S.theme === 'sepia' ? '#f4efe4' : '#070b09');
    restoreLast();
    if (S.trackId) document.body.classList.add('has-track');
    syncPlayState();
    // 첫 라우팅
    const params = new URLSearchParams(location.search);
    let initialHash = location.hash;
    if (!initialHash) {
      const tabParam = params.get('tab');
      if (tabParam === 'composers' || tabParam === 'library' || tabParam === 'now') {
        initialHash = '#' + tabParam;
        history.replaceState(null, '', location.pathname + location.search + initialHash);
      }
    }
    route(initialHash || '#home');
    const deckParam = params.get('deck');
    if (deckParam && moodKo[deckParam]) {
      S.filter = deckParam;
      renderHome(); renderTrackList(); updateActiveRows();
      setTimeout(() => { if (!S.trackId) { $('#heroPlayLabel').textContent = D.decks.find((d) => d.mood === deckParam).name + ' 재생'; } }, 50);
    }
    // 서비스워커
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').then((reg) => {
          if (reg && reg.update) reg.update();
        }).catch(() => {});
      });
    }
  }

  // 테스트용 핸들 (비밀값 없음)
  window.__ch = { S: S, audio: audio, wa: wa, D: D, route: route, playDeck: playDeck, setSleep: setSleep, toggleFav: toggleFav, applyTheme: applyTheme, saveLast: saveLast, loadTrack: loadTrack };

  init();
})();
