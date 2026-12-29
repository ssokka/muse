"""0.6.0 UI/스타일 통일·설정 분리 정적 시험.

- 크롬 기본 prompt/confirm/alert 호출이 없고 페이지 안 플로팅 대화창을 쓴다.
- 버튼·입력칸·드롭다운·팝업이 공통 클래스(.btn/.field/.select-field/.modal)를 쓴다.
- 맨 위 채널 드롭다운도 공통 규격이다.
- 참여자 설정(관리·내 프로필)은 참여자 창에만, 메인 설정은 방 전체 설정만 있다.
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HTML = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
JS = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "static" / "style.css").read_text(encoding="utf-8")


def dialog_html(dialog_id):
    m = re.search(rf'<dialog id="{dialog_id}"[^>]*>(.*?)</dialog>', HTML, re.S)
    assert m, dialog_id
    return m.group(1)


class UiStyleTest(unittest.TestCase):
    def test_no_native_prompt_confirm_alert(self):
        self.assertIsNone(re.search(r"(?<![A-Za-z])(prompt|confirm|alert)\s*\(", JS))
        self.assertIn('id="floating-dialog"', HTML)
        for fn in ("floatingPrompt", "floatingConfirm", "floatingAlert"):
            self.assertIn(fn, JS)

    def test_unified_control_classes(self):
        for tag in re.findall(r"<button[^>]*>", HTML):
            self.assertIn("btn ", tag, tag)
        for tag in re.findall(r"<(?:input|textarea)[^>]*>", HTML):
            self.assertIn("field", tag, tag)
        for tag in re.findall(r"<select[^>]*>", HTML):
            self.assertIn("field select-field", tag, tag)
        for tag in re.findall(r"<dialog[^>]*>", HTML):
            self.assertIn("modal", tag, tag)
        # 동적으로 만드는 버튼도 공통 클래스
        for cls in ("btn btn-danger-outline cancel-btn", "btn btn-ghost mention-item",
                    "btn btn-secondary admin-item"):
            self.assertIn(cls, JS)

    def test_top_dropdown_unified(self):
        m = re.search(r'<select id="channel-select"[^>]*>', HTML)
        self.assertIn("field select-field", m.group(0))
        self.assertIn("header .select-field", CSS)
        self.assertIn(".select-field { appearance: none;", CSS)

    def test_settings_separation(self):
        # 0.8.0 분리: 메인 설정은 방 전체+내 계정, AI 관리는 전용 화면
        settings = dialog_html("settings-dialog")
        ai_manage = dialog_html("ai-manage-dialog")
        for marker in ('id="pf-',):
            self.assertNotIn(marker, settings)
        self.assertIn('id="room-setting-name"', settings)
        for marker in ('id="my-save"', 'id="my-account-save"', 'id="totp-confirm"'):
            self.assertIn(marker, settings)
        for marker in ('id="pf-save"', 'id="invite-existing-btn"',
                       'id="ai-manage-close"'):
            self.assertIn(marker, ai_manage)

    def test_version_100(self):
        self.assertIn('VERSION = "1.1.18"', (ROOT / "app.py").read_text(encoding="utf-8"))
        self.assertIn('APP_VERSION = "1.1.18"', JS)

    def test_090_ui_markers(self):
        # 답장·수정·삭제·검색·첨부(버튼+드래그) 화면 요소
        for marker in ('id="search-input"', 'id="search-btn"', 'id="attach-btn"',
                       'id="attach-input"', 'id="reply-bar"', 'id="search-dialog"'):
            self.assertIn(marker, HTML)
        for marker in ("startReply", "startEdit", "uploadFiles", "runSearch",
                       '"drop"', "reply-quote", "edited-mark"):
            self.assertIn(marker, JS)


if __name__ == "__main__":
    unittest.main()
