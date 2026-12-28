"""방 시험: 기본 방 마이그레이션, 방별 분리, 답글 방 유지(0.7.0 빈 방 초대 포함)."""
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_participants import make_room  # noqa: E402


class RoomsTest(unittest.TestCase):
    def test_old_messages_move_to_default_room(self):
        tmp = tempfile.mkdtemp()
        db = Path(tmp) / "db.sqlite"
        # 0.4.3 DB 흉내: rooms·room_id 없이 메시지만 있다
        with sqlite3.connect(db) as c:
            c.execute("CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,"
                      "author_id TEXT,body TEXT,kind TEXT DEFAULT 'chat',ts REAL)")
            c.execute("INSERT INTO messages(author_id,body,ts) VALUES('owner','옛 대화',?)",
                      (time.time(),))
        room, _ = make_room(tmp)
        self.assertIsNotNone(room.migration_backup)  # 마이그레이션 전 백업 1부
        rooms = room.list_channels()
        self.assertEqual(len(rooms), 1)
        self.assertEqual(rooms[0]["id"], 1)
        msgs = room.messages_after(0, channel_id=1)
        self.assertEqual([m["body"] for m in msgs], ["옛 대화"])
        self.assertEqual(msgs[0]["channel_id"], 1)
        room2, _ = make_room(tmp)  # 다시 열어도 기본 채널 중복 없음
        self.assertEqual(len(room2.list_channels()), 1)
        self.assertIsNone(room2.migration_backup)

    def test_channel_separation_and_validation(self):
        room, _ = make_room()
        owner = room.participants["owner"]
        dev = room.create_channel(owner, "개발")
        with self.assertRaises(ValueError):
            room.create_channel(owner, "개발")  # 같은 이름 금지
        with self.assertRaises(ValueError):
            room.create_channel(owner, "  ")
        room.post_message(owner, "기본 채널 글")
        room.post_message(owner, "개발 채널 글", channel_id=dev["id"])
        self.assertEqual([m["body"] for m in room.messages_after(0, channel_id=1)],
                         ["기본 채널 글"])
        self.assertEqual([m["body"] for m in room.messages_after(0, channel_id=dev["id"])],
                         ["개발 채널 글"])
        msg, reason = room.post_message(owner, "없는 채널", channel_id=9999)
        self.assertIsNone(msg)
        self.assertEqual(reason, "unknown_channel")

    def test_bridge_reply_stays_in_channel(self):
        room, _ = make_room()
        owner = room.participants["owner"]
        dev = room.create_channel(owner, "개발")
        room.invite_to_channel(owner, dev["id"], "muse")  # 빈 방에 초대 후 호출
        msg, _ = room.post_message(owner, "@뮤즈 질문", channel_id=dev["id"])
        routes = room.route_mentions(msg)
        self.assertEqual(routes[0]["status"], "queued")
        reply, reason = room.bridge_reply(routes[0]["task_id"], "답입니다")
        self.assertEqual(reason, "ok")
        self.assertEqual(reply["channel_id"], dev["id"])
        self.assertEqual([m["body"] for m in room.messages_after(0, channel_id=1)], [])


if __name__ == "__main__":
    unittest.main()
