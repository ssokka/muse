"""ai-room MVP: SQLite + 개인별 비밀번호 로그인 + PWA 화면. 표준 라이브러리만 사용.

피클 AI 상시 폴링 금지(0토큰 감시 스크립트만 허용) — 이 서버는 피클을 폴링하지 않는다.
참여자 목록은 서버 설정 파일에서 불러온다(이름 하드코딩 금지 M01).
상한값은 설정 파일의 limits에서 읽는다(코드 하드코딩 금지).
"""
import argparse, hashlib, hmac, json, os, re, secrets, sqlite3, sys, threading, time
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

from safety_limits import Safety, load_config
from gateway import GeminiClient, GeminiError, parse_mentions

BASE = Path(__file__).resolve().parent
VERSION = "0.2.0"
CHAT_RETENTION_SEC = 30 * 86400  # 잡담 30일 자동 삭제(AGENTS 확정본)


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200_000)
    return f"pbkdf2_sha256$200000${salt}${dk.hex()}"


def verify_password(password, stored):
    try:
        algo, rounds, salt, expect = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds))
        return hmac.compare_digest(dk.hex(), expect)
    except Exception:
        return False


class Room:
    def __init__(self, config_path, db_path, gemini=None):
        self.config_path = config_path
        self.db_path = db_path
        self.reload_config()
        self.safety = Safety(self.limits)
        self._init_db()
        self.purge_old_messages()  # 앱 시작 시 30일 지난 잡담 실제 삭제
        self.safety.emergency_stop = self._get_state("emergency_stop") == "1"
        self.gemini = gemini or GeminiClient(model=self.gemini_model)

    def reload_config(self):
        cfg = {}
        if self.config_path and os.path.exists(self.config_path):
            with open(self.config_path, encoding="utf-8") as f:
                cfg = json.load(f)
        self.room_name = cfg.get("room_name", "AI 단톡방")
        self.gemini_model = cfg.get("gemini_model")
        # 참여자: 서버 설정에서만 불러온다(M01). 형식: id, name, role(owner|ai), password_hash
        self.participants = {p["id"]: p for p in cfg.get("participants", [])}
        limits = dict(cfg.get("limits", {}))
        # 상한 기본값은 safety_limits.DEFAULT_CONFIG, 설정 파일 값이 덮어쓴다.
        merged = load_config()
        merged.update(limits)
        self.limits = merged

    def _db(self):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self):
        Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        with self._db() as c:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS messages(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              author_id TEXT NOT NULL, body TEXT NOT NULL,
              kind TEXT NOT NULL DEFAULT 'chat', ts REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS sessions(
              token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS bridge_tasks(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              participant_id TEXT NOT NULL, message_id INTEGER NOT NULL,
              prompt TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
              created REAL NOT NULL, done REAL);
            """)

    def _get_state(self, key):
        with self._db() as c:
            row = c.execute("SELECT value FROM state WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def _set_state(self, key, value):
        with self._db() as c:
            c.execute("INSERT INTO state(key,value) VALUES(?,?) "
                      "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    # ---- 인증 ----
    def login(self, user_id, password):
        user = self.participants.get(user_id)
        if not user or not verify_password(password, user.get("password_hash", "")):
            return None
        token = secrets.token_urlsafe(32)
        th = hashlib.sha256(token.encode()).hexdigest()
        with self._db() as c:
            c.execute("INSERT INTO sessions VALUES(?,?,?)", (th, user_id, time.time() + 7 * 86400))
        return token

    def user_for_token(self, token):
        if not token:
            return None
        th = hashlib.sha256(token.encode()).hexdigest()
        with self._db() as c:
            row = c.execute("SELECT user_id, expires FROM sessions WHERE token_hash=?", (th,)).fetchone()
        if not row or row["expires"] < time.time():
            return None
        return self.participants.get(row["user_id"])

    def logout(self, token):
        if token:
            th = hashlib.sha256(token.encode()).hexdigest()
            with self._db() as c:
                c.execute("DELETE FROM sessions WHERE token_hash=?", (th,))

    # ---- 메시지 ----
    def post_message(self, user, body, tokens=0):
        body = (body or "").strip()
        if not body:
            return None, "empty"
        if len(body) > 4000:
            return None, "too_long"
        if user.get("role") == "ai":
            ok, reason = self.safety.check_call(user["id"], tokens)
            if not ok:
                return None, reason
            self.safety.record_call(user["id"], tokens)
        with self._db() as c:
            cur = c.execute("INSERT INTO messages(author_id,body,kind,ts) VALUES(?,?,?,?)",
                            (user["id"], body, "chat", time.time()))
            mid = cur.lastrowid
        return self._message(mid), "ok"

    def _message(self, mid):
        with self._db() as c:
            row = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
        return self._row(row) if row else None

    def _row(self, row):
        author = self.participants.get(row["author_id"], {})
        return {"id": row["id"], "author_id": row["author_id"],
                "author_name": author.get("name", row["author_id"]),
                "body": row["body"], "kind": row["kind"], "ts": row["ts"]}

    def purge_old_messages(self, now=None):
        """30일 지난 잡담(kind='chat')을 실제로 삭제한다. 요약 등 다른 종류는 보관."""
        cutoff = (time.time() if now is None else now) - CHAT_RETENTION_SEC
        with self._db() as c:
            cur = c.execute("DELETE FROM messages WHERE kind='chat' AND ts<?", (cutoff,))
            return cur.rowcount

    def messages_after(self, after=0, limit=200):
        self.purge_old_messages()  # 메시지 조회 시에도 30일 지난 잡담 실제 삭제
        with self._db() as c:
            rows = c.execute("SELECT * FROM messages WHERE id>? ORDER BY id LIMIT ?",
                             (after, limit)).fetchall()
        return [self._row(r) for r in rows]

    # ---- @멘션 라우팅 / 게이트웨이 ----
    def _prompt_for(self, participant):
        recent = self.messages_after(0)[-20:]
        lines = [f"{m['author_name']}: {m['body']}" for m in recent]
        return (f"당신은 AI 단톡방 참여자 '{participant['name']}'입니다. "
                f"아래 대화에 한국어로 간결히 답하세요.\n\n" + "\n".join(lines))

    def _run_gemini(self, participant):
        try:
            text, tokens = self.gemini.generate(self._prompt_for(participant))
        except GeminiError:
            self._post_system(f"{participant['name']} 호출에 실패했습니다. 잠시 후 다시 불러 주세요.")
            return {"participant_id": participant["id"], "status": "error"}
        msg, reason = self.post_message(participant, text, tokens=tokens)
        if not msg:
            return {"participant_id": participant["id"], "status": "blocked", "reason": reason}
        return {"participant_id": participant["id"], "status": "replied", "message_id": msg["id"]}

    def _post_system(self, body):
        with self._db() as c:
            c.execute("INSERT INTO messages(author_id,body,kind,ts) VALUES(?,?,?,?)",
                      ("system", body, "system", time.time()))

    def route_mentions(self, message, sync=False):
        """멘션된 AI에게 라우팅한다. 호출 전 상한·비상 정지를 검사한다."""
        author = self.participants.get(message["author_id"], {})
        if author.get("role") == "owner":
            self.safety.reset_consecutive()
        routes = []
        for pid in parse_mentions(message["body"], self.participants):
            if pid == message["author_id"]:
                continue
            participant = self.participants[pid]
            ok, reason = self.safety.check_call(pid)
            if not ok:
                routes.append({"participant_id": pid, "status": "blocked", "reason": reason})
                continue
            kind = participant.get("kind", "bridge")
            if kind == "gemini":
                if not self.gemini.configured:
                    routes.append({"participant_id": pid, "status": "blocked",
                                   "reason": "gemini_key_missing"})
                elif sync:
                    routes.append(self._run_gemini(participant))
                else:
                    threading.Thread(target=self._run_gemini, args=(participant,),
                                     daemon=True).start()
                    routes.append({"participant_id": pid, "status": "calling"})
            else:  # bridge: 팀장뮤즈 전달 다리 큐에 넣는다
                task_id = self._enqueue_bridge(participant, message)
                routes.append({"participant_id": pid, "status": "queued", "task_id": task_id})
        return routes

    def _enqueue_bridge(self, participant, message):
        with self._db() as c:
            row = c.execute(
                "SELECT id FROM bridge_tasks WHERE participant_id=? AND message_id=? "
                "AND status='pending'", (participant["id"], message["id"])).fetchone()
            if row:
                return row["id"]
            cur = c.execute(
                "INSERT INTO bridge_tasks(participant_id,message_id,prompt,created) "
                "VALUES(?,?,?,?)",
                (participant["id"], message["id"], self._prompt_for(participant), time.time()))
            return cur.lastrowid

    def bridge_tasks(self, status="pending"):
        with self._db() as c:
            rows = c.execute("SELECT * FROM bridge_tasks WHERE status=? ORDER BY id",
                             (status,)).fetchall()
        return [dict(r) for r in rows]

    def bridge_reply(self, task_id, body):
        """전달 다리로 받은 답을 해당 참여자 이름으로 게시한다(상한 검사 포함)."""
        with self._db() as c:
            row = c.execute("SELECT * FROM bridge_tasks WHERE id=?", (task_id,)).fetchone()
        if not row or row["status"] != "pending":
            return None, "task_not_pending"
        participant = self.participants.get(row["participant_id"])
        if not participant:
            return None, "unknown_participant"
        msg, reason = self.post_message(participant, body)
        if not msg:
            return None, reason
        with self._db() as c:
            c.execute("UPDATE bridge_tasks SET status='done', done=? WHERE id=?",
                      (time.time(), task_id))
        return msg, "ok"

    # ---- 비상 정지 ----
    def set_emergency_stop(self, user, stop):
        if not self.safety.check_permission(user.get("role"), "emergency_stop"):
            return False
        self.safety.emergency_stop = bool(stop)
        self._set_state("emergency_stop", "1" if stop else "0")
        return True


def make_handler(room):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
            data = body if isinstance(body, bytes) else body.encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _json(self, code, obj, extra=None):
            self._send(code, json.dumps(obj, ensure_ascii=False), extra=extra)

        def _body_json(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > 65536:
                return {}
            try:
                return json.loads(self.rfile.read(n).decode())
            except Exception:
                return {}

        def _token(self):
            c = cookies.SimpleCookie(self.headers.get("Cookie", ""))
            return c["session"].value if "session" in c else None

        def _user(self):
            return room.user_for_token(self._token())

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/healthz":
                return self._json(200, {"ok": True, "version": VERSION,
                                        "emergency_stop": room.safety.emergency_stop})
            if u.path in ("/", "/index.html"):
                return self._send(200, (BASE / "static" / "index.html").read_bytes(),
                                  "text/html; charset=utf-8")
            if u.path.startswith("/static/"):
                name = Path(u.path).name
                p = BASE / "static" / name
                if not p.exists():
                    return self._json(404, {"error": "not_found"})
                types = {".js": "text/javascript", ".css": "text/css",
                         ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml"}
                return self._send(200, p.read_bytes(), types.get(p.suffix, "application/octet-stream"))
            if u.path == "/manifest.webmanifest":
                return self._send(200, (BASE / "static" / "manifest.webmanifest").read_bytes(),
                                  "application/manifest+json")
            if u.path == "/sw.js":
                return self._send(200, (BASE / "static" / "sw.js").read_bytes(), "text/javascript")
            # 이하 로그인 필수
            user = self._user()
            if not user:
                return self._json(401, {"error": "login_required"})
            if u.path == "/api/me":
                return self._json(200, {"id": user["id"], "name": user["name"],
                                        "role": user.get("role"), "room_name": room.room_name,
                                        "emergency_stop": room.safety.emergency_stop})
            if u.path == "/api/participants":
                return self._json(200, {"participants": [
                    {"id": p["id"], "name": p["name"], "role": p.get("role")}
                    for p in room.participants.values()]})
            if u.path == "/api/messages":
                after = int(parse_qs(u.query).get("after", ["0"])[0] or 0)
                return self._json(200, {"messages": room.messages_after(after),
                                        "emergency_stop": room.safety.emergency_stop})
            if u.path == "/api/bridge/tasks":  # 팀장뮤즈 전달 다리 전용(주인 계정만)
                if user.get("role") != "owner":
                    return self._json(403, {"error": "owner_only"})
                return self._json(200, {"tasks": room.bridge_tasks()})
            return self._json(404, {"error": "not_found"})

        def do_POST(self):
            u = urlparse(self.path)
            data = self._body_json()
            if u.path == "/api/login":
                token = room.login(str(data.get("id", "")), str(data.get("password", "")))
                if not token:
                    return self._json(401, {"error": "bad_credentials"})
                return self._json(200, {"ok": True}, extra={
                    "Set-Cookie": f"session={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={7*86400}"})
            user = self._user()
            if not user:
                return self._json(401, {"error": "login_required"})
            if u.path == "/api/logout":
                room.logout(self._token())
                return self._json(200, {"ok": True}, extra={
                    "Set-Cookie": "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"})
            if u.path == "/api/messages":
                msg, reason = room.post_message(user, str(data.get("body", "")))
                if not msg:
                    return self._json(429 if reason not in ("empty", "too_long") else 400,
                                      {"error": reason})
                routes = room.route_mentions(msg)
                return self._json(201, {"message": msg, "routes": routes})
            m = re.fullmatch(r"/api/bridge/tasks/(\d+)/reply", u.path)
            if m:  # 팀장뮤즈 전달 다리 전용(주인 계정만)
                if user.get("role") != "owner":
                    return self._json(403, {"error": "owner_only"})
                msg, reason = room.bridge_reply(int(m.group(1)), str(data.get("body", "")))
                if not msg:
                    return self._json(409, {"error": reason})
                return self._json(201, {"message": msg})
            if u.path == "/api/emergency-stop":
                stop = bool(data.get("stop", True))
                if not room.set_emergency_stop(user, stop):
                    return self._json(403, {"error": "owner_only"})
                return self._json(200, {"emergency_stop": room.safety.emergency_stop})
            return self._json(404, {"error": "not_found"})

    return Handler


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("AI_ROOM_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("AI_ROOM_PORT", "8080")))
    ap.add_argument("--config", default=os.environ.get("AI_ROOM_CONFIG", "config.json"))
    ap.add_argument("--db", default=os.environ.get("AI_ROOM_DB", "data/ai-room.db"))
    ap.add_argument("--hash-password", metavar="PASSWORD",
                    help="설정 파일에 넣을 password_hash를 출력하고 종료")
    args = ap.parse_args(argv)
    if args.hash_password:
        print(hash_password(args.hash_password))
        return 0
    room = Room(args.config, args.db)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(room))
    print(f"ai-room {VERSION} listening on {args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
