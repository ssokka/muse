"""0.5.1 채널 삭제 시험: API·기본 채널 보호·메시지 동반 삭제."""
import json, sys, tempfile, threading, unittest, urllib.request, urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import Room, hash_password, make_handler
from gateway import ApiClient

def make_room(tmp):
    cfg={"room_name":"시험방","participants":[
        {"id":"owner","name":"주인","role":"owner","password_hash":hash_password("pw")},
        {"id":"muse","name":"뮤즈","role":"ai","kind":"bridge","password_hash":hash_password("pw")}]}
    p=Path(tmp)/"config.json"; p.write_text(json.dumps(cfg,ensure_ascii=False),encoding="utf-8")
    return Room(str(p), str(Path(tmp)/"db.sqlite"),
                api_client=ApiClient(transport=lambda *a: {"choices":[{"message":{"content":"답"}}]}),
                secret="test-secret")

class ChannelTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.mkdtemp(); self.room=make_room(self.tmp)
        self.owner=self.room.participants["owner"]; self.ai=self.room.participants["muse"]

    def test_default_channel_seeded_and_undeletable(self):
        chans=self.room.list_channels()
        self.assertEqual(len(chans),1); self.assertTrue(chans[0]["is_default"])
        with self.assertRaises(ValueError) as cm:
            self.room.delete_channel(self.owner, chans[0]["id"])
        self.assertEqual(str(cm.exception),"default_channel_undeletable")
        self.assertEqual(len(self.room.list_channels()),1)

    def test_delete_channel_removes_its_messages_only(self):
        ch=self.room.create_channel(self.owner,"작업")
        m1,_=self.room.post_message(self.owner,"기본 글")
        m2,_=self.room.post_message(self.owner,"작업 글",channel_id=ch["id"])
        self.assertEqual(m2["channel_id"],ch["id"])
        out=self.room.delete_channel(self.owner,ch["id"])
        self.assertEqual(out["deleted_messages"],1)
        self.assertEqual([m["body"] for m in self.room.messages_after(0)],["기본 글"])
        self.assertEqual([c["name"] for c in self.room.list_channels()],["기본 채널"])
        # 지운 채널에 글 쓰기 거부, 없는 채널 삭제 거부
        msg,reason=self.room.post_message(self.owner,"x",channel_id=ch["id"])
        self.assertIsNone(msg); self.assertEqual(reason,"unknown_channel")
        with self.assertRaises(ValueError):
            self.room.delete_channel(self.owner,ch["id"])

    def test_non_owner_cannot_create_or_delete(self):
        ch=self.room.create_channel(self.owner,"작업")
        with self.assertRaises(ValueError):
            self.room.create_channel(self.ai,"몰래")
        with self.assertRaises(ValueError):
            self.room.delete_channel(self.ai,ch["id"])

    def test_http_delete_api(self):
        srv=ThreadingHTTPServer(("127.0.0.1",0),make_handler(self.room))
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        base=f"http://127.0.0.1:{srv.server_address[1]}"
        def req(method,path,body=None,cookie=None):
            r=urllib.request.Request(base+path,method=method,
                data=json.dumps(body).encode() if body is not None else None,
                headers={"Content-Type":"application/json",**( {"Cookie":cookie} if cookie else {})})
            try:
                with urllib.request.urlopen(r) as resp:
                    return resp.status,json.loads(resp.read()),resp.headers.get("Set-Cookie","")
            except urllib.error.HTTPError as e:
                return e.code,json.loads(e.read()),""
        try:
            code,_,cookie=req("POST","/api/login",{"id":"owner","password":"pw"})
            self.assertEqual(code,200); cookie=cookie.split(";")[0]
            code,data,_=req("POST","/api/channels",{"name":"작업"},cookie)
            self.assertEqual(code,201); cid=data["channel"]["id"]
            code,data,_=req("POST","/api/messages",{"body":"작업 글","channel_id":cid},cookie)
            self.assertEqual(code,201)
            code,data,_=req("DELETE",f"/api/channels/{cid}",cookie=cookie)
            self.assertEqual(code,200); self.assertEqual(data["deleted"]["deleted_messages"],1)
            code,data,_=req("GET","/api/channels",cookie=cookie)
            self.assertEqual([c["name"] for c in data["channels"]],["기본 채널"])
            default_id=data["channels"][0]["id"]
            code,data,_=req("DELETE",f"/api/channels/{default_id}",cookie=cookie)
            self.assertEqual(code,400); self.assertEqual(data["error"],"default_channel_undeletable")
            code,_,_=req("DELETE",f"/api/channels/{default_id}")
            self.assertEqual(code,401)
        finally:
            srv.shutdown()

    def test_ui_has_delete_button_guarded(self):
        root=Path(__file__).resolve().parent.parent
        html=(root/"static/index.html").read_text(encoding="utf-8")
        js=(root/"static/app.js").read_text(encoding="utf-8")
        self.assertIn('id="channel-delete-btn"',html); self.assertIn("채널 삭제",html)
        self.assertIn("cur.is_default",js); self.assertIn('method: "DELETE"',js)

if __name__=="__main__":
    unittest.main()
