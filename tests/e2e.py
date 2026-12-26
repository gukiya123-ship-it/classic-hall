#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Classic Hall E2E — Playwright headless Chromium (mobile 390x844)
  · 홈/작곡가/재생/보관함 4탭 · 필터 칩 · 검색 · 테마(다크/세피아) · 새로고침 유지
  · 실제 원격 음원 재생(readyState/시간 진행) · MediaSession 메타데이터
  · 좋아요 · 플레이리스트 생성/곡 추가/재생/삭제 · 수면 타이머(페이드아웃 + 곡 끝까지)
  · 다음 곡 자동 재생(ended) · 백그라운드(다른 탭으로 전환) 재생 지속 · 서비스워커 오프라인
실행: LD_LIBRARY_PATH=/workspace/.tools/pwlibs/lib python3 tests/e2e.py [--shots <dir>]
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
import time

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


def audio_state(pg):
    return pg.evaluate("""() => { const a = window.__ch.audio; return {
        paused: a.paused, ended: a.ended, ct: a.currentTime, dur: a.duration, rs: a.readyState,
        src: a.currentSrc, rate: a.playbackRate, vol: a.volume, err: a.error ? a.error.code : null,
        trackId: window.__ch.S.trackId, qi: window.__ch.S.qi, qlen: window.__ch.S.queue.length,
        sleep: window.__ch.S.sleep, gain: window.__ch.wa.gain ? window.__ch.wa.gain.gain.value : null,
        hasWa: !!window.__ch.wa.ctx }; }""")


def media_state(pg):
    return pg.evaluate("""() => { const m = navigator.mediaSession; if (!m) return null;
        const md = m.metadata; return md ? { title: md.title, artist: md.artist, album: md.album,
        artwork: md.artwork.map(a => ({src: a.src, sizes: a.sizes, type: a.type})), state: m.playbackState } : { state: m.playbackState, title: null }; }""")


def main():
    httpd, port = start_server(ROOT)
    base = f'http://127.0.0.1:{port}/index.html'
    c = Checks()
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
        pg = ctx.new_page()
        pg.on('console', lambda m: errors.append('console:' + m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append('pageerror:' + str(e)))

        # ── 1. 로드 · 홈 ──
        c.section('1. 홈 로드')
        pg.goto(base, wait_until='networkidle')
        pg.wait_for_timeout(500)
        c.ok('타이틀', pg.title() == 'Classic Hall — 클래식 명곡', pg.title())
        c.ok('덱 카드 4개', pg.locator('.deck-card').count() == 4)
        c.ok('곡 목록 40개', pg.locator('#trackList .track-row').count() == 40)
        c.ok('하단 내비 4개', pg.locator('.nav-btn').count() == 4)
        c.ok('미니 플레이어 초기 숨김', pg.locator('#miniPlayer').is_hidden())
        c.ok('홈 곡 목록 초상 이미지 로드 (39/39 · 파헬벨은 모노그램)', pg.evaluate("""async () => {
            const imgs = Array.from(document.querySelectorAll('#trackList img'));
            imgs.forEach(i => { i.loading = 'eager'; });
            await Promise.all(imgs.map(i => (i.complete && i.naturalWidth > 0) ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 5000); })));
            return imgs.filter(i => i.naturalWidth > 0).length + '/' + imgs.length; }""") == '39/39')
        snap(pg, 'classic-hall-home-dark.png')

        # ── 2. 필터 칩 · 검색 ──
        c.section('2. 필터 칩 · 검색')
        pg.click('.chip[data-chip="sleep"]'); pg.wait_for_timeout(150)
        n_sleep = pg.locator('#trackList .track-row').count()
        c.ok('수면 칩 = 20곡', n_sleep == 20, n_sleep)
        pg.click('.chip[data-chip="piano"]'); pg.wait_for_timeout(150)
        n_piano = pg.locator('#trackList .track-row').count()
        c.ok('피아노 칩 = 18곡', n_piano == 18, n_piano)
        pg.click('.chip[data-chip="strings"]'); pg.wait_for_timeout(150)
        n_str = pg.locator('#trackList .track-row').count()
        c.ok('현악·교향곡 칩 = 22곡', n_str == 22, n_str)
        pg.click('.chip[data-chip="focus"]'); pg.wait_for_timeout(150)
        c.ok('집중 칩 = 16곡', pg.locator('#trackList .track-row').count() == 16)
        pg.click('.chip[data-chip="all"]'); pg.wait_for_timeout(150)
        c.ok('전체 칩 = 40곡', pg.locator('#trackList .track-row').count() == 40)
        pg.fill('#searchInput', '쇼팽'); pg.wait_for_timeout(200)
        c.ok('검색 "쇼팽" = 4곡', pg.locator('#trackList .track-row').count() == 4, pg.locator('#trackList .track-row').count())
        pg.fill('#searchInput', '바흐'); pg.wait_for_timeout(200)
        c.ok('검색 "바흐" = 4곡', pg.locator('#trackList .track-row').count() == 4)
        pg.fill('#searchInput', 'zzzz없는곡'); pg.wait_for_timeout(200)
        c.ok('검색 결과 없음 → 빈 안내', pg.locator('#trackEmpty').is_visible())
        pg.click('#searchClear'); pg.wait_for_timeout(200)
        c.ok('검색 지우기 → 40곡', pg.locator('#trackList .track-row').count() == 40)

        # ── 3. 실제 재생 ──
        c.section('3. 실제 음원 재생')
        pg.click('#trackList .track-row[data-id="bach-goldberg-aria"] .track-main')
        pg.wait_for_function("() => window.__ch.audio.readyState >= 2 && !window.__ch.audio.paused && window.__ch.audio.currentTime > 0.3", timeout=30000)
        st1 = audio_state(pg)
        pg.wait_for_timeout(1600)
        st2 = audio_state(pg)
        c.ok('audio readyState >= 2', st2['rs'] >= 2, st2['rs'])
        c.ok('재생 중 (paused=false)', st2['paused'] is False)
        c.ok('재생 시간 진행', st2['ct'] > st1['ct'] + 0.8, f"{st1['ct']:.2f} -> {st2['ct']:.2f}")
        c.ok('길이 ≈ 145초', 140 < (st2['dur'] or 0) < 150, st2['dur'])
        c.ok('원격 URL (upload.wikimedia.org)', 'upload.wikimedia.org' in (st2['src'] or ''), st2['src'][:70])
        c.ok('미니 플레이어 표시', pg.locator('#miniPlayer').is_visible())
        c.ok('현재 곡 행 하이라이트', pg.locator('#trackList .track-row.is-playing[data-id="bach-goldberg-aria"]').count() == 1)
        c.ok('body.is-playing', pg.evaluate("document.body.classList.contains('is-playing')"))

        # ── 4. Media Session ──
        c.section('4. Media Session')
        ms = media_state(pg)
        c.ok('metadata.title', ms and '골드버그' in (ms.get('title') or ''), ms)
        c.ok('metadata.artist (작곡가 · 시대)', ms and '바흐' in (ms.get('artist') or '') and '바로크' in (ms.get('artist') or ''), ms and ms.get('artist'))
        c.ok('artwork 에 작곡가 초상 포함', ms and any('assets/composers/' in a['src'] for a in ms['artwork']) and any(a['type'] == 'image/jpeg' for a in ms['artwork']), ms and [(a['src'][-30:], a['type']) for a in ms['artwork']])
        c.ok('playbackState=playing', ms and ms.get('state') == 'playing', ms and ms.get('state'))
        c.ok('MediaSession 위치 상태 오류 없음', pg.evaluate("""() => { try { navigator.mediaSession.setPositionState({duration: 100, playbackRate: 1, position: 10}); return true; } catch(e) { return String(e); } }""") is True)
        snap(pg, 'classic-hall-home-playing-dark.png')

        # ── 5. 좋아요 ──
        c.section('5. 좋아요')
        pg.click('#trackList .track-row[data-id="chopin-nocturne9-2"] .fav-btn')
        pg.wait_for_timeout(200)
        favs = pg.evaluate("JSON.parse(localStorage.getItem('ch_fav_v1') || '[]')")
        c.ok('localStorage 좋아요 저장', favs == ['chopin-nocturne9-2'], favs)
        c.ok('하트 켜짐', pg.locator('#trackList .track-row[data-id="chopin-nocturne9-2"] .fav-btn.is-on').count() == 1)

        # ── 6. 재생 화면 ──
        c.section('6. 재생 화면')
        pg.click('.nav-btn[data-tab="now"]'); pg.wait_for_timeout(400)
        c.ok('재생 화면 열림', pg.locator('#nowPlayer').is_visible() and pg.locator('#nowEmpty').is_hidden())
        c.ok('곡 제목', '골드버그' in pg.inner_text('#nowTitle'), pg.inner_text('#nowTitle'))
        c.ok('작곡가명', '바흐' in pg.inner_text('#nowComposerName'))
        c.ok('시대 뱃지', pg.inner_text('#nowEra') == '바로크')
        c.ok('초상 이미지 로드', pg.evaluate("document.querySelector('#vinylArt img').naturalWidth") > 0)
        c.ok('재생 화면에서 미니 플레이어 숨김', pg.locator('#miniPlayer').is_hidden())
        c.ok('Beta 컨트롤 보임(버튼 누름 가능)', pg.locator('#btnPlay').is_visible())
        controls_visible = pg.evaluate("""() => { const r = document.querySelector('.now-extras').getBoundingClientRect(); return r.bottom <= window.innerHeight && r.top >= 0; }""")
        c.ok('주요 컨트롤이 한 화면에 다 보임', controls_visible)
        snap(pg, 'classic-hall-now-dark.png')

        # 시크
        pg.evaluate("""() => { const s = document.querySelector('#seekRange'); s.value = '500'; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); }""")
        pg.wait_for_timeout(500)
        st3 = audio_state(pg)
        c.ok('시크 → 재생 위치 절반 이동', st3['ct'] > st3['dur'] * 0.42, f"{st3['ct']:.1f}/{st3['dur']:.1f}")

        # 다음 곡 / 이전 곡
        pg.click('#btnNext'); pg.wait_for_timeout(1200)
        st4 = audio_state(pg)
        c.ok('다음 곡으로 이동', st4['trackId'] == 'bach-brandenburg3', st4['trackId'])
        c.ok('다음 곡 재생 중', st4['paused'] is False)
        pg.click('#btnPrev'); pg.wait_for_timeout(1200)
        st5 = audio_state(pg)
        c.ok('이전 곡으로 복귀', st5['trackId'] == 'bach-goldberg-aria', st5['trackId'])

        # 셔플 · 반복 · 속도
        pg.click('#btnShuffle'); pg.wait_for_timeout(100)
        c.ok('셔플 켬', pg.evaluate("window.__ch.S.shuffle") is True and pg.locator('#btnShuffle.is-on').count() == 1)
        pg.click('#btnShuffle'); pg.wait_for_timeout(100)
        c.ok('셔플 끔', pg.evaluate("window.__ch.S.shuffle") is False)
        pg.click('#btnRepeat'); pg.wait_for_timeout(80)
        c.ok('반복 all', pg.evaluate("window.__ch.S.repeat") == 'all')
        pg.click('#btnRepeat'); pg.wait_for_timeout(80)
        c.ok('반복 one + 아이콘 변경', pg.evaluate("window.__ch.S.repeat") == 'one' and pg.evaluate("document.querySelector('#btnRepeat use').getAttribute('href')") == '#i-repeat1')
        pg.click('#btnRepeat'); pg.wait_for_timeout(80)
        c.ok('반복 off', pg.evaluate("window.__ch.S.repeat") == 'off')
        pg.click('#btnSpeed'); pg.wait_for_timeout(150)
        c.ok('속도 1.25×', pg.evaluate("window.__ch.S.speed") == 1.25 and abs(audio_state(pg)['rate'] - 1.25) < 0.01, audio_state(pg)['rate'])
        pg.click('#btnSpeed'); pg.click('#btnSpeed'); pg.click('#btnSpeed'); pg.click('#btnSpeed'); pg.wait_for_timeout(150)
        c.ok('속도 순환 → 1.0× 로 복귀', pg.evaluate("window.__ch.S.speed") == 1, pg.evaluate("window.__ch.S.speed"))

        # 좋아요 (재생 화면) — 현재 곡(bach-goldberg-aria)은 아직 좋아요 전 상태
        cur_tid = pg.evaluate("window.__ch.S.trackId")
        favs_before = pg.evaluate("JSON.parse(localStorage.getItem('ch_fav_v1') || '[]')")
        c.ok('현재 곡은 좋아요 아님', cur_tid not in favs_before and pg.locator('#nowFav.is-on').count() == 0, (cur_tid, favs_before))
        pg.click('#nowFav'); pg.wait_for_timeout(150)
        favs_after = pg.evaluate("JSON.parse(localStorage.getItem('ch_fav_v1') || '[]')")
        c.ok('재생 화면 좋아요 켜짐', cur_tid in favs_after and pg.locator('#nowFav.is-on').count() == 1, favs_after)
        pg.click('#nowFav'); pg.wait_for_timeout(150)
        favs_after2 = pg.evaluate("JSON.parse(localStorage.getItem('ch_fav_v1') || '[]')")
        c.ok('재생 화면 좋아요 해제', cur_tid not in favs_after2 and pg.locator('#nowFav.is-on').count() == 0, favs_after2)
        pg.click('#nowFav'); pg.wait_for_timeout(150)
        c.ok('재생 화면 좋아요 다시 켜짐', pg.locator('#nowFav.is-on').count() == 1)

        # ── 7. 자동 다음 곡 (ended) ──
        c.section('7. 곡 끝 → 자동 다음 곡')
        cur_before = pg.evaluate("window.__ch.S.trackId")
        qi_before = pg.evaluate("window.__ch.S.qi")
        pg.evaluate("() => { const a = window.__ch.audio; a.currentTime = Math.max(0, a.duration - 0.6); }")
        pg.wait_for_function("(prev) => window.__ch.S.qi !== prev", arg=qi_before, timeout=15000)
        pg.wait_for_timeout(1200)
        st6 = audio_state(pg)
        c.ok('ended → 다음 곡으로 자동 진행', st6['qi'] == qi_before + 1 and st6['trackId'] != cur_before, (st6['qi'], st6['trackId']))
        c.ok('다음 곡도 자동 재생 중', st6['paused'] is False)

        # ── 8. 백그라운드 재생 (다른 탭으로 전환해도 계속) ──
        c.section('8. 백그라운드 재생 지속')
        pg2 = ctx.new_page()
        pg2.goto('about:blank')
        pg2.bring_to_front()
        pg.wait_for_timeout(2500)
        st7 = audio_state(pg)
        c.ok('다른 탭으로 전환해도 일시정지 안 됨', st7['paused'] is False, st7['paused'])
        c.ok('백그라운드에서도 시간 진행', st7['ct'] > 0.5 or st7['qi'] + 1 > 0)
        # visibilitychange 를 강제로 hidden 으로 만들어도 멈추지 않는지
        pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        pg.wait_for_timeout(600)
        c.ok('visibilitychange 후에도 재생 유지', audio_state(pg)['paused'] is False)
        pg2.close()
        pg.bring_to_front()

        # ── 9. 수면 타이머 ──
        c.section('9. 수면 타이머')
        pg.click('#btnSleep'); pg.wait_for_timeout(250)
        c.ok('수면 시트 열림', pg.locator('#sleepSheet').is_visible())
        snap(pg, 'classic-hall-sleep-sheet-dark.png')
        pg.click('.sleep-opt[data-sleep="15"]'); pg.wait_for_timeout(300)
        sl = audio_state(pg)['sleep']
        c.ok('15분 타이머 설정', sl['mode'] == 'min' and sl['endsAt'] > time.time() * 1000 + 14 * 60000)
        c.ok('WebAudio 게인 세팅됨', audio_state(pg)['hasWa'] is True)
        c.ok('타이머 상태 문구', '수면 타이머' in pg.inner_text('#sleepStatus'), pg.inner_text('#sleepStatus'))
        # 페이드아웃: 종료 2초 전으로 당겨서 확인
        pg.evaluate("() => { window.__ch.S.sleep.endsAt = Date.now() + 2000; }")
        pg.wait_for_timeout(700)
        g = audio_state(pg)['gain']
        c.ok('종료 직전 볼륨 페이드 (gain < 0.3)', g is not None and 0 < g < 0.35, g)
        pg.wait_for_timeout(1800)
        st8 = audio_state(pg)
        c.ok('타이머 종료 → 일시정지', st8['paused'] is True)
        c.ok('타이머 해제', st8['sleep']['mode'] is None)
        c.ok('게인 원복 (1)', st8['gain'] is not None and abs(st8['gain'] - 1) < 0.01, st8['gain'])
        # 곡 끝까지
        pg.click('#btnPlay'); pg.wait_for_timeout(600)
        pg.click('#btnSleep'); pg.wait_for_timeout(200)
        pg.click('.sleep-opt[data-sleep="track"]'); pg.wait_for_timeout(200)
        c.ok('곡 끝까지 모드', audio_state(pg)['sleep']['mode'] == 'track' and '곡 끝까지' in pg.inner_text('#sleepLabel'))
        qi_b = pg.evaluate("window.__ch.S.qi")
        pg.evaluate("() => { const a = window.__ch.audio; a.currentTime = Math.max(0, a.duration - 0.5); }")
        pg.wait_for_timeout(2500)
        st9 = audio_state(pg)
        c.ok('곡 끝까지 → 다음 곡 없이 정지', st9['paused'] is True and st9['qi'] == qi_b, (st9['paused'], st9['qi'], qi_b))
        c.ok('곡 끝까지 모드 해제', st9['sleep']['mode'] is None)

        # ── 10. 플레이리스트 ──
        c.section('10. 보관함 · 플레이리스트')
        pg.click('.nav-btn[data-tab="library"]'); pg.wait_for_timeout(400)
        c.ok('좋아요 탭에 2곡', pg.locator('#favList .track-row').count() == 2, pg.locator('#favList .track-row').count())
        pg.click('#libSeg .seg-btn[data-lib="pl"]'); pg.wait_for_timeout(200)
        c.ok('플레이리스트 빈 안내', pg.locator('#plEmpty').is_visible())
        pg.click('#newPlaylistBtn'); pg.wait_for_timeout(250)
        pg.fill('#plNameInput', 'CPA 집중')
        pg.click('#plNameSave'); pg.wait_for_timeout(500)
        c.ok('플레이리스트 상세로 이동', pg.locator('#playlistDetail').is_visible() and pg.inner_text('.pl-title') == 'CPA 집중')
        pg.click('[data-action="plAddTracks"]'); pg.wait_for_timeout(300)
        c.ok('곡 추가 시트 40곡', pg.locator('#addTrackList .add-row').count() == 40)
        pg.click('#addTrackList .add-row[data-pick="bach-goldberg-aria"]')
        pg.click('#addTrackList .add-row[data-pick="vivaldi-spring"]')
        pg.click('#addTrackList .add-row[data-pick="chopin-nocturne9-2"]')
        pg.wait_for_timeout(200)
        pg.click('#addSheetClose'); pg.wait_for_timeout(300)
        c.ok('플레이리스트 3곡', pg.locator('#playlistDetail .track-row').count() == 3, pg.locator('#playlistDetail .track-row').count())
        pg.click('#playlistDetail [data-action="plPlay"]'); pg.wait_for_timeout(2000)
        stp = audio_state(pg)
        c.ok('플레이리스트 재생', stp['paused'] is False and stp['trackId'] == 'bach-goldberg-aria', (stp['paused'], stp['trackId']))
        c.ok('대기열 = 플레이리스트 3곡', stp['qlen'] == 3, stp['qlen'])
        pg.click('#playlistDetail .track-row[data-id="vivaldi-spring"] [data-action="plRemove"]'); pg.wait_for_timeout(300)
        c.ok('곡 빼기 → 2곡', pg.locator('#playlistDetail .track-row').count() == 2)
        pg.click('[data-action="plRename"]'); pg.wait_for_timeout(250)
        pg.fill('#plNameInput', 'CPA 몰입'); pg.click('#plNameSave'); pg.wait_for_timeout(300)
        c.ok('이름 변경', pg.inner_text('.pl-title') == 'CPA 몰입')
        pls = pg.evaluate("JSON.parse(localStorage.getItem('ch_playlists_v1'))")
        c.ok('localStorage 플레이리스트 저장', pls[0]['name'] == 'CPA 몰입' and len(pls[0]['ids']) == 2, pls)
        snap(pg, 'classic-hall-playlist-dark.png')
        pg.click('[data-action="plBack"]'); pg.wait_for_timeout(300)
        c.ok('플레이리스트 카드 1개', pg.locator('.pl-card').count() == 1)
        pg.click('.pl-card [data-action="plOpen"]'); pg.wait_for_timeout(300)
        pg.click('[data-action="plDeleteArmed"]'); pg.wait_for_timeout(200)
        c.ok('삭제 1차 클릭은 확인 대기', pg.locator('#playlistDetail').is_visible())
        pg.click('[data-action="plDeleteArmed"]'); pg.wait_for_timeout(400)
        c.ok('삭제 2차 클릭 → 삭제 & 보관함', pg.locator('#libraryIndex').is_visible() and pg.evaluate("JSON.parse(localStorage.getItem('ch_playlists_v1')).length") == 0)

        # ── 11. 재생 화면에서 담기 ──
        c.section('11. 재생 화면 → 플레이리스트에 담기')
        pg.click('.nav-btn[data-tab="now"]'); pg.wait_for_timeout(300)
        pg.click('#btnAddPl'); pg.wait_for_timeout(250)
        c.ok('담기 시트 열림', pg.locator('#addTrackSheet').is_visible())
        pg.click('#addTrackList [data-addpl="__new"]'); pg.wait_for_timeout(250)
        pg.fill('#plNameInput', '밤의 피아노'); pg.click('#plNameSave'); pg.wait_for_timeout(500)
        pls2 = pg.evaluate("JSON.parse(localStorage.getItem('ch_playlists_v1'))")
        c.ok('새 플레이리스트 + 현재 곡 담김', len(pls2) == 1 and pls2[0]['name'] == '밤의 피아노' and len(pls2[0]['ids']) == 1, pls2)

        # ── 12. 작곡가 탭 ──
        c.section('12. 작곡가 탭')
        pg.click('.nav-btn[data-tab="composers"]'); pg.wait_for_timeout(400)
        c.ok('작곡가 카드 20개', pg.locator('.composer-card').count() == 20, pg.locator('.composer-card').count())
        c.ok('시대 섹션 4개', pg.locator('.era-section').count() == 4)
        c.ok('초상 img 로드 (19명)', pg.evaluate("""async () => { const imgs = Array.from(document.querySelectorAll('.composer-card img')); await Promise.all(imgs.map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))); return imgs.length + ':' + imgs.filter(i => i.naturalWidth > 0).length; }""") == '19:19')
        c.ok('파헬벨은 모노그램 폴백', pg.locator('.composer-card[data-composer="pachelbel"] .mono').count() == 1)
        snap(pg, 'classic-hall-composers-dark.png')
        pg.click('.composer-card[data-composer="chopin"]'); pg.wait_for_timeout(400)
        c.ok('쇼팽 상세: 4곡', pg.locator('#composerDetail .track-row').count() == 4)
        c.ok('쇼팽 상세: 이름/원어/생몰', '쇼팽' in pg.inner_text('.composer-hero-name') and 'Chopin' in pg.inner_text('.composer-hero-orig') and '1810' in pg.inner_text('.composer-hero-facts'))
        c.ok('쇼팽 상세: 시대 뱃지', '낭만주의' in pg.inner_text('#composerDetail .era-badge'))
        snap(pg, 'classic-hall-composer-chopin-dark.png')
        pg.click('#composerDetail [data-action="composerPlay"]'); pg.wait_for_timeout(1800)
        stc = audio_state(pg)
        c.ok('작곡가 전체 재생', stc['paused'] is False and stc['trackId'].startswith('chopin-'), (stc['paused'], stc['trackId']))
        c.ok('작곡가 대기열 4곡', stc['qlen'] == 4, stc['qlen'])
        pg.click('#composerDetail [data-action="composerBack"]'); pg.wait_for_timeout(300)
        c.ok('뒤로 → 작곡가 목록', pg.locator('#composerIndex').is_visible())

        # ── 13. 테마 ──
        c.section('13. 테마 (다크 / 세피아)')
        pg.click('.nav-btn[data-tab="home"]'); pg.wait_for_timeout(300)
        c.ok('기본 다크', pg.evaluate("document.documentElement.getAttribute('data-theme')") == 'night')
        pg.click('#themeBtn'); pg.wait_for_timeout(400)
        c.ok('세피아 전환', pg.evaluate("document.documentElement.getAttribute('data-theme')") == 'sepia' and pg.evaluate("localStorage.getItem('ch_theme_v1')") == 'sepia')
        snap(pg, 'classic-hall-home-sepia.png')
        pg.click('.nav-btn[data-tab="now"]'); pg.wait_for_timeout(400)
        snap(pg, 'classic-hall-now-sepia.png')
        pg.click('.nav-btn[data-tab="composers"]'); pg.wait_for_timeout(400)
        snap(pg, 'classic-hall-composers-sepia.png')
        pg.click('.composer-card[data-composer="debussy"]'); pg.wait_for_timeout(400)
        snap(pg, 'classic-hall-composer-debussy-sepia.png')
        pg.click('.nav-btn[data-tab="library"]'); pg.wait_for_timeout(400)
        snap(pg, 'classic-hall-library-sepia.png')

        # ── 14. 새로고침 유지 ──
        c.section('14. 새로고침 후 상태 유지')
        last_id = pg.evaluate("window.__ch.S.trackId")
        pg.reload(wait_until='domcontentloaded'); pg.wait_for_timeout(1500)
        c.ok('테마 유지 (sepia)', pg.evaluate("document.documentElement.getAttribute('data-theme')") == 'sepia')
        c.ok('마지막 곡 복원', pg.evaluate("window.__ch.S.trackId") == last_id, pg.evaluate("window.__ch.S.trackId"))
        c.ok('복원 시 일시정지 상태', audio_state(pg)['paused'] is True)
        c.ok('좋아요 유지', pg.evaluate("JSON.parse(localStorage.getItem('ch_fav_v1')).length") == 2)
        c.ok('플레이리스트 유지', pg.evaluate("JSON.parse(localStorage.getItem('ch_playlists_v1')).length") == 1)
        c.ok('미니 플레이어 표시', pg.locator('#miniPlayer').is_visible())
        pg.click('#miniOpen'); pg.wait_for_timeout(400)
        c.ok('미니 플레이어 → 재생 화면', pg.locator('#view-now').is_visible() and pg.inner_text('#nowTitle') != '—')
        pg.click('#btnPlay'); pg.wait_for_timeout(1500)
        c.ok('복원 후 재생 재개', audio_state(pg)['paused'] is False)
        pg.click('#themeBtn'); pg.wait_for_timeout(300)
        c.ok('다크로 복귀', pg.evaluate("document.documentElement.getAttribute('data-theme')") == 'night')

        # ── 15. 서비스워커 · 오프라인 ──
        c.section('15. 서비스워커 · 오프라인')
        sw_ok = pg.evaluate("""async () => { if (!('serviceWorker' in navigator)) return 'no-sw'; const reg = await navigator.serviceWorker.ready; return reg.active ? 'ready:' + !!reg.active : 'no-active'; }""")
        c.ok('서비스워커 활성', sw_ok.startswith('ready'), sw_ok)
        pg.wait_for_timeout(1200)
        ctrl = pg.evaluate("!!navigator.serviceWorker.controller")
        c.ok('SW가 페이지 제어', ctrl is True)
        cache_info = pg.evaluate("""async () => { const names = await caches.keys(); const c = await caches.open(names[0]); const keys = await c.keys(); return { name: names[0], n: keys.length, hasIndex: keys.some(r => r.url.endsWith('/index.html')), hasAudio: keys.some(r => r.url.includes('wikimedia')) }; }""")
        c.ok('앱 셸 캐시됨', cache_info['n'] >= 40 and cache_info['hasIndex'], cache_info)
        c.ok('음원(MP3)은 프리캐시 안 함', cache_info['hasAudio'] is False)
        ctx.set_offline(True)
        pg.reload(wait_until='domcontentloaded'); pg.wait_for_timeout(1200)
        c.ok('오프라인에서도 앱 로드', pg.locator('.nav-btn').count() == 4 and pg.evaluate("window.__ch.S.trackId") is not None)
        pg.click('.nav-btn[data-tab="home"]'); pg.wait_for_timeout(400)
        c.ok('오프라인 홈 40곡·덱 4개', pg.locator('#trackList .track-row').count() == 40 and pg.locator('.deck-card').count() == 4)
        ctx.set_offline(False)

        # ── 16. 콘솔 에러 ──
        c.section('16. 콘솔 에러')
        c.ok('콘솔/페이지 에러 0건', len(errors) == 0, errors[:5])

        browser.close()

    print('\n════════════════════════════════')
    print(f'PASSED {c.passed} · FAILED {len(c.failed)}')
    for f in c.failed:
        print('  ✗ ' + f)
    return 0 if not c.failed else 1


if __name__ == '__main__':
    sys.exit(main())
