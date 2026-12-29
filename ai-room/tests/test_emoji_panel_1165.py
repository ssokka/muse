import unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
HTML=(ROOT/'static/index.html').read_text(encoding='utf-8')
JS=(ROOT/'static/app.js').read_text(encoding='utf-8')
CSS=(ROOT/'static/style.css').read_text(encoding='utf-8')
class EmojiPanel1165(unittest.TestCase):
    def test_panel_structure(self):
        for m in ('id="emoji-panel"','id="emoji-grid"','id="sticker-grid"','id="gif-grid"','id="emoji-search"','data-tab="sticker"','data-tab="gif"','data-cat="face"','data-mood="기쁨"','aria-expanded="false"'):
            self.assertIn(m,HTML)
    def test_panel_behavior(self):
        for m in ('renderEmojiPanel','positionEmojiPanel','closeEmojiPanel','sendSticker','sendGif','encodeGif','GIF89a','pointerdown','Escape','insertAtCursor'):
            self.assertIn(m,JS)
    def test_no_horizontal_overflow_css(self):
        self.assertIn('overflow-x:hidden!important',CSS)
        self.assertIn('grid-template-columns:repeat(8,minmax(0,1fr))',CSS)
        self.assertIn('#attach-btn,#emoji-btn,#mic-btn,#send-btn{width:44px!important;height:44px!important',CSS)
        self.assertIn('position:fixed!important',CSS)
if __name__=='__main__': unittest.main()
