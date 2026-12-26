#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Classic Hall v2 E2E — Playwright headless Chromium (mobile 390x844)
  · 홈(인기순·더 보기·정렬·칩·검색) · 작곡가 39인 · 재생 · 보관함(좋아요·모음집·오프라인)
  · 실제 원격 음원 재생 · MediaSession · 좋아요 · 모음집 생성/담기/순서/전용 재생/삭제
  · 수면 타이머 · 테마 · 새로고침 유지 · 오프라인 음원 캐시(Cache Storage) + SW Range 206 + 오프라인 재생
실행: LD_LIBRARY_PATH=/workspace/.tools/pwlibs/lib CH_APP_DIR=/workspace/work/classic-hall/app python3 tests/e2e.py [--shots <dir>]
"""
import functools
import http.server
import os
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get('CH_APP_DIR') or os.path.dirname(HERE)
SHOTS = None
for i, a in enumerate(sys.argv):
    if a == '--shots' and i + 1 < len(sys.argv):
        SHOTS = sys.argv[i + 1]
if SHOTS:
    os.makedirs(SHOTS, exist_ok=True)


def snap(pg, name):
    if not SHOTS:
        return
    pg.evaluate("() => { const t = document.getElementById('toast'); if (t) t.hidden = true; }")
    pg.wait_for_timeout(120)
    pg.screenshot(path=os.path.join(SHOTS, name))


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server(directory):
    handler = functools.partial(QuietHandler, directory=directory)
    httpd = socketserver.ThreadingTCPServer(('127.0.0.1', 0), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


class Checks:
    def __init__(self):
        self.passed = 0
        self.failed = []
        self.section_name = ''

    def section(self, name):
        self.section_name = name
        print('\n── ' + name)

    def ok(self, name, cond, detail=''):
        if cond:
            self.passed += 1
            print('  ✓ ' + name)
        else:
            self.failed.append('[%s] %s%s' % (self.section_name, name, (' — ' + str(detail)) if detail else ''))
            print('  ✗ ' + name + ((' — ' + str(detail)) if detail else ''))


def astate(pg):
    return pg.evaluate("""() => { const a = window.__ch.audio; const S = window.__ch.S; return {
        paused: a.paused, ended: a.ended, ct: a.currentTime, dur: a.duration, rs: a.readyState,
        src: a.currentSrc, rate: a.playbackRate, err: a.error ? a.error.code : null,
        trackId: S.trackId, qi: S.qi, qlen: S.queue.length, queue: S.queue, sleep: S.sleep,
        hasWa: !!window.__ch.wa.ctx, theme: S.theme, sort: S.sort, filter: S.filter, limit: S.limit,
        favs: Array.from(S.favs), pls: S.playlists, autoOff: S.autoOffline }; }""")


def main():
    httpd, port = start_server(ROOT)
    base = 'http://127.0.0.1:%d/index.html' % port
    c = Checks()
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
        pg = ctx.new_page()
        pg.on('console', lambda m: errors.append('console:' + m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append('pageerror:' + str(e)))

        # ── 1. 홈 로드 ──
        c.section('1. 홈 로드 (577곡 · 인기순)')
        pg.goto(base, wait_until='domcontentloaded')
        pg.wait_for_selector('#trackList .track-row')
        # 자동 오프라인 저장이 테스트 중 대용량 다운로드를 시작하지 않도록 즉시 일시정지
        c.ok('자동 오프라인 저장 기본 켜짐', pg.evaluate("() => window.__ch.S.autoOffline === true"))
        # 테스트 중 대용량 자동 다운로드가 시작되지 않도록 끄고 저장
        pg.evaluate("() => { window.__ch.S.autoOffline = false; localStorage.setItem('ch_autooffline_v1', 'false'); window.__ch.offline.paused = true; }")
        pg.wait_for_timeout(300)
        c.ok('타이틀', pg.title() == 'Classic Hall — 클래식 명곡', pg.title())
        c.ok('덱 카드 4개', pg.locator('.deck-card').count() == 4)
        c.ok('전체 곡 577', pg.evaluate("() => window.__ch.D.tracks.length") == 577, pg.evaluate("() => window.__ch.D.tracks.length"))
        c.ok('작곡가 39인', pg.evaluate("() => window.__ch.D.composers.length") == 39, pg.evaluate("() => window.__ch.D.composers.length"))
        c.ok('첫 화면 곡 목록 40개 (청크 렌더)', pg.locator('#trackList .track-row').count() == 40, pg.locator('#trackList .track-row').count())
        c.ok('더 보기 버튼 표시', pg.locator('#loadMore').is_visible())
        c.ok('기본 정렬 = 인기순', astate(pg)['sort'] == 'pop')
        c.ok('첫 곡 = 월광 소나타', '월광 소나타' in pg.locator('#trackList .track-row').first.inner_text(), pg.locator('#trackList .track-row').first.inner_text()[:40])
        c.ok('히어로 문구 577곡', '577곡' in pg.locator('#heroSub').inner_text())
        c.ok('필터 칩에 오프라인', pg.locator('.chip[data-chip="offline"]').count() == 1)
        c.ok('하단 내비 4개', pg.locator('.nav-btn').count() == 4)
        c.ok('미니 플레이어 초기 숨김', pg.locator('#miniPlayer').is_hidden())
        snap(pg, 'classic-hall-home-dark.png')

        # ── 2. 더 보기 · 정렬 · 필터 · 검색 ──
        c.section('2. 더 보기 · 정렬 · 필터 · 검색')
        pg.click('#loadMore'); pg.wait_for_timeout(150)
        c.ok('더 보기 → 80개', pg.locator('#trackList .track-row').count() == 80, pg.locator('#trackList .track-row').count())
        pg.click('.sort-pill[data-sort="short"]'); pg.wait_for_timeout(150)
        durs = pg.evaluate("() => window.__ch.visibleTracks().slice(0, 60).map(t => t.dur)")
        c.ok('짧은순 정렬 오름차순', durs == sorted(durs), durs[:5])
        pg.click('.sort-pill[data-sort="composer"]'); pg.wait_for_timeout(150)
        cids = pg.evaluate("() => window.__ch.visibleTracks().slice(0, 80).map(t => t.c)")
        c.ok('작곡가순 정렬 (바흐가 맨 위)', cids[0] == 'bach' and cids.count('bach') >= 30, cids[:6])
        pg.click('.sort-pill[data-sort="pop"]'); pg.wait_for_timeout(150)
        c.ok('인기순 복귀 시 첫 곡 월광', '월광' in pg.locator('#trackList .track-row').first.inner_text())
        pg.click('.chip[data-chip="sleep"]'); pg.wait_for_timeout(150)
        n_sleep = pg.evaluate("() => window.__ch.visibleTracks().length")
        c.ok('수면 칩 필터', n_sleep > 20 and n_sleep < 577, n_sleep)
        pg.click('.chip[data-chip="piano"]'); pg.wait_for_timeout(150)
        n_piano = pg.evaluate("() => window.__ch.visibleTracks().length")
        c.ok('피아노 칩 필터', 0 < n_piano < 577, n_piano)
        pg.click('.chip[data-chip="all"]'); pg.wait_for_timeout(100)
        pg.fill('#searchInput', '쇼팽'); pg.wait_for_timeout(200)
        n_search = pg.evaluate("() => window.__ch.visibleTracks().length")
        c.ok('검색 "쇼팽" 결과', n_search > 30, n_search)
        c.ok('검색 결과 전부 쇼팽', pg.evaluate("() => window.__ch.visibleTracks().every(t => t.c === 'chopin')"))
        pg.click('#searchClear'); pg.wait_for_timeout(150)
        c.ok('검색 초기화', pg.evaluate("() => window.__ch.visibleTracks().length") == 577)

        # ── 3. 재생 (실제 원격 음원) ──
        c.section('3. 재생 · MediaSession')
        pg.locator('#trackList .track-row .track-main').first.click()
        pg.wait_for_function("() => !window.__ch.audio.paused && window.__ch.audio.readyState >= 2", timeout=25000)
        pg.wait_for_timeout(1200)
        st = astate(pg)
        c.ok('재생 중 · 시간 진행', (not st['paused']) and st['ct'] > 0.3, (st['paused'], round(st['ct'], 2), st['rs']))
        c.ok('일반 재생은 WebAudio 미사용(MediaSession 알림 호환)', st['hasWa'] is False)
        c.ok('미니 플레이어 표시', pg.locator('#miniPlayer').is_visible())
        ms = pg.evaluate("() => { const md = navigator.mediaSession.metadata; return md ? {t: md.title, a: md.artist, art: md.artwork.length} : null; }")
        c.ok('MediaSession 메타데이터', ms and ms['t'] and ms['a'] and ms['art'] >= 2, ms)
        c.ok('대기열 = 577곡 전체', st['qlen'] == 577, st['qlen'])
        snap(pg, 'classic-hall-home-playing-dark.png')
        # 재생 화면
        pg.locator('.nav-btn[data-tab="now"]').click(); pg.wait_for_timeout(300)
        c.ok('재생 화면 표시', pg.locator('#nowPlayer').is_visible())
        c.ok('재생 화면 제목', len(pg.locator('#nowTitle').inner_text()) > 0)
        snap(pg, 'classic-hall-now-dark.png')

        # ── 4. 좋아요 ──
        c.section('4. 좋아요 · 좋아요한 곡 전용 재생')
        pg.locator('.nav-btn[data-tab="home"]').click(); pg.wait_for_timeout(200)
        pg.locator('#trackList .track-row .fav-btn').nth(1).click(); pg.wait_for_timeout(100)
        pg.locator('#trackList .track-row .fav-btn').nth(2).click(); pg.wait_for_timeout(100)
        c.ok('좋아요 2곡', len(astate(pg)['favs']) == 2, astate(pg)['favs'])
        pg.locator('.nav-btn[data-tab="library"]').click(); pg.wait_for_timeout(300)
        c.ok('보관함 좋아요 목록 2개', pg.locator('#favList .track-row').count() == 2)
        pg.click('#favPlay'); pg.wait_for_timeout(400)
        st = astate(pg)
        c.ok('좋아요 전체 재생 → 대기열 2곡', st['qlen'] == 2 and set(st['queue']) == set(st['favs']), st['queue'])
        pg.click('#favShuffle'); pg.wait_for_timeout(300)
        c.ok('좋아요 셔플 재생', set(astate(pg)['queue']) == set(astate(pg)['favs']) and astate(pg)['qlen'] == 2)

        # ── 5. 모음집 ──
        c.section('5. 나만의 모음집 (담기 · 순서 · 전용 재생 · 삭제)')
        pg.locator('.nav-btn[data-tab="home"]').click(); pg.wait_for_timeout(200)
        pg.locator('#trackList .track-row .add-btn').first.click(); pg.wait_for_timeout(200)
        c.ok('담기 시트 열림', pg.locator('#addTrackSheet').is_visible())
        pg.fill('#quickPlInput', 'CPA 집중'); pg.click('#quickPlBtn'); pg.wait_for_timeout(250)
        c.ok('인라인 새 모음집 생성 + 담김', pg.evaluate("() => window.__ch.S.playlists.length === 1 && window.__ch.S.playlists[0].ids.length === 1"), pg.evaluate("() => window.__ch.S.playlists"))
        c.ok('시트에 체크 표시', pg.locator('#addTrackList .add-row.is-in').count() == 1)
        pg.click('#addSheetClose'); pg.wait_for_timeout(200)
        pg.locator('#trackList .track-row .add-btn').nth(3).click(); pg.wait_for_timeout(250)
        pg.locator('#addTrackList .add-row[data-addpl]').first.click(); pg.wait_for_timeout(150)
        pg.click('#addSheetClose'); pg.wait_for_timeout(150)
        c.ok('모음집 2곡', pg.evaluate("() => window.__ch.S.playlists[0].ids.length") == 2)
        pg.locator('.nav-btn[data-tab="library"]').click(); pg.wait_for_timeout(200)
        pg.locator('#libSeg .seg-btn[data-lib="pl"]').click(); pg.wait_for_timeout(200)
        c.ok('모음집 카드 1개', pg.locator('#playlistCards .pl-card').count() == 1)
        snap(pg, 'classic-hall-library-pl-dark.png')
        pg.locator('#playlistCards .pl-card-main').first.click(); pg.wait_for_timeout(250)
        c.ok('모음집 상세 열림', pg.locator('#playlistDetail').is_visible() and pg.locator('#playlistDetail .track-row').count() == 2)
        order_before = pg.evaluate("() => window.__ch.S.playlists[0].ids.slice()")
        pg.locator('#playlistDetail .track-row [data-action="plDown"]').first.click(); pg.wait_for_timeout(200)
        order_after = pg.evaluate("() => window.__ch.S.playlists[0].ids.slice()")
        c.ok('순서 바꾸기 (아래로)', order_after == [order_before[1], order_before[0]], (order_before, order_after))
        pg.locator('#playlistDetail .track-row [data-action="plUp"]').nth(1).click(); pg.wait_for_timeout(200)
        c.ok('순서 되돌리기 (위로)', pg.evaluate("() => window.__ch.S.playlists[0].ids.slice()") == order_before)
        pg.locator('#playlistDetail [data-action="plPlay"]').first.click(); pg.wait_for_timeout(400)
        st = astate(pg)
        c.ok('모음집 전체 재생 → 대기열 = 모음집 곡만', st['qlen'] == 2 and st['queue'] == order_before, (st['qlen'], st['queue'], order_before))
        pg.locator('#playlistDetail [data-action="plShuffle"]').click(); pg.wait_for_timeout(300)
        c.ok('모음집 셔플 재생 → 곡 집합 동일', set(astate(pg)['queue']) == set(order_before))
        # 끝에서 자동 다음곡은 모음집 안에서만 순환하는지 (repeat off → 마지막 곡 ended 시 정지)
        pg.evaluate("() => { const a = window.__ch.audio; a.currentTime = Math.max(0, (a.duration || 1) - 0.3); }")
        pg.wait_for_timeout(1500)
        st2 = astate(pg)
        c.ok('모음집 1곡 끝 → 다음 곡도 모음집 안', st2['trackId'] in order_before and st2['qlen'] == 2, st2['trackId'])
        # 이름 바꾸기
        pg.locator('#playlistDetail [data-action="plRename"]').click(); pg.wait_for_timeout(200)
        pg.fill('#plNameInput', '밤 공부'); pg.click('#plNameSave'); pg.wait_for_timeout(200)
        c.ok('모음집 이름 바꾸기', pg.locator('.pl-title').inner_text() == '밤 공부', pg.locator('.pl-title').inner_text())
        snap(pg, 'classic-hall-playlist-detail-dark.png')
        # 삭제 (2번 탭)
        pg.locator('#playlistDetail [data-action="plDeleteArmed"]').click(); pg.wait_for_timeout(100)
        c.ok('삭제 1차 탭 후 유지', pg.evaluate("() => window.__ch.S.playlists.length") == 1)
        pg.locator('#playlistDetail [data-action="plDeleteArmed"]').click(); pg.wait_for_timeout(250)
        c.ok('삭제 2차 탭 → 모음집 삭제', pg.evaluate("() => window.__ch.S.playlists.length") == 0)

        # ── 6. 수면 타이머 · 테마 ──
        c.section('6. 수면 타이머 · 테마')
        pg.evaluate("() => window.__ch.setSleep('15')"); pg.wait_for_timeout(200)
        st = astate(pg)
        c.ok('수면 타이머 15분 설정', st['sleep']['mode'] == 'min' and st['sleep']['endsAt'] > 0)
        c.ok('타이머 중에는 WebAudio 페이드 경로 사용', st['hasWa'] is True)
        pg.evaluate("() => window.__ch.setSleep('off')"); pg.wait_for_timeout(100)
        c.ok('수면 타이머 끄기', astate(pg)['sleep']['mode'] is None)
        pg.click('#themeBtn'); pg.wait_for_timeout(200)
        c.ok('세피아 테마', pg.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'sepia')
        c.ok('테마 저장', pg.evaluate("() => localStorage.getItem('ch_theme_v1')") == 'sepia')
        pg.locator('.nav-btn[data-tab="home"]').click(); pg.wait_for_timeout(250)
        snap(pg, 'classic-hall-home-sepia.png')
        pg.locator('.nav-btn[data-tab="composers"]').click(); pg.wait_for_timeout(350)
        c.ok('작곡가 섹션 4개', pg.locator('#eraSections .era-section').count() == 4)
        c.ok('작곡가 카드 39개', pg.locator('#composerIndex .composer-card').count() == 39, pg.locator('#composerIndex .composer-card').count())
        snap(pg, 'classic-hall-composers-sepia.png')
        pg.locator('.composer-card[data-composer="bach"]').click(); pg.wait_for_timeout(300)
        c.ok('바흐 상세 66곡', pg.locator('#composerDetail .track-row').count() == 66, pg.locator('#composerDetail .track-row').count())
        snap(pg, 'classic-hall-composer-bach-sepia.png')
        pg.click('#themeBtn'); pg.wait_for_timeout(150)
        c.ok('다크로 복귀', pg.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'night')
        pg.locator('#composerDetail .composer-back').click(); pg.wait_for_timeout(200)

        # ── 7. 새로고침 유지 ──
        c.section('7. 새로고침 유지')
        pg.reload(wait_until='domcontentloaded'); pg.wait_for_timeout(700)
        pg.evaluate("() => { location.hash = '#home'; }"); pg.wait_for_selector('#trackList .track-row')
        st = astate(pg)
        c.ok('좋아요 유지 (2곡)', len(st['favs']) == 2, st['favs'])
        c.ok('마지막 곡 복원', bool(st['trackId']))
        pg.evaluate("() => { window.__ch.offline.paused = true; }")

        # ── 8. 오프라인 음원 캐시 + SW Range + 오프라인 재생 ──
        c.section('8. 오프라인 음원 캐시 · Range 206 · 오프라인 재생')
        pg.evaluate("() => navigator.serviceWorker.ready")
        pg.wait_for_timeout(500)
        # SW가 페이지를 제어할 때까지 새로고침
        if not pg.evaluate("() => !!navigator.serviceWorker.controller"):
            pg.reload(wait_until='domcontentloaded'); pg.wait_for_timeout(600)
            pg.evaluate("() => { location.hash = '#home'; }"); pg.wait_for_selector('#trackList .track-row')
            pg.wait_for_timeout(400)
        c.ok('SW가 페이지 제어 중', pg.evaluate("() => !!navigator.serviceWorker.controller"))
        off = pg.evaluate("""async () => {
            const ch = window.__ch; ch.offline.paused = true;
            const t = ch.D.tracks.slice().sort((a,b)=>a.dur-b.dur)[0];
            await ch.cacheTrack(t);
            const cache = await caches.open('classic-hall-audio-v1');
            const keys = await cache.keys();
            return { id: t.id, url: t.url, ko: t.ko, keys: keys.length, has: keys.some(k => k.url === t.url) };
        }""")
        c.ok('Cache Storage 저장됨 (classic-hall-audio-v1)', off['has'] and off['keys'] >= 1, off)
        pg.evaluate("async (id) => { const ch = window.__ch; ch.loadTrack(id, {autoplay:false}); ch.paintOfflineUI(); }", off['id'])
        pg.wait_for_timeout(300)
        c.ok('재생 화면 저장됨 표시', pg.locator('#offlineLabel').inner_text() == '저장됨', pg.locator('#offlineLabel').inner_text())
        pg.locator('.nav-btn[data-tab="library"]').click(); pg.wait_for_timeout(300)
        c.ok('보관함 오프라인 카드 저장 카운트 표시', ('/ 577곡' in pg.locator('#offlineSub').inner_text()) and ('저장됨' in pg.locator('#offlineSub').inner_text()), pg.locator('#offlineSub').inner_text())
        snap(pg, 'classic-hall-library-offline-dark.png')
        # 오프라인 전환 후 새로고침 → 셸은 SW 캐시로
        pg.evaluate("() => { location.hash = '#home'; }"); pg.wait_for_timeout(250)
        ctx.set_offline(True)
        pg.reload(wait_until='domcontentloaded'); pg.wait_for_selector('#trackList .track-row', timeout=15000)
        c.ok('오프라인 새로고침: 577곡 로드', pg.evaluate("() => window.__ch.D.tracks.length") == 577)
        pg.evaluate("() => { window.__ch.offline.paused = true; }")
        # Range 요청 206 확인
        rg = pg.evaluate("""async (url) => {
            const r = await fetch(url, { headers: { Range: 'bytes=100-299' } });
            const b = await r.arrayBuffer();
            return { status: r.status, cr: r.headers.get('content-range'), len: b.byteLength, ct: r.headers.get('content-type'), ar: r.headers.get('accept-ranges') };
        }""", off['url'])
        c.ok('SW Range 요청 → 206 Partial Content', rg['status'] == 206 and rg['len'] == 200 and 'bytes 100-299/' in (rg['cr'] or ''), rg)
        rg2 = pg.evaluate("""async (url) => { const r = await fetch(url); return { status: r.status, len: (await r.arrayBuffer()).byteLength }; }""", off['url'])
        c.ok('SW 전체 요청 → 200 전체 바이트', rg2['status'] == 200 and rg2['len'] > 20000, rg2)
        # 오프라인 재생
        pg.evaluate("async (id) => { const ch = window.__ch; ch.loadTrack(id, {autoplay:false}); }", off['id'])
        pg.wait_for_timeout(300)
        pg.evaluate("() => window.__ch.audio.play()")
        pg.wait_for_function("() => !window.__ch.audio.paused && window.__ch.audio.readyState >= 2 && window.__ch.audio.currentTime > 0.2", timeout=15000)
        st = astate(pg)
        c.ok('오프라인 상태에서 재생 진행', (not st['paused']) and st['ct'] > 0.2, round(st['ct'], 2))
        # 시크(오프라인 Range 탐색)
        pg.evaluate("() => { const a = window.__ch.audio; a.currentTime = Math.min(10, (a.duration||5) - 1); }")
        pg.wait_for_timeout(800)
        st = astate(pg)
        c.ok('오프라인 시크(탐색) 동작', st['ct'] > 3, round(st['ct'], 2))
        ctx.set_offline(False)
        pg.wait_for_timeout(200)
        # 비우기
        pg.evaluate("() => window.__ch.clearOfflineCache()"); pg.wait_for_timeout(400)
        c.ok('저장 비우기 → 0곡', pg.evaluate("async () => { const c = await caches.open('classic-hall-audio-v1'); return (await c.keys()).length; }") == 0)

        # ── 9. 콘솔 에러 ──
        c.section('9. 콘솔')
        hard = [e for e in errors if '429' not in e]
        c.ok('콘솔 에러 없음 (외부 429 제외)', len(hard) == 0, hard[:5])
        c.ok('콘솔 429는 외부 레이트리밋뿐', all('429' in e for e in errors), len(errors))
        browser.close()

    print('\n================================')
    print('PASSED %d · FAILED %d' % (c.passed, len(c.failed)))
    for f in c.failed:
        print('  FAIL ' + f)
    sys.exit(1 if c.failed else 0)


if __name__ == '__main__':
    main()
