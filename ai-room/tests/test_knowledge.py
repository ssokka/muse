import json, sys, tempfile, unittest
from pathlib import Path
ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))
from app import Room, hash_password

class KnowledgeTest(unittest.TestCase):
    def test_rule_memo_link_persist_and_delete(self):
        tmp = tempfile.mkdtemp()
        cfg = Path(tmp) / "config.json"
        cfg.write_text(json.dumps({"room_name": "시험방", "participants": [
            {"id": "owner", "name": "주인", "role": "owner",
             "password_hash": hash_password("pw")}]}, ensure_ascii=False))
        db = str(Path(tmp) / "db.sqlite")
        room = Room(str(cfg), db, secret="x" * 32)
        owner = room.participants["owner"]
        cid = room.create_channel(owner, "기본 채널")["id"]
        room.save_knowledge(owner, cid, "rule", body="규칙 하나")
        memo = room.save_knowledge(owner, cid, "memo", title="메모 제목", body="메모 내용")
        link = room.save_knowledge(owner, cid, "link", title="링크 제목", url="https://example.com")
        # 재열어도 유지: 새 Room 인스턴스로 다시 읽는다
        room2 = Room(str(cfg), db, secret="x" * 32)
        data = room2.list_knowledge(room2.participants["owner"], cid)
        self.assertEqual(data["rule"], "규칙 하나")
        self.assertEqual([m["title"] for m in data["memos"]], ["메모 제목"])
        self.assertEqual([l["url"] for l in data["links"]], ["https://example.com"])
        room2.delete_knowledge(room2.participants["owner"], memo["id"])
        room2.delete_knowledge(room2.participants["owner"], link["id"])
        data = room2.list_knowledge(room2.participants["owner"], cid)
        self.assertEqual(data["memos"], []); self.assertEqual(data["links"], [])
        with self.assertRaises(ValueError):
            room2.save_knowledge(room2.participants["owner"], cid, "link", title="x", url="javascript:alert(1)")

    def test_tabs_ui_markers(self):
        html = (ROOT / "static/index.html").read_text()
        js = (ROOT / "static/app.js").read_text()
        css = (ROOT / "static/style.css").read_text()
        for x in ("room-tabs", "knowledge-panel", "todo-panel", "knowledge-rule-save",
                  "memo-add", "link-add", "메시지", "지식", "할일"):
            self.assertIn(x, html)
        self.assertIn("setRoomTab", js); self.assertIn("loadKnowledge", js)
        self.assertIn(".room-tab.active", css); self.assertIn("border-radius:8px", css)

if __name__ == "__main__":
    unittest.main()
