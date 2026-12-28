"""게이트웨이·멘션 라우팅·상한 연동 시험. 실제 Gemini 호출 없이 가짜 transport 사용."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import Room, hash_password  # noqa: E402
from gateway import GeminiClient, parse_mentions  # noqa: E402


def make_room(gemini=None, limits=None):
    tmp = tempfile.mkdtemp()
    cfg = {
        "room_name": "시험방",
        "limits": limits or {},
        "participants": [
            {"id": "owner", "name": "주인", "role": "owner",
             "password_hash": hash_password("pw")},
            {"id": "gemini", "name": "제미나이", "role": "ai", "kind": "gemini",
             "password_hash": hash_password("pw")},
            {"id": "muse-a", "name": "뮤즈A", "role": "ai", "kind": "bridge",
             "password_hash": hash_password("pw")},
        ],
    }
    cfg_path = Path(tmp) / "config.json"
    cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    return Room(str(cfg_path), str(Path(tmp) / "db.sqlite"), gemini=gemini)


def fake_gemini():
    def transport(url, headers, payload):
        assert headers["x-goog-api-key"] == "test-key"
        assert url.endswith(":generateContent")
        return {"candidates": [{"content": {"parts": [{"text": "제미나이 답"}]}}],
                "usageMetadata": {"totalTokenCount": 42}}
    return GeminiClient(api_key="test-key", transport=transport)


class GatewayTest(unittest.TestCase):
    def test_parse_mentions_order_and_dedupe(self):
        room = make_room(fake_gemini())
        ids = parse_mentions("@뮤즈A @제미나이 @뮤즈A 안녕", room.participants)
        self.assertEqual(ids, ["muse-a", "gemini"])

    def test_gemini_route_replies_and_records_tokens(self):
        room = make_room(fake_gemini())
        msg, _ = room.post_message(room.participants["owner"], "@제미나이 안녕")
        routes = room.route_mentions(msg, sync=True)
        self.assertEqual(routes[0]["status"], "replied")
        bodies = [m["body"] for m in room.messages_after(0)]
        self.assertIn("제미나이 답", bodies)
        self.assertEqual(room.safety._events[-1][2], 42)

    def test_gemini_without_key_blocked(self):
        room = make_room(GeminiClient(api_key=""))
        msg, _ = room.post_message(room.participants["owner"], "@제미나이 안녕")
        routes = room.route_mentions(msg, sync=True)
        self.assertEqual(routes[0]["reason"], "gemini_key_missing")

    def test_bridge_queue_and_reply(self):
        room = make_room(fake_gemini())
        msg, _ = room.post_message(room.participants["owner"], "@뮤즈A 질문")
        routes = room.route_mentions(msg, sync=True)
        self.assertEqual(routes[0]["status"], "queued")
        tasks = room.bridge_tasks()
        self.assertEqual(len(tasks), 1)
        reply, reason = room.bridge_reply(tasks[0]["id"], "뮤즈A 답")
        self.assertEqual(reason, "ok")
        self.assertEqual(reply["author_id"], "muse-a")
        self.assertEqual(room.bridge_tasks(), [])

    def test_emergency_stop_blocks_routing(self):
        room = make_room(fake_gemini())
        room.set_emergency_stop(room.participants["owner"], True)
        msg, _ = room.post_message(room.participants["owner"], "@제미나이 @뮤즈A")
        routes = room.route_mentions(msg, sync=True)
        self.assertTrue(all(r["reason"] == "emergency_stop" for r in routes))

    def test_hourly_limit_blocks_routing(self):
        room = make_room(fake_gemini(), limits={"hourly_per_ai": 1})
        owner = room.participants["owner"]
        msg, _ = room.post_message(owner, "@제미나이 하나")
        room.route_mentions(msg, sync=True)
        msg, _ = room.post_message(owner, "@제미나이 둘")
        routes = room.route_mentions(msg, sync=True)
        self.assertEqual(routes[0]["status"], "blocked")
        self.assertEqual(routes[0]["reason"], "hourly_per_ai")


if __name__ == "__main__":
    unittest.main()
