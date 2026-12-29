import pathlib,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
HTML=(ROOT/'static/index.html').read_text(); JS=(ROOT/'static/app.js').read_text(); CSS=(ROOT/'static/style.css').read_text()
class Test1169(unittest.TestCase):
 def test_open_button_not_covered(self):
  self.assertIn('id="composer-input-wrap"',HTML); self.assertIn('id="editor-open-btn"',HTML)
  self.assertIn('aria-label="전체 편집기 열기"',HTML)
  self.assertIn('#editor-open-btn{position:absolute;top:5px;right:5px;z-index:6',CSS)
  self.assertIn('padding-right:52px!important',CSS)
 def test_card_head_tools(self):
  for m in ('id="full-editor"','실행 취소','다시 실행','메시지 안내','id="editor-collapse"','접기','id="editor-clear"','지우기'):
   self.assertIn(m,HTML)
  for tool in ('attach','ai','plus','list','table','link','code','formula','emoji'):
   self.assertIn(f'data-editor-tool="{tool}"',HTML)
  for label in ('첨부','인공지능','더하기','목록','표','링크','코드','수식','이모지','보내기'):
   self.assertIn(label,HTML)
  self.assertIn('#full-editor{position:fixed',CSS); self.assertIn('border-radius:8px!important',CSS)
  self.assertIn('#full-editor-tools{display:flex;flex-direction:row;flex-wrap:nowrap',CSS)
  self.assertIn('html[data-theme="dark"] #full-editor{background:#212121',CSS)
  self.assertIn('html[data-theme="light"] #full-editor{background:#FFFFFF',CSS)
 def test_editor_js(self):
  for m in ('openFullEditor','closeFullEditor','editorInsert','editor-send','requestSubmit','insertAtCursor'):
   self.assertIn(m,JS)
  self.assertIn('!$("full-editor").hidden ? $("editor-input")',JS)
if __name__=='__main__': unittest.main()
