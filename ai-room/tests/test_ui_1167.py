import pathlib,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
HTML=(ROOT/'static/index.html').read_text(); JS=(ROOT/'static/app.js').read_text(); CSS=(ROOT/'static/style.css').read_text()
class Test1167(unittest.TestCase):
 def test_pwa(self):
  self.assertIn('pwa-hint-close',HTML); self.assertIn('ai-room-pwa-hint-dismissed',JS); self.assertIn('8000',JS)
 def test_menu_scroll_tab(self):
  for m in ('contextmenu','pointerdown','show-actions'): self.assertIn(m,JS)
  self.assertIn('.msg-actions{position:absolute',CSS); self.assertIn('visibility:hidden',CSS)
  self.assertIn('#messages{padding-top:24px!important;scroll-padding-top:24px}',CSS)
  self.assertIn('.room-tab{height:40px',CSS); self.assertIn('border-radius:8px!important',CSS)
 def test_composer_theme_align_header(self):
  self.assertIn('updateComposerButtons',JS); self.assertIn('$("mic-btn").hidden = hasText',JS); self.assertIn('$("send-btn").hidden = !hasText',JS)
  for m in ('#0F0F0F','#766AC8','#8774E1','#F4F4F5','#E1FFC7','#3390EC'): self.assertIn(m,CSS)
  self.assertIn('.msg-row.mine .msg-meta{justify-content:flex-end',CSS)
  self.assertIn('.bubble{width:fit-content;max-width:min(520px,100%)',CSS)
  self.assertIn('#header-main .btn-ghost',CSS)
 def test_contact(self):
  self.assertIn('contact-head',HTML); self.assertIn('contact-country',HTML)
  for m in ('#contact-close{width:32px;height:32px','#contact-dialog .field{width:100%;min-width:0;height:44px','#contact-country{flex:0 0 88px','#contact-cancel,#contact-save{height:44px','overflow-x:hidden'): self.assertIn(m,CSS)
 def test_no_duplicate_composer_defs_1168(self):
  self.assertEqual(JS.count('function updateComposerButtons()'),1)
  self.assertEqual(JS.count('function autoGrowSend()'),1)
if __name__=='__main__': unittest.main()
