"""1.1.1 5단계 시험: 재생성·재질문·요약·첨부 독해·템플릿·그래프/자동 멈춤·백업/복원·PWA·오프라인."""
import io, json, sys, tempfile, unittest, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from app import Room, hash_password
from test_participants import make_room

ROOT = Path(__file__).resolve().parent.parent

class Stage5Test(unittest.TestCase):
    def setUp(self):
        self.room, self.tmp = make_room()
        self.owner = self.room.participants["owner"]
        self.muse = self.room.participants["muse"]      # bridge
        self.keyring = self.room.participants["keyring"]  # bridge
        self.cid = self.room.default_channel_id()

    def _ai_answer(self):
        q, _ = self.room.post_message(self.owner, "오늘 날씨는 어때?")
        a, _ = self.room.post_message(self.muse, "맑습니다.")
        return q, a

    def test_1_regenerate(self):
        q, a = self._ai_answer()
        r = self.room.regenerate_message(self.owner, a["id"])
        self.assertEqual(r["route"]["status"], "queued")
        tasks = self.room.bridge_tasks(participant_id="muse")
        self.assertTrue(any("재생성" in t["prompt"] and "날씨" in t["prompt"] for t in tasks))
        with self.assertRaises(ValueError):
            self.room.regenerate_message(self.owner, q["id"])  # 주인 글은 재생성 불가

    def test_2_reask_other_ai(self):
        q, a = self._ai_answer()
        r = self.room.reask_message(self.owner, a["id"], "keyring")
        self.assertEqual(r["route"]["status"], "queued")
        tasks = self.room.bridge_tasks(participant_id="keyring")
        self.assertTrue(any("재질문" in t["prompt"] for t in tasks))
        with self.assertRaises(ValueError):
            self.room.reask_message(self.owner, a["id"], "muse")  # 같은 AI 금지

    def test_3_summary(self):
        self.room.post_message(self.owner, "내일 회의는 오전 열 시에 시작합니다.")
        self.room.post_message(self.muse, "회의 자료를 준비하겠습니다.")
        r = self.room.summarize_channel(self.owner, self.cid)
        self.assertIn("대화 요약", r["summary"])
        self.assertEqual(r["message"]["kind"], "summary")
        r2 = self.room.summarize_channel(self.owner, self.cid, participant_id="muse")
        self.assertEqual(r2["route"]["status"], "queued")

    def test_4_attachment_reading(self):
        att = self.room.save_attachment(self.owner, "메모.txt", "첨부 본문 내용입니다.".encode())
        msg, _ = self.room.post_message(self.owner, "이 파일 봐줘", attachment_ids=[att["id"]])
        out = self.room.attachment_text(self.owner, att["id"])
        self.assertTrue(out["extracted"])
        self.assertIn("첨부 본문", out["text"])
        # AI 프롬프트 최근 대화에 첨부 텍스트가 함께 전달된다
        self.assertIn("첨부 본문", self.room._recent_lines(self.cid, self.muse))
        # docx(zip xml) 추출
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("word/document.xml",
                       '<w:doc xmlns:w="urn:x"><w:t>문서내용</w:t></w:doc>')
        self.assertIn("문서내용", Room.extract_text_from_bytes("a.docx", buf.getvalue()))

    def test_5_templates(self):
        t = self.room.create_template(self.owner, "인사", "{이름}님 안녕하세요. {주제} 알려주세요.")
        self.assertEqual(len(self.room.list_templates(self.owner)), 1)
        rendered = self.room.render_template(self.owner, t["id"], {"이름": "주인", "주제": "날씨"})
        self.assertEqual(rendered["text"], "주인님 안녕하세요. 날씨 알려주세요.")
        self.room.update_template(self.owner, t["id"], "인사2", "수정본")
        self.assertEqual(self.room.list_templates(self.owner)[0]["name"], "인사2")
        # 남의 템플릿은 못 본다
        self.assertEqual(self.room.list_templates(self.muse), [])
        with self.assertRaises(ValueError):
            self.room.delete_template(self.muse, t["id"])
        self.room.delete_template(self.owner, t["id"])
        self.assertEqual(self.room.list_templates(self.owner), [])

    def test_6_graph_and_free_limit_auto_stop(self):
        self.room.update_limits_settings(self.owner, {"free_daily_calls": 1, "free_daily_tokens": 100000})
        self.room.post_message(self.muse, "첫 답")
        state = self.room.check_free_limit()
        self.assertTrue(state["auto_stopped"])
        blocked, reason = self.room.post_message(self.muse, "둘째 답")
        self.assertIsNone(blocked)
        self.assertEqual(reason, "free_limit_auto_stopped")
        series = self.room.usage_series(7)
        self.assertEqual(len(series), 7)
        self.assertGreaterEqual(series[-1]["calls"], 1)
        mon = self.room.monitor()
        self.assertIn("usage_series", mon)
        self.assertTrue(mon["free_limit"]["auto_stopped"])
        # 주인 재개로 자동 정지 해제
        self.room.set_emergency_stop(self.owner, False)
        self.assertFalse(self.room.check_free_limit()["auto_stopped"] if False else self.room.auto_stopped)

    def test_6b_limit_raise_resumes_auto_stop(self):
        # 1.1.1: 한도 상향으로 사용량이 새 한도 아래면 auto_stopped 해제·재개
        self.room.update_limits_settings(self.owner, {"free_daily_calls": 1, "free_daily_tokens": 100000})
        self.room.post_message(self.muse, "첫 답")
        self.assertTrue(self.room.check_free_limit()["auto_stopped"])
        blocked, reason = self.room.post_message(self.muse, "막힌 답")
        self.assertIsNone(blocked)
        # 호출 한도가 여전히 사용량과 같으면 멈춤 유지 확인
        self.room.update_limits_settings(self.owner, {"free_daily_calls": 1, "free_daily_tokens": 200000})
        self.assertTrue(self.room.auto_stopped)
        # 두 한도 모두 사용량 위로 상향하면 즉시 해제되고 다시 게시 가능
        self.room.update_limits_settings(self.owner, {"free_daily_calls": 100, "free_daily_tokens": 100000})
        self.assertFalse(self.room.auto_stopped)
        self.assertFalse(self.room.check_free_limit()["auto_stopped"])
        msg, reason = self.room.post_message(self.muse, "재개 답")
        self.assertIsNotNone(msg)

    def test_7_backup_restore_owner_only(self):
        self.room.post_message(self.owner, "백업될 메시지")
        att = self.room.save_attachment(self.owner, "a.txt", b"hello")
        self.room.post_message(self.owner, "첨부 글", attachment_ids=[att["id"]])
        with self.assertRaises(ValueError):
            self.room.create_backup(self.muse)
        blob = self.room.create_backup(self.owner)
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            names = z.namelist()
            self.assertIn("manifest.json", names)
            self.assertIn("ai-room.db", names)
            self.assertTrue(any(n.startswith("uploads/") for n in names))
            self.assertNotIn("config.json", names)
        self.room.post_message(self.owner, "복원 후 사라질 메시지")
        with self.assertRaises(ValueError):
            self.room.restore_backup(self.muse, blob)
        with self.assertRaises(ValueError):
            self.room.restore_backup(self.owner, b"not a zip")
        out = self.room.restore_backup(self.owner, blob)
        self.assertTrue(out["restored"])
        bodies = [m["body"] for m in self.room.messages_after(0)]
        self.assertIn("백업될 메시지", bodies)
        self.assertNotIn("복원 후 사라질 메시지", bodies)

    def test_8_pwa_static(self):
        manifest = json.loads((ROOT / "static/manifest.webmanifest").read_text())
        self.assertEqual(manifest["display"], "standalone")
        self.assertTrue(manifest["icons"])
        self.assertEqual(manifest["start_url"], "/")
        sw = (ROOT / "static/sw.js").read_text()
        self.assertIn("ai-room-shell-v3", sw)
        self.assertIn("sync", sw)
        html = (ROOT / "static/index.html").read_text()
        js = (ROOT / "static/app.js").read_text()
        for x in ("install-btn", "summary-btn", "templates-btn", "usage-graph",
                  "backup-btn", "restore-btn", "free-daily-calls"):
            self.assertIn(x, html)
        self.assertIn("beforeinstallprompt", js)
        self.assertIn("serviceWorker", js)

    def test_9_offline_queue_static(self):
        js = (ROOT / "static/app.js").read_text()
        for x in ("ai-room-offline-queue", "queueOffline", "flushOfflineQueue",
                  'addEventListener("online"', "offline-queue-state"):
            self.assertIn(x, js)
        html = (ROOT / "static/index.html").read_text()
        self.assertIn("offline-queue-state", html)

    def test_version_110(self):
        self.assertIn('VERSION = "1.1.16"', (ROOT / "app.py").read_text())
        self.assertIn('APP_VERSION = "1.1.16"', (ROOT / "static/app.js").read_text())

if __name__ == "__main__":
    unittest.main()
