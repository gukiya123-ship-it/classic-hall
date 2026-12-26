#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Classic Hall v2.1.0 — 재생 안정성 E2E (끊김 방지)
  · 자동 오프라인 저장: 동시 1곡 · 재생 중 버퍼 부족 시 즉시 양보 · 다음 곡 1곡 우선 프리로드
  · Wikimedia 429: 실패 처리하지 않고 4초→8초 지수 백오프 후 재시도
  · buffering(stalled) watchdog → 현재 위치 복원 재시도 / error → 위치 복원 재시도 → 실패 시 다음 곡
실행: LD_LIBRARY_PATH=/workspace/.tools/pwlibs/lib python3 tests/e2e_stability.py
(SW를 block 한 컨텍스트로 페이지 fetch를 계측하고, 위키미디어 음원 요청은 route로 제어한다.)
"""
import functools, http.server, socketserver, threading, os, sys, time
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get('CH_APP_DIR') or os.path.dirname(HERE)

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

httpd = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Q, directory=ROOT))
httpd.daemon_threads = True
threading.Thread(target=httpd.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{httpd.server_address[1]}/index.html'

passed = 0; failed = []
def check(name, cond, detail=''):
    global passed
    if cond: passed += 1; print('  ✓ ' + name)
    else: failed.append(name + (' — ' + str(detail) if detail else '')); print('  ✗ ' + name + (' — ' + str(detail) if detail else ''))
def section(t): print('\n── ' + t)

FAKE = b'\x00' * 30000
NETLOG_SCRIPT = """
(() => {
  const orig = window.fetch.bind(window);
  window.__netlog = { active: 0, maxActive: 0, events: [] };
  window.fetch = function (input, init) {
    const url = (typeof input === 'string') ? input : ((input && input.url) || '');
    const L = window.__netlog;
    L.active += 1; if (L.active > L.maxActive) L.maxActive = L.active;
    L.events.push({ t: Date.now(), url: url, kind: 'start', active: L.active });
    const p = orig(input, init);
    const done = () => { L.active = Math.max(0, L.active - 1); L.events.push({ t: Date.now(), url: url, kind: 'end', active: L.active }); };
    p.then(done, done);
    return p;
  };
})();
"""

with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    errs = []

    def new_page(routes_429_urls=None, only_fake=True):
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
        pg = ctx.new_page()
        pg.add_init_script(NETLOG_SCRIPT)
        pg.on('pageerror', lambda e: errs.append('pageerror:' + str(e)))
        pg.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' else None)
        counts = {}
        rates = routes_429_urls or {}
        def handler(route):
            req = route.request
            url = req.url
            h = req.headers
            if ('range' in h) or (h.get('sec-fetch-dest') == 'audio'):
                # <audio> 스트리밍은 실제 위키미디어로 (Range 포함 그대로 전달)
                route.continue_()
                return
            # 페이지 fetch(백그라운드 오프라인 저장)
            n = counts.get(url, 0) + 1; counts[url] = n
            if rates.get(url) and n <= rates[url]:
                route.fulfill(status=429, headers={'content-type': 'text/plain'}, body='Too Many Requests')
                return
            route.fulfill(status=200, headers={'content-type': 'audio/mpeg', 'content-length': str(len(FAKE))}, body=FAKE)
        pg.route('https://upload.wikimedia.org/**', handler)
        pg.goto(BASE, wait_until='domcontentloaded')
        pg.wait_for_selector('#trackList .track-row')
        return ctx, pg, counts

    # ═══════════════════════════════════════════════════════════
    section('1. 자동 오프라인 저장: 동시 1곡 · 재생 중 양보 · 다음 곡 우선 프리로드')
    ctx, pg, counts = new_page()
    # init의 1.2초 자동 시작 전에 끄고, 대기 목록을 tracks[1..3] 3곡만 남긴다
    seed = pg.evaluate("""() => {
        const ch = window.__ch; ch.S.autoOffline = false;
        const T = ch.D.tracks;
        ch.offline.urls = new Set(T.slice(4).map(t => t.url));   // tracks[4..]는 이미 캐시됨
        ch.offline.fails = new Set([T[0].id]);                   // tracks[0]은 이번 자동 저장에서 제외(재생용)
        return { t0: T[0].id, t1: T[1].id, t2: T[2].id, t3: T[3].id, u1: T[1].url, u2: T[2].url, u3: T[3].url, u0: T[0].url };
    }""")
    pg.wait_for_timeout(1500)  # init의 자동 시작 타이머 통과(꺼 둔 상태)
    check('준비: 대기 3곡만 남김', pg.evaluate("() => window.__ch.offline.urls.size") == 573 and pg.evaluate("() => window.__ch.offline.fails.has(window.__ch.D.tracks[0].id)"))

    # 실제 재생 시작 (트랙 0: 월광 소나타, 실제 위키미디어 스트림)
    pg.locator('#trackList .track-row .track-main').first.click()
    pg.wait_for_function("() => !window.__ch.audio.paused && window.__ch.audio.readyState >= 3 && window.__ch.audio.currentTime > 0.5", timeout=25000)
    check('트랙0 실제 스트리밍 재생', pg.evaluate("() => window.__ch.S.trackId") == seed['t0'])

    # 버퍼가 부족한 상황을 시뮬레이션(앞으로 5초만 버퍼됨) → playbackNeedsNet() true
    pg.evaluate("""() => { const a = window.__ch.audio;
        Object.defineProperty(a, 'buffered', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => (a.currentTime + 5) }) });
        window.__ch.S.autoOffline = true; window.__ch.startAutoDownload(false);
    }""")
    pg.wait_for_timeout(2500)
    d = pg.evaluate("() => window.__ch.debug()")
    check('재생 중 버퍼 부족 → needsNet=true', d['needsNet'] is True, d)
    check('재생 중 → 백그라운드 저장 즉시 양보(yielded)', d['yielded'] is True, d)
    check('양보 중 진행 중인 다운로드 없음(inflight null)', d['inflight'] is None, d)
    ev = pg.evaluate("() => window.__netlog.events.filter(e => e.kind === 'start')")
    check('양보 중 새 백그라운드 다운로드 0건', len(ev) == 0, ev)
    st = pg.evaluate("() => ({ running: window.__ch.offline.running, msg: document.querySelector('#offlineStatus') && document.querySelector('#offlineStatus').textContent })")
    check('보관함 상태문구에 재생 우선 양보 표시', st['running'] and ('양보' in (st['msg'] or '')), st)

    # 이제 버퍼가 넉넉한 상황으로 돌아가면 → 재생 중이므로 '다음 곡(tracks[1])'부터 1곡씩
    pg.evaluate("() => { delete window.__ch.audio.buffered; }")
    pg.wait_for_function("() => window.__ch.offline.urls.size > 574", timeout=15000)
    ev = pg.evaluate("() => window.__netlog.events.filter(e => e.kind === 'start').map(e => e.url)")
    check('재생 재개 후 첫 다운로드 = 다음 곡(큐의 tracks[1])', len(ev) >= 1 and ev[0] == seed['u1'], ev[:3])
    pg.wait_for_function("() => window.__ch.offline.urls.size >= 576", timeout=25000)
    pg.wait_for_function("() => !window.__ch.offline.running && !window.__ch.offline.inflight", timeout=15000)
    nl = pg.evaluate("() => window.__netlog")
    check('백그라운드 다운로드 동시성 최대 1곡', nl['maxActive'] <= 1, nl['maxActive'])
    order = pg.evaluate("() => Array.from(window.__ch.offline.urls).filter(u => !window.__ch.offline.fails.has(u))")
    all_urls = pg.evaluate("() => window.__ch.D.tracks.map(t => t.url)")
    ev_urls = [e['url'] for e in nl['events'] if e['kind'] == 'start']
    check('다음 곡 우선 → tracks[1] → tracks[2] → tracks[3] 순서로 캐시', ev_urls[:3] == [seed['u1'], seed['u2'], seed['u3']], ev_urls[:4])
    check('재생 중인 트랙0을 중복 다운로드하지 않음(스트리밍과 경합 없음)', seed['u0'] not in ev_urls, seed['u0'])
    check('3곡 모두 캐시되어 자동 저장 종료', pg.evaluate("(us) => us.every(u => window.__ch.offline.urls.has(u))", [seed['u1'], seed['u2'], seed['u3']]))
    check('캐시 후 자동 저장 루프 종료(running=false)', pg.evaluate("() => window.__ch.offline.running") is False)
    check('콘솔 오류 없음(1)', len([e for e in errs if 'Failed to load resource' not in e]) == 0, errs[:3])
    errs.clear()

    # ═══════════════════════════════════════════════════════════
    section('2. 끊김(stalled) watchdog → 현재 위치 복원 · error → 위치 복원 → 4회 실패 시 다음 곡')
    pg.evaluate("() => { window.__ch.loadTrack(window.__ch.S.trackId, { autoplay: false }); }")
    pg.evaluate("(id) => window.__ch.loadTrack(id, { autoplay: true })", seed['t0'])
    pg.wait_for_function("() => !window.__ch.audio.paused && window.__ch.audio.readyState >= 3 && window.__ch.audio.currentTime > 0.5", timeout=25000)
    pg.evaluate("() => { window.__ch.audio.currentTime = 20; }")
    pg.wait_for_function("() => window.__ch.audio.currentTime >= 20.4", timeout=15000)
    pos0 = pg.evaluate("() => window.__ch.audio.currentTime")
    # readyState=2 를 3.5초 이상 유지해 stall로 위장
    pg.evaluate("() => { const a = window.__ch.audio; Object.defineProperty(a, 'readyState', { configurable: true, get: () => 2 }); }")
    pg.wait_for_function("() => window.__ch.debug().recoveries >= 1", timeout=8000)
    d1 = pg.evaluate("() => window.__ch.debug()")
    check('stall 감지 → recoverPlayback 수행(recoveries=1)', d1['recoveries'] == 1, d1)
    check('복구 시 백그라운드 양보(yieldUntil 미래)', d1['yieldUntil'] > 0, d1)
    pg.evaluate("() => { delete window.__ch.audio.readyState; }")
    pg.wait_for_timeout(2500)
    st = pg.evaluate("() => ({ paused: window.__ch.audio.paused, ct: window.__ch.audio.currentTime, id: window.__ch.S.trackId, rs: window.__ch.audio.readyState })")
    check('stall 복구 후 같은 곡을 복원 위치에서 계속 재생', (not st['paused']) and st['id'] == seed['t0'] and pos0 - 1.5 <= st['ct'] <= pos0 + 8, (pos0, st))

    # error → 위치 복원 재시도
    pg.evaluate("() => { window.__ch.audio.currentTime = 40; }")
    pg.wait_for_function("() => window.__ch.audio.currentTime >= 40.4", timeout=15000)
    pos1 = pg.evaluate("() => window.__ch.audio.currentTime")
    pg.evaluate("() => { window.__ch.audio.dispatchEvent(new Event('error')); }")
    pg.wait_for_timeout(2600)
    st = pg.evaluate("() => ({ paused: window.__ch.audio.paused, ct: window.__ch.audio.currentTime, id: window.__ch.S.trackId, rec: window.__ch.debug().recoveries })")
    check('error 후 같은 곡을 복원 위치에서 재시도', (not st['paused']) and st['id'] == seed['t0'] and pos1 - 1.5 <= st['ct'] <= pos1 + 8, (pos1, st))
    check('recoveries 누적(2)', st['rec'] >= 2, st)

    # 4회 실패 → 다음 곡으로 넘어감
    for _ in range(6):
        if pg.evaluate("() => window.__ch.S.trackId") != seed['t0']: break
        pg.evaluate("() => { window.__ch.audio.dispatchEvent(new Event('error')); }")
        pg.wait_for_timeout(400)
    pg.wait_for_timeout(1500)
    st = pg.evaluate("() => ({ id: window.__ch.S.trackId, paused: window.__ch.audio.paused, rs: window.__ch.audio.readyState })")
    check('복구 4회 초과 시 다음 곡으로 전환', st['id'] != seed['t0'], st)
    ctx.close()

    # ═══════════════════════════════════════════════════════════
    section('3. Wikimedia 429 → 실패 처리 안 함 · 4초 → 8초 지수 백오프 후 재시도 성공')
    ctx2, pg2, counts2 = new_page()
    info = pg2.evaluate("""() => {
        const ch = window.__ch; ch.S.autoOffline = false;
        const T = ch.D.tracks;
        ch.offline.urls = new Set(T.slice(2).map(t => t.url));   // 대기: T[0], T[1]
        return { a: T[0], b: T[1] };
    }""")
    pg2.unroute('https://upload.wikimedia.org/**')
    counts2.clear(); attempts = {'a': 0}
    def handler2(route):
        req = route.request; url = req.url; h = req.headers
        if ('range' in h) or (h.get('sec-fetch-dest') == 'audio'):
            route.continue_(); return
        if url == info['a']['url']:
            attempts['a'] += 1
            if attempts['a'] <= 2:
                route.fulfill(status=429, headers={'content-type': 'text/plain'}, body='Too Many Requests'); return
        route.fulfill(status=200, headers={'content-type': 'audio/mpeg', 'content-length': str(len(FAKE))}, body=FAKE)
    pg2.route('https://upload.wikimedia.org/**', handler2)
    pg2.wait_for_timeout(1500)  # init 자동 시작 타이머 통과
    pg2.evaluate("() => { window.__ch.S.autoOffline = true; window.__ch.startAutoDownload(true); }")
    pg2.wait_for_function("() => (window.__ch.offline.streak429 || 0) >= 1", timeout=8000)
    d = pg2.evaluate("() => ({ st: window.__ch.offline.streak429, cool: window.__ch.offline.cooldownUntil - Date.now(), lastErr: window.__ch.offline.lastError, fails: Array.from(window.__ch.offline.fails), running: window.__ch.offline.running })")
    check('429 1회차: 실패 목록에 넣지 않음', len(d['fails']) == 0, d)
    check('429 1회차: 약 4초 백오프', 2500 <= d['cool'] <= 5000, d)
    check('429 1회차: 상태에 429 안내', ('429' in (d['lastErr'] or '')) and d['running'], d)
    t0 = time.time()
    pg2.wait_for_function("() => (window.__ch.offline.streak429 || 0) >= 2", timeout=12000)
    dt = time.time() - t0
    d = pg2.evaluate("() => ({ st: window.__ch.offline.streak429, cool: window.__ch.offline.cooldownUntil - Date.now() })")
    check('429 2회차: 약 4초 뒤 재시도', 2.5 <= dt <= 7.0, round(dt, 2))
    check('429 2회차: 백오프 2배(약 8초)', 5000 <= d['cool'] <= 9500, d)
    t0 = time.time()
    pg2.wait_for_function("(u) => window.__ch.offline.urls.has(u)", arg=info['a']['url'], timeout=15000)
    dt2 = time.time() - t0
    check('429 2회차: 약 8초 뒤 재시도하여 성공', 5.5 <= dt2 <= 12.0, round(dt2, 2))
    d = pg2.evaluate("() => ({ st: window.__ch.offline.streak429 || 0, fails: Array.from(window.__ch.offline.fails) })")
    check('성공 후 429 streak 초기화 · 실패 0', d['st'] == 0 and len(d['fails']) == 0, d)
    pg2.wait_for_function("() => window.__ch.offline.urls.size >= 577 || !window.__ch.offline.running", timeout=8000)
    nl2 = pg2.evaluate("() => window.__netlog")
    check('429 중에도 동시 다운로드 최대 1곡', nl2['maxActive'] <= 1, nl2['maxActive'])
    check('429 백오프 시도 횟수 = 3 (429,429,성공)', attempts['a'] == 3, attempts)
    ctx2.close()

    check('치명적 콘솔/페이지 오류 없음', len([e for e in errs if 'pageerror' in e]) == 0, errs[:3])
    b.close()

print('\n================================')
print('PASSED %d · FAILED %d' % (passed, len(failed)))
for f in failed: print('  FAIL ' + f)
sys.exit(1 if failed else 0)
