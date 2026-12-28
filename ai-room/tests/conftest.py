"""1.1.17: 기본 채널 자동 생성이 없어졌으므로, 시험에서는 첫 방을 직접 만든다."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import app as _app

_orig_init = _app.Room.__init__

def _init_with_first_room(self, *args, **kwargs):
    _orig_init(self, *args, **kwargs)
    try:
        if not self.list_channels():
            owner = next((p for p in self.participants.values() if p.get("role") == "owner"), None)
            if owner:
                ch = self.create_channel(owner, "기본 채널")
                for pid, p in self.participants.items():
                    if pid != owner["id"]:
                        try:
                            self.invite_to_channel(owner, ch["id"], pid)
                        except Exception:
                            pass
    except Exception:
        pass

_app.Room.__init__ = _init_with_first_room
