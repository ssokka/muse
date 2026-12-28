"""0.9.0 시험: 답장·자기 메시지 수정/삭제·FTS5 검색·파일 첨부."""
import json
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from app import MAX_ATTACHMENT_BYTES, make_handler  # noqa: E402
from test_participants import make_room  # noqa: E402


class ReplyEditDeleteTest(unittest.TestCase):
    def test_reply_shows_original(self):
        room, _ = make_room()
        owner, muse = room.participants["owner"], room.participants["muse"]
        first, _ = room.post_message(owner, "원본 글입니다")
        reply, reason = room.post_message(muse, "답장입니다", reply_to_id=first["id"])
        self.assertEqual(reason, "ok")
        self.assertEqual(reply["reply_to"]["body"], "원본 글입니다")
        self.assertEqual(reply["reply_to"]["author_name"], "주인")
        # 다른 방 글에는 답장 불가
        dev = room.create_channel(owner, "다른방")
        bad, reason = room.post_message(owner, "x", channel_id=dev["id"],
                                        reply_to_id=first["id"])
        self.assertIsNone(bad)
        self.assertEqual(reason, "bad_reply_target")

    def test_edit_own_only_with_mark(self):
        room, _ = make_room()
        owner, muse = room.participants["owner"], room.participants["muse"]
        msg, _ = room.post_message(owner, "수정 전")
        with self.assertRaises(ValueError):
            room.edit_message(muse, msg["id"], "남이 수정")
        edited = room.edit_message(owner, msg["id"], "수정 후")
        self.assertEqual(edited["body"], "수정 후")
        self.assertTrue(edited["edited"])
        self.assertIsNotNone(edited["edited_at"])

    def test_delete_own_only_and_search_excludes(self):
        room, _ = make_room()
        owner, muse = room.participants["owner"], room.participants["muse"]
        msg, _ = room.post_message(owner, "지울검색어 포함")
        with self.assertRaises(ValueError):
            room.delete_message(muse, msg["id"])
        deleted = room.delete_message(owner, msg["id"])
        self.assertTrue(deleted["deleted"])
        self.assertEqual(deleted["body"], "")
        self.assertEqual(room.search_messages("지울검색어"), [])
        # 답장 원문도 삭제 표시
        first, _ = room.post_message(owner, "답장 대상")
        reply, _ = room.post_message(muse, "답", reply_to_id=first["id"])
        room.delete_message(owner, first["id"])
        again = room.messages_after(reply["id"] - 1)[0]
        self.assertTrue(again["reply_to"]["deleted"])


class SearchTest(unittest.TestCase):
    def test_fts5_korean_substring_and_channel(self):
        room, _ = make_room()
        owner = room.participants["owner"]
        room.post_message(owner, "안녕하세요 세상 이야기")
        room.post_message(owner, "다른 주제")
        hits = room.search_messages("녕하세")  # 부분 검색(trigram)
        self.assertEqual([h["body"] for h in hits], ["안녕하세요 세상 이야기"])
        self.assertEqual(room.search_messages("없는말"), [])
        dev = room.create_channel(owner, "검색방")
        room.post_message(owner, "안녕하세요 개발방", channel_id=dev["id"])
        hits = room.search_messages("안녕하세요", channel_id=dev["id"])
        self.assertEqual([h["body"] for h in hits], ["안녕하세요 개발방"])
        # 수정하면 검색도 따라간다
        msg = room.search_messages("다른 주제")[0]
        room.edit_message(owner, msg["id"], "바뀐주제글")
        self.assertEqual(room.search_messages("다른 주제"), [])
        self.assertEqual(len(room.search_messages("바뀐주제")), 1)


class AttachmentTest(unittest.TestCase):
    def test_save_attach_download(self):
        room, _ = make_room()
        owner = room.participants["owner"]
        att = room.save_attachment(owner, "메모.txt", "내용".encode())
        msg, reason = room.post_message(owner, "첨부요", attachment_ids=[att["id"]])
        self.assertEqual(reason, "ok")
        self.assertEqual(msg["attachments"][0]["filename"], "메모.txt")
        meta, data = room.attachment_for_download(owner, att["id"])
        self.assertEqual(data, "내용".encode())
        # 파일만으로도 보낼 수 있다
        att2 = room.save_attachment(owner, "사진.png", b"\x89PNGdata")
        msg2, reason = room.post_message(owner, "", attachment_ids=[att2["id"]])
        self.assertEqual(reason, "ok")
        # 남의 미첨부 파일은 붙일 수 없다
        att3 = room.save_attachment(owner, "a.txt", b"x")
        muse = room.participants["muse"]
        bad, reason = room.post_message(muse, "훔치기", attachment_ids=[att3["id"]])
        self.assertIsNone(bad)
        self.assertEqual(reason, "bad_attachment")

    def test_size_type_executable_blocked(self):
        room, _ = make_room()
        owner = room.participants["owner"]
        with self.assertRaises(ValueError):  # 10MB 초과
            room.save_attachment(owner, "big.txt", b"x" * (MAX_ATTACHMENT_BYTES + 1))
        for name in ("run.exe", "run.sh", "page.html", "img.svg", "a.txt.exe",
                     "noext", "script.py"):
            with self.assertRaises(ValueError, msg=name):
                room.save_attachment(owner, name, b"data")
        with self.assertRaises(ValueError):  # 확장자 위장 실행 파일(MZ)
            room.save_attachment(owner, "fake.txt", b"MZ\x90\x00rest")
        with self.assertRaises(ValueError):  # ELF
            room.save_attachment(owner, "fake.png", b"\x7fELFrest")

    def test_delete_message_removes_file(self):
        room, tmp = make_room()
        owner = room.participants["owner"]
        att = room.save_attachment(owner, "지울.txt", b"bye")
        msg, _ = room.post_message(owner, "첨부", attachment_ids=[att["id"]])
        room.delete_message(owner, msg["id"])
        with self.assertRaises(ValueError):
            room.attachment_for_download(owner, att["id"])
        self.assertEqual(list(room.uploads_dir.iterdir()), [])


class Http090Test(unittest.TestCase):
    def setUp(self):
        self.room, _ = make_room()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.room))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        req = urllib.request.Request(
            self.base + "/api/login",
            data=json.dumps({"id": "owner", "password": "pw"}).encode(),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req) as r:
            self.cookie = r.headers["Set-Cookie"].split(";")[0]

    def tearDown(self):
        self.server.shutdown()

    def call(self, method, path, body=None, headers=None, raw=None):
        data = raw if raw is not None else (
            json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"Cookie": self.cookie, "Content-Type": "application/json",
                     **(headers or {})})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_http_reply_edit_delete_search_attach_headers(self):
        code, _, body = self.call("POST", "/api/messages", {"body": "검색대상 원본"})
        mid = json.loads(body)["message"]["id"]
        code, _, body = self.call("POST", "/api/messages",
                                  {"body": "답글", "reply_to_id": mid})
        self.assertEqual(code, 201)
        self.assertEqual(json.loads(body)["message"]["reply_to"]["body"],
                         "검색대상 원본")
        code, _, body = self.call("PATCH", f"/api/messages/{mid}",
                                  {"body": "검색대상 수정본"})
        self.assertTrue(json.loads(body)["message"]["edited"])
        code, _, body = self.call("GET", "/api/search?q=" +
                                  urllib.request.quote("검색대상"))
        self.assertEqual(len(json.loads(body)["results"]), 1)
        # 첨부 업로드 + 내려받기 실행 방지 헤더
        code, _, body = self.call("POST", "/api/attachments", raw=b"hello",
                                  headers={"X-Filename": "a.txt"})
        self.assertEqual(code, 201)
        aid = json.loads(body)["attachment"]["id"]
        code, headers, data = self.call("GET", f"/api/attachments/{aid}")
        self.assertEqual(code, 200)
        self.assertEqual(data, b"hello")
        self.assertIn("attachment", headers["Content-Disposition"])
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertIn("sandbox", headers["Content-Security-Policy"])
        # 실행 파일 업로드 차단
        code, _, _ = self.call("POST", "/api/attachments", raw=b"MZ",
                               headers={"X-Filename": "evil.exe"})
        self.assertEqual(code, 400)
        # 삭제
        code, _, body = self.call("DELETE", f"/api/messages/{mid}")
        self.assertTrue(json.loads(body)["message"]["deleted"])


if __name__ == "__main__":
    unittest.main()
