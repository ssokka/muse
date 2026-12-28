"""0.4.0 1단계 시험: DB 이전·백업, Fernet 키, 전달 토큰, 모니터, 입력 중 취소."""
import json
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import Room, hash_password, public_participant  # noqa: E402
from gateway import PROVIDERS, ApiClient, ApiError  # noqa: E402

SECRET = "test-master-secret"


def write_config(tmp, participants=None):
    cfg = {"room_name": "시험방", "typing_timeout_sec": 60, "participants": participants or [
        {"id": "owner", "name": "주인", "role": "owner", "password_hash": hash_password("pw")},
        {"id": "gemini", "name": "제미나이", "role": "ai", "kind": "gemini",
         "password_hash": hash_password("pw")},
        {"id": "muse", "name": "뮤즈", "role": "ai", "kind": "bridge",
         "password_hash": hash_password("pw")},
        {"id": "keyring", "name": "키링", "role": "ai", "kind": "bridge",
         "password_hash": hash_password("pw")},
    ]}
    path = Path(tmp) / "config.json"
    path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    return str(path)


def ok_transport(calls=None):
    def transport(url, headers, payload):
        if calls is not None:
            calls.append((url, headers, payload))
        if "generativelanguage" in url:
            return {"candidates": [{"content": {"parts": [{"text": "답"}]}}],
                    "usageMetadata": {"totalTokenCount": 7}}
        if "anthropic" in url:
            return {"content": [{"type": "text", "text": "답"}],
                    "usage": {"input_tokens": 3, "output_tokens": 4}}
        return {"choices": [{"message": {"content": "답"}}],
                "usage": {"total_tokens": 7}}
    return transport


def make_room(tmp=None, transport=None, secret=SECRET):
    tmp = tmp or tempfile.mkdtemp()
    return Room(write_config(tmp), str(Path(tmp) / "db.sqlite"),
                api_client=ApiClient(transport=transport or ok_transport()),
                secret=secret), tmp


class MigrationTest(unittest.TestCase):
    def test_backup_and_history_preserved(self):
        tmp = tempfile.mkdtemp()
        db = Path(tmp) / "db.sqlite"
        # 0.3.0 DB 흉내: participants 없이 메시지만 있다
        with sqlite3.connect(db) as c:
            c.execute("CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,"
                      "author_id TEXT,body TEXT,kind TEXT DEFAULT 'chat',ts REAL)")
            c.execute("INSERT INTO messages(author_id,body,ts) VALUES('owner','옛 대화',?)",
                      (time.time(),))
        room, _ = make_room(tmp)
        self.assertIsNotNone(room.migration_backup)
        self.assertTrue(Path(room.migration_backup).exists())
        self.assertEqual([m["body"] for m in room.messages_after(0)], ["옛 대화"])
        self.assertEqual(set(room.participants), {"owner", "gemini", "muse", "keyring"})
        self.assertEqual(room.participants["gemini"]["kind"], "api")
        self.assertEqual(room.participants["gemini"]["provider"], "gemini")
        # 다시 열어도 백업이 또 생기지 않고 참여자가 중복되지 않는다
        room2, _ = make_room(tmp)
        self.assertIsNone(room2.migration_backup)
        self.assertEqual(len(room2.participants), 4)


class ApiKeyTest(unittest.TestCase):
    def test_presets_five(self):
        self.assertEqual(set(PROVIDERS),
                         {"openai", "anthropic", "gemini", "groq", "openrouter"})

    def test_key_encrypted_after_test_call_and_not_exposed(self):
        calls = []
        room, tmp = make_room(transport=ok_transport(calls))
        created = room.create_participant({
            "id": "gpt", "name": "지피티", "mention_name": "지피티", "kind": "api",
            "provider": "openai", "model": "gpt-4o-mini", "api_key": "test-key-123"})
        self.assertTrue(created["has_api_key"])
        self.assertNotIn("test-key-123", json.dumps(created))
        self.assertNotIn("api_key", created)
        with sqlite3.connect(Path(tmp) / "db.sqlite") as c:
            cipher = c.execute("SELECT api_key_enc FROM participants WHERE id='gpt'"
                               ).fetchone()[0]
        self.assertNotIn("test-key-123", cipher)
        self.assertEqual(room._api_key_for(room.participants["gpt"]), "test-key-123")
        # 시험 호출이 저장 전에 실제로 일어났다
        self.assertTrue(any("api.openai.com" in url for url, _, _ in calls))

    def test_failed_test_call_not_saved(self):
        def bad(url, headers, payload):
            raise ApiError("api_http_error:HTTPError")
        room, _ = make_room(transport=bad)
        with self.assertRaises(ValueError):
            room.create_participant({"id": "gpt", "name": "지피티", "kind": "api",
                                     "provider": "openai", "api_key": "bad"})
        self.assertNotIn("gpt", room.participants)

    def test_secret_missing_blocks_key_save(self):
        room, _ = make_room(secret="")
        with self.assertRaises(ValueError) as ctx:
            room.create_participant({"id": "gpt", "name": "지피티", "kind": "api",
                                     "provider": "groq", "api_key": "k"})
        self.assertEqual(str(ctx.exception), "secret_missing")

    def test_wrong_secret_cannot_decrypt(self):
        room, tmp = make_room()
        room.create_participant({"id": "gpt", "name": "지피티", "kind": "api",
                                 "provider": "openrouter", "api_key": "test-key-x"})
        room2, _ = make_room(tmp, secret="다른-비밀")
        with self.assertRaises(ApiError):
            room2._api_key_for(room2.participants["gpt"])

    def test_api_route_replies_with_role_prompt(self):
        calls = []
        room, _ = make_room(transport=ok_transport(calls))
        room.create_participant({"id": "claude", "name": "클로드", "kind": "api",
                                 "provider": "anthropic", "api_key": "test-key-ant",
                                 "role_prompt": "짧게 답해라"})
        msg, _ = room.post_message(room.participants["owner"], "@클로드 안녕")
        routes = room.route_mentions(msg, sync=True)
        self.assertEqual(routes[0]["status"], "replied")
        payload = calls[-1][2]
        self.assertEqual(payload["system"], "짧게 답해라")


class BridgeTokenTest(unittest.TestCase):
    def test_token_hash_only_and_scoped(self):
        room, tmp = make_room()
        issued = room.rotate_bridge_token("muse")
        token = issued["token_once"]
        self.assertIn("/api/bridge/tasks", issued["guide"])
        with sqlite3.connect(Path(tmp) / "db.sqlite") as c:
            stored = c.execute("SELECT bridge_token_hash FROM participants WHERE id='muse'"
                               ).fetchone()[0]
        self.assertNotEqual(stored, token)
        self.assertEqual(room.participant_for_bridge_token(token)["id"], "muse")
        self.assertIsNone(room.participant_for_bridge_token("틀린토큰"))
        # 자기 작업만 조회·답변 가능
        msg, _ = room.post_message(room.participants["owner"], "@뮤즈 @키링 질문")
        room.route_mentions(msg, sync=True)
        mine = room.bridge_tasks(participant_id="muse")
        self.assertEqual(len(mine), 1)
        other = room.bridge_tasks(participant_id="keyring")[0]
        _, reason = room.bridge_reply(other["id"], "남의 답", participant_id="muse")
        self.assertEqual(reason, "not_your_task")
        # 재발급하면 옛 토큰은 무효
        room.rotate_bridge_token("muse")
        self.assertIsNone(room.participant_for_bridge_token(token))


class ProfileMonitorTypingTest(unittest.TestCase):
    def test_name_profile_change_and_mention(self):
        room, _ = make_room()
        room.update_own_profile(room.participants["muse"],
                                {"name": "새뮤즈", "mention_name": "새뮤즈",
                                 "badge_color": "#123abc"})
        p = room.participants["muse"]
        self.assertEqual((p["name"], p["badge_color"]), ("새뮤즈", "#123abc"))
        msg, _ = room.post_message(room.participants["owner"], "@새뮤즈 안녕")
        self.assertEqual(room.route_mentions(msg, sync=True)[0]["status"], "queued")

    def test_monitor_real_numbers(self):
        room, _ = make_room()
        msg, _ = room.post_message(room.participants["owner"], "@뮤즈 질문")
        room.route_mentions(msg, sync=True)
        mon = room.monitor()
        self.assertEqual(mon["participants_total"], 4)
        self.assertEqual(mon["bridge_pending"], 1)
        self.assertEqual(mon["messages_today"], 1)
        self.assertEqual([t["participant_id"] for t in mon["typing"]], ["muse"])
        self.assertTrue(mon["secret_configured"])

    def test_typing_cancel_and_timeout(self):
        room, _ = make_room()
        msg, _ = room.post_message(room.participants["owner"], "@뮤즈 질문")
        room.route_mentions(msg, sync=True)
        self.assertTrue(room.cancel_typing("muse"))
        self.assertEqual(room.typing_list(), [])
        self.assertEqual(room.bridge_tasks(), [])
        # 타임아웃: 만료 시각을 지나면 표시가 내리고 작업이 timeout으로 닫힌다
        msg, _ = room.post_message(room.participants["owner"], "@키링 질문")
        room.route_mentions(msg, sync=True)
        later = time.time() + room.typing_timeout_sec + 1
        self.assertEqual(room.typing_list(now=later), [])
        self.assertEqual(room.monitor(now=later)["bridge_timeout"], 1)

    def test_public_participant_hides_secrets(self):
        room, _ = make_room()
        room.rotate_bridge_token("muse")
        pub = public_participant(room.participants["muse"], admin=True)
        for key in ("api_key_enc", "bridge_token_hash", "password_hash"):
            self.assertNotIn(key, pub)


if __name__ == "__main__":
    unittest.main()
