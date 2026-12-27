"""0.7.0 2단계 시험: 다중 방·빈 방 초대·방별 참여자 분리·무손실 마이그레이션."""
import json, sqlite3, sys, tempfile, threading, time, unittest, urllib.request, urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from app import Room, hash_password, make_handler  # noqa: E402
from gateway import ApiClient  # noqa: E402
from test_participants import make_room  # noqa: E402


class RoomMembersTest(unittest.TestCase):
    def setUp(self):
        self.room, _ = make_room()
        self.owner = self.room.participants["owner"]
        self.default_id = self.room.default_channel_id()

    def test_default_room_keeps_existing_ai(self):
        members = self.room.channel_member_ids(self.default_id)
        self.assertEqual(set(members), {"owner", "gemini", "muse", "keyring"})

    def test_new_room_is_empty_owner_only_then_invite(self):
        ch = self.room.create_channel(self.owner, "작업방")
        self.assertEqual(self.room.channel_member_ids(ch["id"]), ["owner"])
        # 빈 방에서 @전체·@뮤즈는 아무도 부르지 않는다
        msg, _ = self.room.post_message(self.owner, "@전체 @뮤즈 안녕", channel_id=ch["id"])
        self.assertEqual(self.room.route_mentions(msg), [])
        # 초대하면 그 방에서만 불린다
        out = self.room.invite_to_channel(self.owner, ch["id"], "muse")
        self.assertTrue(out["joined"])
        self.assertFalse(self.room.invite_to_channel(self.owner, ch["id"], "muse")["joined"])
        msg, _ = self.room.post_message(self.owner, "@전체 질문", channel_id=ch["id"])
        routes = self.room.route_mentions(msg)
        self.assertEqual([r["participant_id"] for r in routes], ["muse"])
        reply, reason = self.room.bridge_reply(routes[0]["task_id"], "답")
        self.assertEqual(reason, "ok")
        self.assertEqual(reply["channel_id"], ch["id"])

    def test_non_member_cannot_post_and_remove_works(self):
        ch = self.room.create_channel(self.owner, "작업방")
        muse = self.room.participants["muse"]
        msg, reason = self.room.post_message(muse, "몰래", channel_id=ch["id"])
        self.assertIsNone(msg); self.assertEqual(reason, "not_channel_member")
        self.room.invite_to_channel(self.owner, ch["id"], "muse")
        msg, _ = self.room.post_message(muse, "들어왔어요", channel_id=ch["id"])
        self.assertIsNotNone(msg)
        out = self.room.remove_from_channel(self.owner, ch["id"], "muse")
        self.assertTrue(out["removed"])
        # 기본 방 연결은 그대로, 주인 내보내기·비주인 초대 금지
        self.assertIn("muse", self.room.channel_member_ids(self.default_id))
        with self.assertRaises(ValueError):
            self.room.remove_from_channel(self.owner, ch["id"], "owner")
        with self.assertRaises(ValueError):
            self.room.invite_to_channel(muse, ch["id"], "keyring")
        with self.assertRaises(ValueError):
            self.room.invite_to_channel(self.owner, 9999, "muse")
        with self.assertRaises(ValueError):
            self.room.invite_to_channel(self.owner, ch["id"], "nobody")

    def test_new_participant_joins_only_invited_room(self):
        ch = self.room.create_channel(self.owner, "작업방")
        self.room.create_participant({"id": "newai", "name": "새AI", "kind": "bridge",
                                      "channel_id": ch["id"]})
        self.assertIn("newai", self.room.channel_member_ids(ch["id"]))
        self.assertNotIn("newai", self.room.channel_member_ids(self.default_id))

    def test_migration_from_060_db_backup_and_lossless(self):
        tmp = tempfile.mkdtemp(); db = Path(tmp) / "db.sqlite"
        # 0.6.0 DB 흉내: participants·channels·messages, channel_participants 없음
        with sqlite3.connect(db) as c:
            c.executescript("""
            CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, author_id TEXT,
              body TEXT, kind TEXT DEFAULT 'chat', ts REAL, channel_id INTEGER);
            CREATE TABLE participants(id TEXT PRIMARY KEY, name TEXT, mention_name TEXT,
              badge_color TEXT DEFAULT '#364571', role TEXT DEFAULT 'ai',
              kind TEXT DEFAULT 'bridge', provider TEXT, model TEXT,
              role_prompt TEXT DEFAULT '', active INTEGER DEFAULT 1,
              password_hash TEXT DEFAULT '', api_key_enc TEXT, bridge_token_hash TEXT,
              created REAL, updated REAL, totp_secret_enc TEXT, totp_pending_enc TEXT);
            CREATE TABLE channels(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT,
              is_default INTEGER DEFAULT 0, created REAL);""")
            now = time.time()
            for pid, name, role, kind in [("owner", "주인", "owner", "owner"),
                                          ("muse", "뮤즈", "ai", "bridge")]:
                c.execute("INSERT INTO participants(id,name,mention_name,role,kind,"
                          "password_hash,created,updated) VALUES(?,?,?,?,?,?,?,?)",
                          (pid, name, name, role, kind, hash_password("pw"), now, now))
            c.execute("INSERT INTO channels(name,is_default,created) VALUES('기본 채널',1,?)", (now,))
            c.execute("INSERT INTO channels(name,is_default,created) VALUES('작업',0,?)", (now,))
            c.execute("INSERT INTO messages(author_id,body,ts,channel_id) VALUES('owner','옛 글',?,1)", (now,))
            c.execute("INSERT INTO messages(author_id,body,ts,channel_id) VALUES('owner','작업 글',?,2)", (now,))
        cfg = Path(tmp) / "config.json"
        cfg.write_text(json.dumps({"room_name": "시험방", "participants": []}), encoding="utf-8")
        room = Room(str(cfg), str(db), api_client=ApiClient(transport=lambda *a: {}),
                    secret="test-secret")
        self.assertIsNotNone(room.migration_backup)  # 사전 DB 백업 필수
        self.assertTrue(Path(room.migration_backup).exists())
        # 기존 방 둘 다 기존 AI 연결 유지, 대화 무손실
        self.assertEqual(set(room.channel_member_ids(1)), {"owner", "muse"})
        self.assertEqual(set(room.channel_member_ids(2)), {"owner", "muse"})
        self.assertEqual([m["body"] for m in room.messages_after(0, channel_id=1)], ["옛 글"])
        self.assertEqual([m["body"] for m in room.messages_after(0, channel_id=2)], ["작업 글"])
        # 다시 열면 백업 또 만들지 않고, 내보낸 AI가 되살아나지 않는다
        room.remove_from_channel(room.participants["owner"], 2, "muse")
        room2 = Room(str(cfg), str(db), api_client=ApiClient(transport=lambda *a: {}),
                     secret="test-secret")
        self.assertIsNone(room2.migration_backup)
        self.assertEqual(room2.channel_member_ids(2), ["owner"])

    def test_http_invite_and_room_participants(self):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.room))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        def req(method, path, body=None, cookie=None):
            r = urllib.request.Request(base + path, method=method,
                data=json.dumps(body).encode() if body is not None else None,
                headers={"Content-Type": "application/json",
                         **({"Cookie": cookie} if cookie else {})})
            try:
                with urllib.request.urlopen(r) as resp:
                    return resp.status, json.loads(resp.read()), resp.headers.get("Set-Cookie", "")
            except urllib.error.HTTPError as e:
                return e.code, json.loads(e.read()), ""
        try:
            code, _, cookie = req("POST", "/api/login", {"id": "owner", "password": "pw"})
            self.assertEqual(code, 200); cookie = cookie.split(";")[0]
            code, data, _ = req("POST", "/api/channels", {"name": "빈방"}, cookie)
            self.assertEqual(code, 201); cid = data["channel"]["id"]
            self.assertEqual(data["channel"]["member_ids"], ["owner"])
            code, data, _ = req("GET", f"/api/participants?channel_id={cid}", cookie=cookie)
            self.assertEqual([p["id"] for p in data["participants"]], ["owner"])
            code, data, _ = req("POST", f"/api/channels/{cid}/participants",
                                {"participant_id": "muse"}, cookie)
            self.assertEqual(code, 201); self.assertTrue(data["joined"])
            code, data, _ = req("GET", f"/api/participants?channel_id={cid}", cookie=cookie)
            self.assertEqual({p["id"] for p in data["participants"]}, {"owner", "muse"})
            code, data, _ = req("DELETE", f"/api/channels/{cid}/participants/muse", cookie=cookie)
            self.assertEqual(code, 200); self.assertTrue(data["removed"])
            code, _, _ = req("POST", f"/api/channels/{cid}/participants",
                             {"participant_id": "muse"})
            self.assertEqual(code, 401)
        finally:
            srv.shutdown()

    def test_ui_empty_room_invite(self):
        root = Path(__file__).resolve().parent.parent
        html = (root / "static/index.html").read_text(encoding="utf-8")
        js = (root / "static/app.js").read_text(encoding="utf-8")
        for marker in ('id="invite-select"', 'id="invite-existing-btn"',
                       'id="room-member-list"', "이 방 참여자", "방 추가"):
            self.assertIn(marker, html)
        self.assertIn("/participants?channel_id=", js)
        self.assertIn("body.channel_id = currentChannelId", js)


if __name__ == "__main__":
    unittest.main()
