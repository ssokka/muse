#!/usr/bin/env python3
"""Playwright 헤드리스 자동 화면·클릭 검증 (로컬 전용, center 상시 프로세스 없음).

사용법:
    python3 tests/ui_check.py            # 임시 서버·임시 계정으로 전체 점검
    python3 tests/ui_check.py --strict   # 미구현(SKIP) 항목도 실패로 처리 (0.4.1 이후)
    python3 tests/ui_check.py --base-url http://127.0.0.1:8080 --user owner --password ...

- Playwright/cryptography가 없으면 ai-room/.venv-ui 가상환경을 만들어 그 안에서
  설치·실행한다 (시스템에 설치하지 않음).
- 기본값은 임시 config/DB로 로컬 서버를 띄우므로 실제 데이터·비밀값을 건드리지
  않고, 스크린샷에도 임시 계정 화면만 담긴다.
- 점검: 데스크톱 1280px·모바일 390px 스크린샷, 로그인, 참여자 관리(설정 창)
  열기/취소(닫기)/저장, '+ 초대' 모달 탭 전환(있을 때), 전체 설정 창,
  @전체·개별 @멘션 자동완성, 새 버전 플로팅 배너(감지·닫기·새로고침),
  가로 스크롤 0, 모달이 화면 안에 있는지.
- 0.6.0: 버튼·입력칸·드롭다운·팝업 공통 스타일, 맨 위 채널 드롭다운 규격,
  크롬 기본 prompt/confirm/alert 없이 페이지 안 플로팅 창(채널 추가 취소/만들기·
  채널 삭제 취소/삭제), 참여자 설정과 방 전체 설정 분리도 점검한다.
- 아직 없는 기능('+ 초대' 모달, @전체)은 SKIP으로 보고한다. --strict면 실패다.
- 어머니뮤즈 검증 단계에서는 이 스크립트 실행 결과(PASS/FAIL/SKIP)를 필수로
  포함하고, FAIL 항목은 배포 전에 수정한다.
"""
import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RESULTS = []  # (상태, 이름, 상세)


def report(status, name, detail=""):
    RESULTS.append((status, name, detail))
    print(f"[{status}] {name}" + (f" — {detail}" if detail else ""), flush=True)


def bootstrap():
    """playwright가 없으면 .venv-ui를 만들어 그 파이썬으로 다시 실행한다."""
    try:
        import playwright  # noqa: F401
        import cryptography  # noqa: F401
        return
    except ImportError:
        pass
    if os.environ.get("AI_ROOM_UI_BOOTSTRAPPED") == "1":
        raise SystemExit("playwright/cryptography 설치 후에도 불러오지 못했습니다.")
    venv = ROOT / ".venv-ui"
    py = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not py.exists():
        subprocess.check_call([sys.executable, "-m", "venv", str(venv)])
    subprocess.check_call([str(py), "-m", "pip", "install", "-q",
                           "playwright", "-r", str(ROOT / "requirements.txt")])
    env = dict(os.environ, AI_ROOM_UI_BOOTSTRAPPED="1")
    raise SystemExit(subprocess.call([str(py), __file__, *sys.argv[1:]], env=env))


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_temp_server():
    """임시 config/DB로 app.py를 띄우고 (base_url, 프로세스)를 돌려준다."""
    sys.path.insert(0, str(ROOT))
    from app import hash_password
    tmp = tempfile.mkdtemp(prefix="ai-room-ui-")
    cfg = {"room_name": "UI 검증방", "typing_timeout_sec": 60, "participants": [
        {"id": "owner", "name": "주인", "role": "owner", "mention_name": "주인",
         "password_hash": hash_password("ui-check-pw")},
        {"id": "alpha", "name": "알파", "role": "ai", "kind": "bridge",
         "mention_name": "알파", "password_hash": hash_password("ui-check-pw")},
        {"id": "beta", "name": "베타", "role": "ai", "kind": "bridge",
         "mention_name": "베타", "password_hash": hash_password("ui-check-pw")},
    ]}
    cfg_path = Path(tmp) / "config.json"
    cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    port = free_port()
    env = dict(os.environ, AI_ROOM_SECRET="ui-check-only-secret")
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / "app.py"), "--host", "127.0.0.1",
         "--port", str(port), "--config", str(cfg_path),
         "--db", str(Path(tmp) / "db.sqlite")],
        cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            with urllib.request.urlopen(base + "/healthz", timeout=1) as r:
                if r.status == 200:
                    return base, proc
        except Exception:
            time.sleep(0.1)
    proc.terminate()
    raise SystemExit("임시 서버가 뜨지 않았습니다.")


def chrome_path():
    if os.environ.get("AI_ROOM_CHROME"):
        return os.environ["AI_ROOM_CHROME"]
    cache = Path.home() / ".cache" / "ms-playwright"
    hits = sorted(cache.glob("chromium*/chrome-linux*/chrome")) + \
        sorted(cache.glob("chromium*/chrome-linux*/headless_shell"))
    return str(hits[-1]) if hits else None


def launch(pw):
    exe = chrome_path()
    try:
        return pw.chromium.launch(executable_path=exe) if exe else pw.chromium.launch()
    except Exception:
        subprocess.check_call([sys.executable, "-m", "playwright",
                               "install", "chromium"])
        return pw.chromium.launch()


def no_h_scroll(page, label):
    w = page.evaluate("""() => ({inner: window.innerWidth,
        doc: document.documentElement.scrollWidth,
        body: document.body ? document.body.scrollWidth : 0})""")
    ok = max(w["doc"], w["body"]) <= w["inner"] + 1
    report("PASS" if ok else "FAIL", f"{label} 가로 스크롤 0",
           f"inner={w['inner']} doc={w['doc']} body={w['body']}")
    return ok


def dialog_inside(page, selector, label):
    box = page.locator(selector).bounding_box()
    vw = page.evaluate("() => window.innerWidth")
    ok = bool(box) and box["x"] >= -1 and box["x"] + box["width"] <= vw + 1
    report("PASS" if ok else "FAIL", f"{label} 모달 화면 안",
           f"x={box['x']:.0f} w={box['width']:.0f} vw={vw}" if box else "모달 없음")
    return ok


def check_viewport(browser, base, user, password, label, width, height, shots):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(10000)
    page.goto(base, wait_until="networkidle")
    page.screenshot(path=str(shots / f"{label}-login.png"))
    page.fill("#login-id", user)
    page.fill("#login-pw", password)
    page.click("#login-btn")
    try:
        page.wait_for_selector("#room:not([hidden])", timeout=5000)
        report("PASS", f"{label} 로그인")
    except Exception:
        report("FAIL", f"{label} 로그인", page.inner_text("#login-error"))
        page.close()
        return
    page.wait_for_timeout(500)
    page.screenshot(path=str(shots / f"{label}-room.png"))
    no_h_scroll(page, label)

    # 0.6.0 스타일 통일: 공통 클래스 + 맨 위 드롭다운이 상단 버튼과 같은 규격
    style = page.evaluate("""() => {
      const cs = (el) => { const c = getComputedStyle(el);
        return {h: el.getBoundingClientRect().height, r: c.borderRadius,
                cls: el.className}; };
      return {channel: cs(document.querySelector('#channel-select')),
              addBtn: cs(document.querySelector('#channel-add-btn')),
              sendInput: cs(document.querySelector('#send-input')),
              appearance: getComputedStyle(
                document.querySelector('#channel-select')).appearance};
    }""")
    ok = ("field select-field" in style["channel"]["cls"]
          and abs(style["channel"]["h"] - style["addBtn"]["h"]) <= 1
          and style["channel"]["r"] == style["addBtn"]["r"]
          and style["appearance"] == "none")
    report("PASS" if ok else "FAIL", f"{label} 맨 위 드롭다운·버튼 스타일 통일",
           str(style))

    # 0.6.0 플로팅 대화창: 채널 추가 취소 → 만들기 → 삭제 취소 → 삭제.
    # 크롬 기본 대화창이 뜨면(native dialog 이벤트) 실패로 기록한다.
    native = []
    page.on("dialog", lambda d: (native.append(d.type), d.dismiss()))
    if page.locator("#channel-add-btn:not([hidden])").count():
        page.click("#channel-add-btn")
        page.wait_for_selector("#floating-dialog[open]", timeout=5000)
        page.fill("#floating-input", "취소될 채널")
        page.click("#floating-cancel")  # 취소: 만들지 않음
        page.wait_for_timeout(300)
        names = page.locator("#channel-select option").all_inner_texts()
        report("PASS" if not any("취소될" in n for n in names) else "FAIL",
               f"{label} 플로팅 채널 추가 취소", ", ".join(names))
        page.click("#channel-add-btn")
        page.wait_for_selector("#floating-dialog[open]", timeout=5000)
        page.fill("#floating-input", "점검 채널")
        page.click("#floating-confirm")  # 만들기
        page.wait_for_timeout(700)
        names = page.locator("#channel-select option").all_inner_texts()
        report("PASS" if any("점검 채널" in n for n in names) else "FAIL",
               f"{label} 플로팅 채널 추가 만들기", ", ".join(names))
        page.screenshot(path=str(shots / f"{label}-channel.png"))
        if page.locator("#channel-delete-btn:not([hidden])").count():
            page.click("#channel-delete-btn")
            page.wait_for_selector("#floating-dialog[open]", timeout=5000)
            page.keyboard.press("Escape")  # ESC도 취소와 같음: 삭제 안 됨
            page.wait_for_timeout(300)
            names = page.locator("#channel-select option").all_inner_texts()
            report("PASS" if any("점검 채널" in n for n in names) else "FAIL",
                   f"{label} 플로팅 채널 삭제 ESC 취소", ", ".join(names))
            page.click("#channel-delete-btn")
            page.wait_for_selector("#floating-dialog[open]", timeout=5000)
            page.click("#floating-confirm")  # 삭제
            page.wait_for_timeout(700)
            names = page.locator("#channel-select option").all_inner_texts()
            report("PASS" if not any("점검 채널" in n for n in names) else "FAIL",
                   f"{label} 플로팅 채널 삭제", ", ".join(names))
    report("PASS" if not native else "FAIL",
           f"{label} 크롬 기본 대화창 없음", ", ".join(native))

    # 전체 설정 창 + 참여자 관리 열기/저장/취소(닫기)
    page.click("#settings-btn")
    page.wait_for_selector("#settings-dialog[open]", timeout=5000)
    page.screenshot(path=str(shots / f"{label}-settings.png"))
    dialog_inside(page, "#settings-dialog", label)
    no_h_scroll(page, f"{label} 설정")
    # 0.6.0 설정 분리: 메인 설정은 방 전체 설정만(참여자·내 프로필 입력칸 없음)
    sep = page.evaluate("""() => ({
      settingsHasParticipant: !!document.querySelector(
        '#settings-dialog [id^="pf-"]'),
      roomName: document.querySelector('#room-setting-name').value,
      version: document.querySelector('#room-setting-version').value})""")
    report("PASS" if not sep["settingsHasParticipant"] and sep["roomName"]
           and sep["version"] else "FAIL",
           f"{label} 방 전체 설정 분리", str(sep))
    page.click("#settings-close")  # 취소/닫기
    page.wait_for_timeout(300)
    closed = page.evaluate("() => !document.querySelector('#settings-dialog').open")
    report("PASS" if closed else "FAIL", f"{label} 설정 창 닫기(취소)")

    # AI 관리 전용 화면(0.8.0 분리): 목록 선택/저장/닫기
    if page.locator("#ai-manage-btn:not([hidden])").count():
        page.click("#ai-manage-btn")
        page.wait_for_selector("#ai-manage-dialog[open]", timeout=5000)
        page.wait_for_timeout(500)
        has_invite = page.evaluate(
            "() => !!document.querySelector('#ai-manage-dialog #invite-existing-btn')")
        report("PASS" if has_invite else "FAIL", f"{label} AI 관리 분리·초대")
        items = page.locator("#admin-list .admin-item")
        if items.count():
            items.first.click()
            page.click("#pf-save")  # 값 변경 없이 저장 (임시 DB라 안전)
            page.wait_for_timeout(700)
            err = page.inner_text("#admin-error").strip()
            report("FAIL" if err else "PASS", f"{label} AI 설정 저장", err)
        else:
            report("FAIL", f"{label} AI 목록", "admin-item 없음")
        page.click("#ai-manage-close")
        page.wait_for_timeout(300)
    else:
        report("SKIP", f"{label} AI 관리", "주인 아님")

    # 0.9.0 답장·수정·삭제·검색·첨부 버튼
    page.fill("#send-input", "점검원본글")
    page.click("#send-btn")
    page.wait_for_timeout(800)
    own = page.locator(".msg-row.mine").last
    if own.count():
        own.locator(".msg-action-btn", has_text="답장").click()
        bar = page.inner_text("#reply-bar-text")
        page.fill("#send-input", "점검답장글")
        page.click("#send-btn")
        page.wait_for_timeout(800)
        quote = page.locator(".reply-quote").last.inner_text() \
            if page.locator(".reply-quote").count() else ""
        report("PASS" if "점검원본글" in bar and "점검원본글" in quote else "FAIL",
               f"{label} 0.9.0 답장 원문 표시", quote)
        own = page.locator(".msg-row.mine").last
        own.locator(".msg-action-btn", has_text="수정").click()
        page.fill("#send-input", "점검수정글")
        page.click("#send-btn")
        page.wait_for_timeout(800)
        edited = page.locator(".edited-mark").count() > 0
        body_ok = "점검수정글" in page.inner_text("#messages")
        report("PASS" if edited and body_ok else "FAIL",
               f"{label} 0.9.0 자기 메시지 수정+표시")
        page.fill("#search-input", "점검수정")
        page.click("#search-btn")
        page.wait_for_timeout(700)
        found = page.locator("#search-results .search-result").count()
        report("PASS" if found >= 1 else "FAIL",
               f"{label} 0.9.0 FTS5 검색", f"결과 {found}건")
        if page.locator("#search-dialog[open]").count():
            page.click("#search-close")
            page.wait_for_timeout(300)
        own = page.locator(".msg-row.mine").last
        own.locator(".msg-action-btn", has_text="삭제").click()
        page.wait_for_selector("#floating-dialog[open]", timeout=5000)
        page.click("#floating-confirm")
        page.wait_for_timeout(800)
        deleted = "삭제된 메시지입니다." in page.inner_text("#messages")
        report("PASS" if deleted else "FAIL", f"{label} 0.9.0 자기 메시지 삭제")
    else:
        report("FAIL", f"{label} 0.9.0 메시지 액션", "내 메시지 없음")
    attach_ok = page.locator("#attach-btn").count() == 1 and \
        page.locator("#attach-input").count() == 1
    report("PASS" if attach_ok else "FAIL", f"{label} 0.9.0 파일 첨부 버튼")

    # 개별 @멘션 자동완성
    page.fill("#send-input", "@")
    page.wait_for_timeout(400)
    box = page.locator("#mention-box .mention-item")
    if box.count():
        page.screenshot(path=str(shots / f"{label}-mention.png"))
        box.first.click()
        val = page.input_value("#send-input")
        report("PASS" if val.startswith("@") and len(val) > 2 else "FAIL",
               f"{label} 개별 @멘션 자동완성", val)
    else:
        report("FAIL", f"{label} 개별 @멘션 자동완성", "자동완성 항목 없음")

    # @전체 자동완성 (0.4.1 기능: 없으면 SKIP)
    page.fill("#send-input", "@전체")
    page.wait_for_timeout(400)
    texts = page.locator("#mention-box .mention-item").all_inner_texts()
    if any("전체" in t for t in texts):
        report("PASS", f"{label} @전체 자동완성", ", ".join(texts))
    else:
        report("SKIP", f"{label} @전체 자동완성", "아직 없음(0.4.1)")

    page.fill("#send-input", "")
    no_h_scroll(page, f"{label} 최종")
    # 새 버전 플로팅 배너 (0.4.3): 평소 숨김 → healthz 버전이 바뀌면 표시 → 닫기 → 새로고침
    banner = page.locator("#version-banner")
    if banner.count() == 0:
        report("FAIL", f"{label} 새 버전 배너", "#version-banner 없음")
    else:
        hidden0 = page.evaluate("() => document.querySelector('#version-banner').hidden")
        report("PASS" if hidden0 else "FAIL", f"{label} 새 버전 배너 평소 숨김")
        fake = {"version": "9.9.9", "changelog": "점검용 변경 내용"}
        page.route("**/healthz", lambda route: route.fulfill(
            status=200, content_type="application/json",
            body=json.dumps({"ok": True, **fake})))
        page.evaluate("() => window.aiRoomCheckVersion()")
        try:
            page.wait_for_selector("#version-banner:not([hidden])", timeout=5000)
            text = page.inner_text("#version-banner-text")
            ok = "9.9.9" in text and "점검용 변경 내용" in text
            report("PASS" if ok else "FAIL", f"{label} 새 버전 배너 표시", text)
        except Exception:
            report("FAIL", f"{label} 새 버전 배너 표시", "배너가 뜨지 않음")
        page.screenshot(path=str(shots / f"{label}-version-banner.png"))
        no_h_scroll(page, f"{label} 배너")
        page.click("#version-close-btn")  # 닫기: 배너만 숨김
        page.wait_for_timeout(300)
        closed = page.evaluate("() => document.querySelector('#version-banner').hidden")
        page.evaluate("() => window.aiRoomCheckVersion()")  # 같은 버전은 다시 안 뜸
        page.wait_for_timeout(300)
        still = page.evaluate("() => document.querySelector('#version-banner').hidden")
        report("PASS" if closed and still else "FAIL",
               f"{label} 새 버전 배너 닫기", f"닫힘={closed} 재표시없음={still}")
        fake["version"] = "9.9.10"  # 더 새 버전이면 다시 표시
        page.evaluate("() => window.aiRoomCheckVersion()")
        try:
            page.wait_for_selector("#version-banner:not([hidden])", timeout=5000)
            with page.expect_navigation(timeout=10000):
                page.click("#version-reload-btn")  # 새로고침: 페이지 다시 불러오기
            report("PASS", f"{label} 새 버전 배너 새로고침")
        except Exception as e:
            report("FAIL", f"{label} 새 버전 배너 새로고침", str(e).splitlines()[0][:120])
        page.unroute("**/healthz")

    page.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--strict", action="store_true", help="SKIP도 실패로 처리")
    ap.add_argument("--base-url", help="이미 떠 있는 서버 주소 (없으면 임시 서버)")
    ap.add_argument("--user", default="owner")
    ap.add_argument("--password", default="ui-check-pw")
    ap.add_argument("--shots", default=str(ROOT / "tests" / "screenshots"))
    args = ap.parse_args()
    bootstrap()
    shots = Path(args.shots)
    shots.mkdir(parents=True, exist_ok=True)
    proc = None
    base = args.base_url
    if not base:
        base, proc = start_temp_server()
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            browser = launch(pw)
            for label, w, h in (("desktop", 1280, 800), ("mobile", 390, 844)):
                try:
                    check_viewport(browser, base, args.user, args.password,
                                   label, w, h, shots)
                except Exception as e:  # 한 화면 실패가 나머지 점검을 막지 않게
                    report("FAIL", f"{label} 점검 중단",
                           str(e).splitlines()[0][:200])
            browser.close()
    finally:
        if proc:
            proc.terminate()
    fails = [r for r in RESULTS if r[0] == "FAIL"]
    skips = [r for r in RESULTS if r[0] == "SKIP"]
    print(f"\n결과: PASS {sum(1 for r in RESULTS if r[0]=='PASS')} · "
          f"FAIL {len(fails)} · SKIP {len(skips)} · 스크린샷 {shots}")
    if fails or (args.strict and skips):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

# 1.0.0 ui_check: 복구 코드·로그인 기록·기기·초대 링크·temperature·기억 범위·이어 대화 제한 요소 존재 확인은 test_100.py에서 정적 검사한다.

# 1.1.0 ui_check: 요약·템플릿·설치·사용량 그래프·백업/복원·오프라인 큐 요소 존재 확인은 test_110.py에서 정적 검사한다.
