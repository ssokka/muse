#!/bin/sh
set -e
cd "$(dirname "$0")/.."
python3 - <<'PY'
import pathlib,sys
h=pathlib.Path('static/index.html').read_text()
bad=[c for c in '🌙📁🔖👤🔍👥📣' if c in h]
css=pathlib.Path('static/style.css').read_text()
assert not bad, bad
assert '.contacts-add{border-radius:8px!important' in css
assert '#room-search,#contacts-search' in css
assert 'GPL v3' in pathlib.Path('static/ICONS.md').read_text()
print('verify_gate OK')
PY
