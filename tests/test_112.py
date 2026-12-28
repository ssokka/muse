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
        self.assertIn('VERSION = "1.1.3"',(ROOT/"app.py").read_text())
if __name__=="__main__": unittest.main()

class LoginTest(unittest.TestCase):
    def test_login(self):
        html=(ROOT/"static/index.html").read_text(); js=(ROOT/"static/app.js").read_text()
        self.assertLess(html.index("participant-dialog"), html.index("/static/app.js"))
        self.assertIn("로그인 실패: ",js); self.assertIn("await enter()",js)
        self.assertIn("입장 중",js)
