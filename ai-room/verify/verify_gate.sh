#!/bin/sh
set -e
cd "$(dirname "$0")/.."
python3 - <<'PY'
import pathlib
h=pathlib.Path('static/index.html').read_text()
bad=[c for c in '🌙📁🔖👤🔍👥📣' if c in h]
css=pathlib.Path('static/style.css').read_text()
js=pathlib.Path('static/app.js').read_text()
assert not bad, bad
assert '.contacts-add{border-radius:8px!important' in css
assert '#room-search,#contacts-search' in css
assert 'GPL v3' in pathlib.Path('static/ICONS.md').read_text()
# 1.1.65 이모지 패널
for m in ('id="emoji-panel"','id="sticker-grid"','id="gif-grid"','data-tab="gif"'):
    assert m in h, m
for m in ('renderEmojiPanel','positionEmojiPanel','sendSticker','sendGif','encodeGif'):
    assert m in js, m
assert 'overflow-x:hidden!important' in css
assert 'grid-template-columns:repeat(8,minmax(0,1fr))' in css
# 1.1.67 div 수 일치(이모지 패널 뒤 div#room 닫는 div 복원)
import re
assert len(re.findall(r'<div\b',h))==len(re.findall(r'</div>',h)), (len(re.findall(r'<div\b',h)),len(re.findall(r'</div>',h)))
for m in ('pwa-hint-close','updateComposerButtons','contextmenu','show-actions'):
    assert m in h+js, m
for m in ('#messages{padding-top:24px!important','.room-tab{height:40px','#0F0F0F','#E1FFC7'):
    assert m in css, m
assert 'contact-head' in h and '#contact-close{width:32px' in css
assert js.count('function updateComposerButtons()')==1
assert js.count('function autoGrowSend()')==1
# 1.1.69 전체 편집기
for m in ('id="editor-open-btn"','id="full-editor"','id="editor-collapse"','data-editor-tool="table"','메시지 안내'):
    assert m in h, m
for m in ('openFullEditor','closeFullEditor','editorInsert'):
    assert m in js, m
assert '#editor-open-btn{position:absolute;top:5px;right:5px;z-index:6' in css
assert '#full-editor-tools{display:flex;flex-direction:row;flex-wrap:nowrap' in css
print('verify_gate OK')
PY
