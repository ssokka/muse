import re, unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
HTML=(ROOT/'static/index.html').read_text(encoding='utf-8')
class DivBalance1166(unittest.TestCase):
    def test_div_counts_match(self):
        self.assertEqual(len(re.findall(r'<div\b',HTML)),len(re.findall(r'</div>',HTML)))
    def test_room_closed_after_emoji_panel(self):
        panel=HTML.index('id="emoji-panel"')
        after=HTML[panel:]
        self.assertIn('</div>\n</div>',after)
        self.assertLess(after.index('</div>\n</div>'),after.index('id="ai-manage-dialog"'))
if __name__=='__main__': unittest.main()
