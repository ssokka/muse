import unittest
from pathlib import Path
ROOT=Path(__file__).parent.parent
class T(unittest.TestCase):
    def test_ui(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text(); css=(ROOT/"static/style.css").read_text()
        self.assertNotIn("version-close-btn",html); self.assertNotIn("version-close-btn",js)
        self.assertIn("app-version",html); self.assertIn("프로젝트: ai-room",html)
        self.assertIn("AI 단톡방",html)
        self.assertIn("my-new-pw-confirm",html); self.assertIn("my-new-pw-eye",html)
        for x in ("gemini","gpt","claude","muse","keyring"): self.assertIn(x,js)
        self.assertIn("contextmenu",js); self.assertIn("showRemoveFloating",js)
        self.assertIn("side-divider",html); self.assertIn("status-divider",html)
        self.assertIn("dividerBehavior",js); self.assertIn("panel-divider",css)
        self.assertIn("participant-dialog",html); self.assertIn("participant-close",html)
        self.assertIn('VERSION = "1.1.57"',(ROOT/"app.py").read_text())
if __name__=="__main__": unittest.main()

class LoginTest(unittest.TestCase):
    def test_login(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertLess(html.index("participant-dialog"), html.index("/static/app.js"))
        self.assertIn("로그인 실패: ",js); self.assertIn("await enter()",js)
        self.assertIn("입장 중",js)

class DeleteAiTest(unittest.TestCase):
    def test_delete(self):
        app=(ROOT/"app.py").read_text(); js=(ROOT/"static/app.js").read_text(); html=(ROOT/"static/index.html").read_text()
        self.assertIn("def delete_participant",app); self.assertIn("owner_undeletable",app)
        self.assertIn("pf-delete",html); self.assertIn("이 AI 삭제",html); self.assertIn("pf-delete",js)

class UnreadTest(unittest.TestCase):
    def test_unread(self):
        app=(ROOT/"app.py").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("read_state",app); self.assertIn("def mark_read",app)
        self.assertIn("unread-total",js); self.assertIn("99+",js)

class PinTest(unittest.TestCase):
    def test_pin(self):
        app=(ROOT/"app.py").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("pinned_messages",app); self.assertIn("def set_pin",app); self.assertIn("def clear_pin",app)
        self.assertIn("pin-bar",js); self.assertIn("고정 해제",js)

class ReactionTest(unittest.TestCase):
    def test_reaction(self):
        app=(ROOT/"app.py").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("def toggle_reaction",app); self.assertIn("reactions",app)
        for e in ("👍","❤️","😂","🎉","👀"): self.assertIn(e,js)

class DraftTest(unittest.TestCase):
    def test_draft(self):
        js=(ROOT/"static/app.js").read_text()
        self.assertIn("airoom-draft-",js); self.assertIn("restoreDraft",js); self.assertIn("초안 저장됨",(ROOT/"static/index.html").read_text())

class HeaderTest(unittest.TestCase):
    def test_header(self):
        html=(ROOT/"static/index.html").read_text()
        for i in ("menu-btn","header-menu","search-toggle-btn","back-btn","channel-row"): self.assertIn(i,html)

class MsgUiTest(unittest.TestCase):
    def test_msg_ui(self):
        js=(ROOT/"static/app.js").read_text(); css=(ROOT/"static/style.css").read_text()
        self.assertIn("grouped",js); self.assertIn("show-actions",js); self.assertIn("touchstart",js)
        self.assertIn(".msg-row:hover .msg-actions",css)

class AiManage113Test(unittest.TestCase):
    def test_113(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("답변 자유도",html); self.assertNotIn("전달 토큰을 받아",js)
        self.assertIn("color-palette",html); self.assertIn("no-room",html)
        self.assertIn("rename_channel",(ROOT/"app.py").read_text())

class SendBoxTest(unittest.TestCase):
    def test_send_box(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn('<textarea id="send-input"',html); self.assertIn("shiftKey",js); self.assertIn("autoGrowSend",js)

class RoomListTest(unittest.TestCase):
    def test_room_list(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn('id="room-list"',html); self.assertIn("unread-badge",js); self.assertIn("participants-toggle",html)

class ModalTest(unittest.TestCase):
    def test_modal(self):
        css=(ROOT/"static/style.css").read_text(); html=(ROOT/"static/index.html").read_text()
        self.assertIn("100dvh",css); self.assertIn("tg-add.svg",html); self.assertIn("AI 추가",html)

class SearchModalTest(unittest.TestCase):
    def test_search_modal(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("검색 결과가 없어요",html); self.assertIn("search-input-modal",html); self.assertIn("mark",js)

class StatusLineTest(unittest.TestCase):
    def test_status_line(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn('id="typing-work"',html); self.assertIn("외 ${serverTyping.length - 1}명 입력 중",js)

class TemplateModalTest(unittest.TestCase):
    def test_template_modal(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("템플릿이 없어요",html); self.assertIn("새 템플릿",html); self.assertIn("setSelectionRange",js)

class SummaryCardTest(unittest.TestCase):
    def test_summary_card(self):
        js=(ROOT/"static/app.js").read_text()
        self.assertIn("renderSummaryCard",js); self.assertIn("summary-badge",js)

class AttachmentCardTest(unittest.TestCase):
    def test_attachment_card(self):
        js=(ROOT/"static/app.js").read_text()
        self.assertIn("attachment-card",js); self.assertIn("showImageLarge",js); self.assertIn("내용 보기",js)

class LoginCardTest(unittest.TestCase):
    def test_login_card(self):
        html=(ROOT/"static/index.html").read_text()
        self.assertIn("autofocus",html); self.assertIn('id="login-error" role="alert" hidden',html); self.assertIn("login-reset",html)

class EmptyStateTest(unittest.TestCase):
    def test_empty_states(self):
        html=(ROOT/"static/index.html").read_text()
        self.assertIn("아직 메시지가 없어요",html); self.assertIn("방이 없어요",html); self.assertIn("아직 AI가 없어요",html)

class ParticipantsThemeTest(unittest.TestCase):
    def test_participants_theme(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("participants-btn",html); self.assertIn("theme-btn",html); self.assertIn("airoom-theme",js)

class LogoutKoreanTest(unittest.TestCase):
    def test_logout_korean(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("logout-btn",html); self.assertIn("/api/logout",js)
        self.assertNotIn("골라 주세요",html)

class ButtonStyleTest(unittest.TestCase):
    def test_button_unify_official_icons(self):
        css=(ROOT/"static/style.css").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("border-radius:999px",css); self.assertIn("BRAND_ICONS",js)

class TelegramPolishTest(unittest.TestCase):
    def test_telegram_bubble(self):
        css=(ROOT/"static/style.css").read_text()
        self.assertIn("#2b5278",css)

class RoomMenuTest(unittest.TestCase):
    def test_room_menu_search(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertIn("room-search",html); self.assertIn("showRoomMenu",js); self.assertIn("방 삭제",js)

class LightThemeTest(unittest.TestCase):
    def test_light_whole(self):
        css=(ROOT/"static/style.css").read_text()
        self.assertIn('#sidebar',css.split('라이트 테마 전체')[1])

class StyleUnifyTest(unittest.TestCase):
    def test_style_unify(self):
        css=(ROOT/"static/style.css").read_text()
        self.assertIn("accent-color:#3390ec",css)
