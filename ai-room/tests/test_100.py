import json, sys, tempfile, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import Room, hash_password
from gateway import ApiClient
class T(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); cfg={"participants":[
          {"id":"owner","name":"주인","role":"owner","password_hash":hash_password("pw")},
          {"id":"ai1","name":"AI","role":"ai","kind":"bridge","password_hash":hash_password("pw")}]}
        p=Path(self.tmp.name)/"c.json";p.write_text(json.dumps(cfg))
        self.room=Room(str(p),str(Path(self.tmp.name)/"db.sqlite"),secret="test-secret")
        self.owner=self.room.participants["owner"]
    def tearDown(self): self.tmp.cleanup()
    def test_recovery_and_reset(self):
        codes=self.room.recovery_codes_generate(self.owner,{"current_password":"pw"})["recovery_codes"]
        self.assertEqual(len(codes),8)
        self.room.password_reset("owner",codes[0],"newpw")
        self.assertIsNotNone(self.room.login("owner","newpw"))
        with self.assertRaises(ValueError): self.room.password_reset("owner",codes[0],"x1234")
    def test_history_sessions_logout_others(self):
        t1=self.room.login("owner","pw",device="phone"); t2=self.room.login("owner","pw",device="pc")
        self.room.login("owner","bad")
        self.assertGreaterEqual(len(self.room.login_history(self.owner)),3)
        self.assertEqual(len(self.room.sessions_list(self.owner,t1)),2)
        self.room.logout_others(self.owner,t1)
        self.assertIsNotNone(self.room.user_for_token(t1)); self.assertIsNone(self.room.user_for_token(t2))
    def test_invite_link(self):
        ch=self.room.create_channel(self.owner,"새방")
        link=self.room.invite_link_create(self.owner,ch["id"])
        ai=self.room.participants["ai1"]
        self.assertTrue(self.room.invite_link_redeem(ai,link["invite_token"])["joined"])
        with self.assertRaises(ValueError): self.room.invite_link_redeem(ai,link["invite_token"])
    def test_ai_values_memory_limits(self):
        p=self.room.update_participant("ai1",{"temperature":0.5,"memory_scope":"none","memory_count":5})
        self.assertEqual(p["temperature"],0.5); self.assertEqual(p["memory_scope"],"none")
        self.assertEqual(self.room._recent_lines(participant=self.room.participants["ai1"]),"")
        self.assertEqual(self.room.update_limits_settings(self.owner,{"consecutive_limit":3})["consecutive_limit"],3)
        calls=[]
        def tr(url,h,payload): calls.append(payload); return {"choices":[{"message":{"content":"답"}}],"usage":{"total_tokens":1}}
        ApiClient(transport=tr).generate("openai","m","k","","hi",temperature=0.5)
        self.assertEqual(calls[0]["temperature"],0.5)
    def test_ui_static(self):
        html=(Path(__file__).parent.parent/"static/index.html").read_text()
        for x in ("recovery-btn","login-history","logout-others-btn","invite-link-btn","pf-temperature","pf-memory-scope","consecutive-limit","reset-btn"):
            self.assertIn(x,html)
if __name__=="__main__": unittest.main()
