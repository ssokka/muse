"""ai-room: SQLite + 개인별 비밀번호 로그인 + PWA 화면.

0.4.1 UX 분리(참여자 모달·초대 탭·설정 전용·@전체). 0.4.0 1단계: 참여자를 DB participants 테이블로 이전(id, 표시명, @호출명,
배지색, kind=api/bridge, provider, model, 역할 프롬프트, 활성).
API 키는 DB에 Fernet 암호화 저장(마스터키 .env AI_ROOM_SECRET, 분실·변경 시
복호화 불가하므로 .env 백업 필수), 화면 재노출·Git 금지, 시험 호출 후 저장.
전달 다리 토큰은 해시만 저장하고 평문은 발급 직후 1회만 보여준다.
마이그레이션 전 기존 DB 백업 1부를 만들고 기존 참여자·대화를 무손실 유지한다.
피클 AI 상시 폴링 금지(0토큰 감시 스크립트만 허용) — 이 서버는 피클을 폴링하지 않는다.
상한값은 설정 파일의 limits에서 읽는다(코드 하드코딩 금지).
"""
import argparse, base64, io, struct, hashlib, hmac, json, os, re, secrets, shutil, sqlite3, sys, threading, time, zipfile
import xml.etree.ElementTree as ET
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs, unquote, quote

from safety_limits import Safety, load_config
from gateway import (PROVIDERS, ApiClient, ApiError, GeminiClient,
                     decrypt_api_key, encrypt_api_key, parse_mentions)

BASE = Path(__file__).resolve().parent
VERSION = "1.1.69"
CHANGELOG = "재생성·다른 AI 재질문·요약·첨부 독해·템플릿·사용량 그래프와 무료 한도 자동 멈춤·백업/복원·PWA 설치·오프라인 동기화를 추가했어요."
CHAT_RETENTION_SEC = 30 * 86400  # 잡담 30일 자동 삭제(AGENTS 확정본)
SECRET_WARNING = ("AI_ROOM_SECRET을 잃거나 바꾸면 저장된 API 키를 복호화할 수 없습니다. "
                  ".env를 반드시 백업하세요.")
# 0.9.0 파일 첨부: 개당 10MB, 허용 형식만, 실행 파일 차단
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
ATTACHMENT_MIME = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain",
    ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json",
    ".log": "text/plain", ".pdf": "application/pdf", ".zip": "application/zip",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4",
}
EXECUTABLE_EXTS = {".exe", ".dll", ".com", ".bat", ".cmd", ".sh", ".bash", ".zsh",
                   ".ps1", ".vbs", ".js", ".mjs", ".jar", ".msi", ".dmg", ".pkg",
                   ".deb", ".rpm", ".appimage", ".scr", ".hta", ".cpl", ".inf",
                   ".reg", ".wsf", ".jse", ".vbe", ".gadget", ".msp", ".psm1",
                   ".html", ".htm", ".svg", ".php", ".py", ".pl", ".rb", ".elf", ".so", ".bin"}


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


def public_participant(p, admin=False):
    """화면에 내보낼 참여자 정보. 키·토큰·비밀번호 해시는 절대 싣지 않는다."""
    out = {"id": p["id"], "name": p["name"], "mention_name": p.get("mention_name") or p["name"],
           "badge_color": p.get("badge_color") or "#364571", "role": p.get("role"),
           "kind": p.get("kind"), "active": bool(p.get("active", True))}
    if admin:
        out.update({"provider": p.get("provider"), "model": p.get("model"),
                    "role_prompt": p.get("role_prompt") or "",
                    "has_api_key": bool(p.get("api_key_enc")),
                    "has_bridge_token": bool(p.get("bridge_token_hash")), "temperature": p.get("temperature"), "memory_scope": p.get("memory_scope") or "recent", "memory_count": p.get("memory_count") or 20})
    return out


def totp_code(secret_b32, at=None):
    key=base64.b32decode(secret_b32)
    counter=int((at or time.time())//30)
    digest=hmac.new(key, struct.pack(">Q",counter), hashlib.sha1).digest()
    o=digest[-1]&0x0f
    return f"{(struct.unpack('>I',digest[o:o+4])[0]&0x7fffffff)%1000000:06d}"

def totp_verify(secret_b32, code):
    code=str(code or "").strip()
    return bool(secret_b32) and any(hmac.compare_digest(totp_code(secret_b32,time.time()+d*30),code) for d in (-1,0,1))


class Room:
    def __init__(self, config_path, db_path, gemini=None, api_client=None, secret=None):
        self.config_path = config_path
        self.db_path = db_path
        self.secret = secret if secret is not None else os.environ.get("AI_ROOM_SECRET", "")
        self.api_client = api_client or ApiClient()
        self.gemini = gemini  # 시험·호환용 주입. 없으면 ApiClient로 Gemini를 부른다.
        self._typing = {}       # participant_id -> {"started": ts, "expires": ts}
        self._cancel = {}       # participant_id -> threading.Event
        self._lock = threading.Lock()
        self.started_at = time.time()
        self.migration_backup = None
        self.uploads_dir = Path(db_path).parent / "uploads"
        self.reload_config()
        self.safety = Safety(self.limits)
        self._init_db()
        self._seed_participants()
        self._ensure_initial_membership()
        self._refresh_participants()
        self.purge_old_messages()  # 앱 시작 시 30일 지난 잡담 실제 삭제
        self.safety.emergency_stop = self._get_state("emergency_stop") == "1"
        self.auto_stopped = self._get_state("auto_stopped") == "1"
        for _k in ("free_daily_calls","free_daily_tokens"):
            _v=self._get_state(_k)
            if _v:
                try: self.limits[_k]=int(_v)
                except ValueError: pass
        _cl=self._get_state("consecutive_limit")
        if _cl:
            try: self.safety.config["consecutive_limit"]=int(_cl)
            except ValueError: pass

    def reload_config(self):
        cfg = {}
        if self.config_path and os.path.exists(self.config_path):
            with open(self.config_path, encoding="utf-8") as f:
                cfg = json.load(f)
        self.room_name = cfg.get("room_name", "AI 단톡방")
        self.gemini_model = cfg.get("gemini_model")
        self.typing_timeout_sec = int(cfg.get("typing_timeout_sec", 180))
        # 설정 파일 참여자는 첫 마이그레이션 때 DB로 옮기는 씨앗으로만 쓴다.
        self._config_participants = cfg.get("participants", [])
        limits = dict(cfg.get("limits", {}))
        merged = load_config()
        merged.update(limits)
        self.limits = merged

    def _db(self):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _backup_before_migration(self):
        """마이그레이션 대상 테이블이 없는 기존 DB면 마이그레이션 전에 백업 1부를 만든다(0.7.0 방별 참여자 포함)."""
        p = Path(self.db_path)
        if not p.exists() or p.stat().st_size == 0:
            return
        try:
            with sqlite3.connect(f"file:{p}?mode=ro", uri=True) as c:
                tables = {r[0] for r in c.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'")}
        except sqlite3.Error:
            return
        if not tables:
            return
        if "participants" in tables and "channel_participants" in tables:
            try:
                with sqlite3.connect(f"file:{p}?mode=ro", uri=True) as c:
                    mcols = {r[1] for r in c.execute("PRAGMA table_info(messages)")}
                if "reply_to_id" in mcols and "attachments" in tables:
                    return
            except sqlite3.Error:
                return
        stamp = time.strftime("%Y%m%d%H%M%S")
        dest = p.with_name(f"{p.name}.bak-{stamp}")
        n = 1
        while dest.exists():
            dest = p.with_name(f"{p.name}.bak-{stamp}-{n}")
            n += 1
        shutil.copy2(p, dest)
        self.migration_backup = str(dest)

    def _init_db(self):
        Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._backup_before_migration()
        # 0.7.0 이전 DB인지 먼저 본다: 방별 참여자 표가 없으면 기존 방 전부에
        # 기존 참여자를 그대로 넣어 무손실로 옮긴다(연결된 AI 유지).
        self._membership_migration = True
        _p = Path(self.db_path)
        if _p.exists() and _p.stat().st_size:
            try:
                with sqlite3.connect(f"file:{_p}?mode=ro", uri=True) as _c:
                    _tables = {r[0] for r in _c.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'")}
                self._membership_migration = "channel_participants" not in _tables
            except sqlite3.Error:
                pass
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
            CREATE TABLE IF NOT EXISTS participants(
              id TEXT PRIMARY KEY, name TEXT NOT NULL, mention_name TEXT NOT NULL,
              badge_color TEXT NOT NULL DEFAULT '#364571',
              role TEXT NOT NULL DEFAULT 'ai', kind TEXT NOT NULL DEFAULT 'bridge',
              provider TEXT, model TEXT, role_prompt TEXT NOT NULL DEFAULT '',
              active INTEGER NOT NULL DEFAULT 1,
              password_hash TEXT NOT NULL DEFAULT '',
              api_key_enc TEXT, bridge_token_hash TEXT,
              created REAL NOT NULL, updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS channels(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
              is_default INTEGER NOT NULL DEFAULT 0,
              created REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS channel_participants(
              channel_id INTEGER NOT NULL, participant_id TEXT NOT NULL,
              joined REAL NOT NULL,
              PRIMARY KEY(channel_id, participant_id));
            CREATE TABLE IF NOT EXISTS usage_events(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              participant_id TEXT NOT NULL, tokens INTEGER NOT NULL DEFAULT 0,
              ts REAL NOT NULL);
            """)
            cols=[r[1] for r in c.execute("PRAGMA table_info(participants)")]
            if "totp_secret_enc" not in cols:
                c.execute("ALTER TABLE participants ADD COLUMN totp_secret_enc TEXT")
            if "totp_pending_enc" not in cols:
                c.execute("ALTER TABLE participants ADD COLUMN totp_pending_enc TEXT")
            for _col,_ddl in (("temperature","REAL"),("memory_scope","TEXT"),("memory_count","INTEGER")):
                if _col not in cols: c.execute(f"ALTER TABLE participants ADD COLUMN {_col} {_ddl}")
            ccols=[r[1] for r in c.execute("PRAGMA table_info(channels)")]
            if "description" not in ccols:  # 1.1.64 새 채널 설명 저장
                c.execute("ALTER TABLE channels ADD COLUMN description TEXT NOT NULL DEFAULT ''")
            scols=[r[1] for r in c.execute("PRAGMA table_info(sessions)")]
            for _col,_ddl in (("created","REAL"),("device","TEXT")):
                if _col not in scols: c.execute(f"ALTER TABLE sessions ADD COLUMN {_col} {_ddl}")
            c.executescript("""
            CREATE TABLE IF NOT EXISTS login_history(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT,ok INTEGER,ts REAL,device TEXT);
            CREATE TABLE IF NOT EXISTS recovery_codes(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT,code_hash TEXT,used INTEGER DEFAULT 0,created REAL);
            CREATE TABLE IF NOT EXISTS reactions(message_id INTEGER,participant_id TEXT,emoji TEXT,ts REAL,PRIMARY KEY(message_id,participant_id,emoji));
            CREATE TABLE IF NOT EXISTS pinned_messages(channel_id INTEGER PRIMARY KEY,message_id INTEGER,pinned_by TEXT,ts REAL);
            CREATE TABLE IF NOT EXISTS read_state(user_id TEXT,channel_id INTEGER,last_read_id INTEGER DEFAULT 0,PRIMARY KEY(user_id,channel_id));
            CREATE TABLE IF NOT EXISTS invite_links(id INTEGER PRIMARY KEY AUTOINCREMENT,token_hash TEXT,channel_id INTEGER,expires REAL,used_by TEXT,created REAL);
            CREATE TABLE IF NOT EXISTS templates(id INTEGER PRIMARY KEY AUTOINCREMENT,owner_id TEXT NOT NULL,name TEXT NOT NULL,body TEXT NOT NULL,created REAL NOT NULL,updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS knowledge_items(id INTEGER PRIMARY KEY AUTOINCREMENT,channel_id INTEGER NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL DEFAULT '',body TEXT NOT NULL DEFAULT '',url TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL,created REAL NOT NULL,updated REAL NOT NULL);
            """)
            mcols=[r[1] for r in c.execute("PRAGMA table_info(messages)")]
            if "channel_id" not in mcols:
                c.execute("ALTER TABLE messages ADD COLUMN channel_id INTEGER")
            # 0.9.0 답장·수정·삭제
            for col, ddl in (("reply_to_id", "INTEGER"), ("edited_at", "REAL"),
                             ("deleted_at", "REAL"), ("updated_at", "REAL")):
                if col not in mcols:
                    c.execute(f"ALTER TABLE messages ADD COLUMN {col} {ddl}")
            c.execute("UPDATE messages SET updated_at=ts WHERE updated_at IS NULL")
            c.execute("""CREATE TABLE IF NOT EXISTS attachments(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              message_id INTEGER, uploader_id TEXT NOT NULL,
              filename TEXT NOT NULL, stored_name TEXT NOT NULL,
              size INTEGER NOT NULL, mime TEXT NOT NULL, created REAL NOT NULL)""")
            # 0.9.0 FTS5 검색(한국어 부분 검색용 trigram, 없으면 unicode61)
            has_fts = c.execute("SELECT 1 FROM sqlite_master WHERE type='table' "
                                "AND name='messages_fts'").fetchone()
            if not has_fts:
                try:
                    c.execute("CREATE VIRTUAL TABLE messages_fts USING fts5("
                              "body, content='messages', content_rowid='id', "
                              "tokenize='trigram')")
                except sqlite3.Error:
                    c.execute("CREATE VIRTUAL TABLE messages_fts USING fts5("
                              "body, content='messages', content_rowid='id')")
                c.execute("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
            c.executescript("""
            CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
              INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
            END;
            CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, body)
                VALUES('delete', old.id, old.body);
            END;
            CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF body ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, body)
                VALUES('delete', old.id, old.body);
              INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
            END;
            """)
            # 1.1.55: 기본 채널을 일반 방으로 전환(삭제 없음), 자동 생성 중단.
            # 채널 없는 메시지는 옛 기본 채널이 있으면 그 방으로, 없으면 NULL 보관.
            row=c.execute("SELECT id FROM channels WHERE is_default=1 ORDER BY id LIMIT 1").fetchone()
            if row is not None:
                c.execute("UPDATE messages SET channel_id=? WHERE channel_id IS NULL", (row[0],))
                c.execute("UPDATE channels SET is_default=0 WHERE is_default=1")
            if self._membership_migration:
                # 기존 방·기존 참여자 연결을 그대로 보존한다(무손실 마이그레이션).
                c.execute("INSERT OR IGNORE INTO channel_participants"
                          "(channel_id,participant_id,joined) "
                          "SELECT ch.id,p.id,? FROM channels ch CROSS JOIN participants p",
                          (time.time(),))

    def _seed_participants(self):
        """DB가 비어 있으면 설정 파일 참여자를 무손실로 옮긴다(기존 4명·히스토리 유지)."""
        with self._db() as c:
            if c.execute("SELECT COUNT(*) FROM participants").fetchone()[0]:
                return
            now = time.time()
            for i, p in enumerate(self._config_participants):
                role = p.get("role", "ai")
                kind = p.get("kind", "bridge")
                provider = model = None
                if role == "owner":
                    kind = "owner"
                elif kind == "gemini":  # 0.3.0 형식 -> api형으로 이전
                    kind, provider = "api", "gemini"
                    model = p.get("model") or self.gemini_model or PROVIDERS["gemini"]["default_model"]
                elif kind == "api":
                    provider = p.get("provider") or "gemini"
                    model = p.get("model") or PROVIDERS.get(provider, {}).get("default_model")
                api_key_enc = None
                # 기존 .env Gemini 키가 있고 마스터키가 있으면 암호화해 DB로 옮긴다.
                if provider == "gemini" and self.secret and os.environ.get("GEMINI_API_KEY"):
                    try:
                        api_key_enc = encrypt_api_key(self.secret, os.environ["GEMINI_API_KEY"])
                    except ApiError:
                        api_key_enc = None
                c.execute(
                    "INSERT OR IGNORE INTO participants(id,name,mention_name,badge_color,role,"
                    "kind,provider,model,role_prompt,active,password_hash,api_key_enc,created,updated)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (p["id"], p.get("name", p["id"]), p.get("mention_name") or p.get("name", p["id"]),
                     p.get("badge_color") or "#364571", role, kind, provider, model,
                     p.get("role_prompt", ""), 1 if p.get("active", True) else 0,
                     p.get("password_hash", ""), api_key_enc, now + i * 0.001, now))

    def _ensure_initial_membership(self):
        """새 DB(씨앗 참여자)면 기본 방에 전원을 넣는다. 이미 있으면 건드리지 않는다."""
        with self._db() as c:
            if c.execute("SELECT COUNT(*) FROM channel_participants").fetchone()[0]:
                return
            row = c.execute("SELECT id FROM channels ORDER BY id LIMIT 1").fetchone()
            if row:
                c.execute("INSERT OR IGNORE INTO channel_participants"
                          "(channel_id,participant_id,joined) "
                          "SELECT ?,id,? FROM participants", (row[0], time.time()))

    def _refresh_participants(self):
        with self._db() as c:
            rows = c.execute("SELECT * FROM participants ORDER BY role != 'owner', created, id").fetchall()
        self.participants = {}
        for r in rows:
            p = dict(r)
            p["active"] = bool(p["active"])
            self.participants[p["id"]] = p

    def _get_state(self, key):
        with self._db() as c:
            row = c.execute("SELECT value FROM state WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def _set_state(self, key, value):
        with self._db() as c:
            c.execute("INSERT INTO state(key,value) VALUES(?,?) "
                      "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    # ---- 인증 ----
    def _record_login(self,user_id,ok,device=""):
        try:
            with self._db() as c: c.execute("INSERT INTO login_history(user_id,ok,ts,device) VALUES(?,?,?,?)",(user_id,1 if ok else 0,time.time(),str(device)[:120]))
        except Exception: pass
    def _use_recovery_code(self,user_id,code):
        if not code: return False
        h=hashlib.sha256(str(code).strip().upper().encode()).hexdigest()
        with self._db() as c:
            row=c.execute("SELECT id FROM recovery_codes WHERE user_id=? AND code_hash=? AND used=0",(user_id,h)).fetchone()
            if not row: return False
            c.execute("UPDATE recovery_codes SET used=1 WHERE id=?",(row[0],)); return True
    def login(self, user_id, password, otp=None, device=""):
        user = self.participants.get(user_id)
        if not user or not user.get("active", True) or not verify_password(password, user.get("password_hash", "")):
            self._record_login(user_id,False,device); return None
        if user.get("totp_secret_enc"):
            try: sec=decrypt_api_key(self.secret,user["totp_secret_enc"])
            except Exception: sec=None
            if not (sec and totp_verify(sec, otp)) and not self._use_recovery_code(user_id,otp):
                self._record_login(user_id,False,device); return None
        token = secrets.token_urlsafe(32); th = hashlib.sha256(token.encode()).hexdigest()
        with self._db() as c:
            c.execute("INSERT INTO sessions(token_hash,user_id,expires,created,device) VALUES(?,?,?,?,?)",(th,user_id,time.time()+7*86400,time.time(),str(device)[:120]))
        self._record_login(user_id,True,device); return token
    def recovery_codes_generate(self,user,data):
        if not verify_password(str(data.get("current_password","")),user.get("password_hash","")): raise ValueError("current_password_wrong")
        codes=["-".join(secrets.token_hex(2).upper() for _ in range(2)) for _ in range(8)]
        with self._db() as c:
            c.execute("DELETE FROM recovery_codes WHERE user_id=?",(user["id"],))
            for code in codes: c.execute("INSERT INTO recovery_codes(user_id,code_hash,used,created) VALUES(?,?,0,?)",(user["id"],hashlib.sha256(code.encode()).hexdigest(),time.time()))
        return {"recovery_codes":codes}
    def login_history(self,user,limit=50):
        with self._db() as c: rows=c.execute("SELECT ok,ts,device FROM login_history WHERE user_id=? ORDER BY id DESC LIMIT ?",(user["id"],limit)).fetchall()
        return [{"ok":bool(r[0]),"ts":r[1],"device":r[2] or ""} for r in rows]
    def sessions_list(self,user,current_token=None):
        cur=hashlib.sha256(current_token.encode()).hexdigest() if current_token else ""
        with self._db() as c: rows=c.execute("SELECT token_hash,expires,created,device FROM sessions WHERE user_id=? ORDER BY created DESC",(user["id"],)).fetchall()
        return [{"current":r[0]==cur,"expires":r[1],"created":r[2],"device":r[3] or ""} for r in rows]
    def logout_others(self,user,current_token):
        cur=hashlib.sha256((current_token or "").encode()).hexdigest()
        with self._db() as c: cur2=c.execute("DELETE FROM sessions WHERE user_id=? AND token_hash!=?",(user["id"],cur))
        return {"logged_out":cur2.rowcount}
    def password_reset(self,user_id,recovery_code,new_password):
        user=self.participants.get(user_id)
        if not user or len(str(new_password))<4: raise ValueError("bad_reset")
        if not self._use_recovery_code(user_id,recovery_code): raise ValueError("recovery_code_wrong")
        with self._db() as c:
            c.execute("UPDATE participants SET password_hash=?,updated=? WHERE id=?",(hash_password(str(new_password)),time.time(),user_id))
            c.execute("DELETE FROM sessions WHERE user_id=?",(user_id,))
        self._refresh_participants(); return {"ok":True}
    def invite_link_create(self,user,channel_id):
        if user.get("role")!="owner": raise ValueError("owner_only")
        token=secrets.token_urlsafe(24)
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channels WHERE id=?",(channel_id,)).fetchone(): raise ValueError("unknown_channel")
            c.execute("INSERT INTO invite_links(token_hash,channel_id,expires,created) VALUES(?,?,?,?)",(hashlib.sha256(token.encode()).hexdigest(),channel_id,time.time()+7*86400,time.time()))
        return {"invite_token":token,"channel_id":channel_id,"expires_in_sec":7*86400}
    def invite_link_redeem(self,user,token):
        h=hashlib.sha256(str(token).encode()).hexdigest()
        with self._db() as c:
            row=c.execute("SELECT id,channel_id,expires,used_by FROM invite_links WHERE token_hash=?",(h,)).fetchone()
            if not row or row[3] or row[2]<time.time(): raise ValueError("invite_invalid")
            c.execute("INSERT OR IGNORE INTO channel_participants(channel_id,participant_id,joined) VALUES(?,?,?)",(row[1],user["id"],time.time()))
            c.execute("UPDATE invite_links SET used_by=? WHERE id=?",(user["id"],row[0]))
        return {"channel_id":row[1],"joined":True}
    def limits_settings(self):
        return {"consecutive_limit":self.safety.config.get("consecutive_limit"),"cooldown_sec":self.safety.config.get("cooldown_sec"),
                "free_daily_calls":self.limits.get("free_daily_calls", self.limits.get("daily_total")),
                "free_daily_tokens":self.limits.get("free_daily_tokens", self.limits.get("daily_tokens_total")),
                "auto_stopped":getattr(self,"auto_stopped",False)}
    def update_limits_settings(self,user,data):
        if user.get("role")!="owner": raise ValueError("owner_only")
        if "consecutive_limit" in data:
            v=int(data["consecutive_limit"])
            if not 1<=v<=50: raise ValueError("bad_consecutive_limit")
            self.safety.config["consecutive_limit"]=v; self._set_state("consecutive_limit",str(v))
        for k in ("free_daily_calls","free_daily_tokens"):
            if k in data and data[k] is not None:
                v=int(data[k])
                if v<0: raise ValueError("bad_"+k)
                self.limits[k]=v; self._set_state(k,str(v))
        self.check_free_limit()  # 한도 상향 시 자동 멈춤 즉시 해제 판정(1.1.55)
        return self.limits_settings()

    def user_for_token(self, token):
        if not token:
            return None
        th = hashlib.sha256(token.encode()).hexdigest()
        with self._db() as c:
            row = c.execute("SELECT user_id, expires FROM sessions WHERE token_hash=?", (th,)).fetchone()
        if not row or row["expires"] < time.time():
            return None
        user = self.participants.get(row["user_id"])
        return user if user and user.get("active", True) else None

    def logout(self, token):
        if token:
            th = hashlib.sha256(token.encode()).hexdigest()
            with self._db() as c:
                c.execute("DELETE FROM sessions WHERE token_hash=?", (th,))

    def participant_for_bridge_token(self, token):
        """전달 다리 토큰(해시 대조)으로 참여자를 찾는다. 평문은 저장하지 않는다."""
        if not token:
            return None
        th = hashlib.sha256(token.encode()).hexdigest()
        for p in self.participants.values():
            if p.get("bridge_token_hash") and hmac.compare_digest(p["bridge_token_hash"], th) \
                    and p.get("active", True):
                return p
        return None

    # ---- 참여자 관리 (주인만) ----
    def _validate_participant(self, data, existing=None):
        p = dict(existing or {})
        for key in ("name", "mention_name", "badge_color", "kind", "provider",
                    "model", "role_prompt"):
            if key in data and data[key] is not None:
                p[key] = str(data[key]).strip()
        if "active" in data:
            p["active"] = bool(data["active"])
        if "temperature" in data and data["temperature"] is not None:
            p["temperature"]=float(data["temperature"])
            if not 0<=p["temperature"]<=2: raise ValueError("bad_temperature")
        if "memory_scope" in data and data["memory_scope"] is not None:
            if data["memory_scope"] not in ("none","recent","all"): raise ValueError("bad_memory_scope")
            p["memory_scope"]=data["memory_scope"]
        if "memory_count" in data and data["memory_count"] is not None:
            p["memory_count"]=int(data["memory_count"])
            if not 0<=p["memory_count"]<=200: raise ValueError("bad_memory_count")
        if not p.get("name"):
            raise ValueError("name_required")
        p["mention_name"] = p.get("mention_name") or p["name"]
        if re.search(r"[\s@]", p["mention_name"]):
            raise ValueError("bad_mention_name")
        if p["mention_name"] == "전체":  # @전체는 활성 AI 모두 호출 예약어
            raise ValueError("mention_name_reserved")
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", p.get("badge_color") or "#364571"):
            raise ValueError("bad_badge_color")
        if p.get("role") != "owner":
            if p.get("kind") not in ("api", "bridge"):
                raise ValueError("bad_kind")
            if p["kind"] == "api":
                if p.get("provider") not in PROVIDERS:
                    raise ValueError("bad_provider")
                p["model"] = p.get("model") or PROVIDERS[p["provider"]]["default_model"]
            else:
                p["provider"] = p.get("provider") or None
                p["model"] = p.get("model") or None
        # 호출명 중복 금지(자기 자신 제외)
        for other in self.participants.values():
            if other["id"] != p.get("id") and \
                    (other.get("mention_name") or other["name"]) == p["mention_name"]:
                raise ValueError("mention_name_taken")
        return p

    def _save_api_key(self, participant, plain_key):
        """시험 호출에 성공한 키만 Fernet 암호화해 저장한다."""
        if not self.secret:
            raise ValueError("secret_missing")
        try:
            self.api_client.test(participant["provider"], participant.get("model"), plain_key)
        except ApiError as e:
            raise ValueError(f"api_key_test_failed:{e}") from None
        try:
            return encrypt_api_key(self.secret, plain_key)
        except ApiError as e:
            raise ValueError(str(e)) from None

    def create_participant(self, data):
        pid = str(data.get("id", "")).strip()
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", pid):
            raise ValueError("bad_id")
        if pid in self.participants:
            raise ValueError("id_taken")
        p = self._validate_participant(data, {"id": pid, "role": "ai", "active": True,
                                              "badge_color": "#364571", "role_prompt": ""})
        api_key_enc = None
        if data.get("api_key"):
            if p["kind"] != "api":
                raise ValueError("api_key_for_api_only")
            api_key_enc = self._save_api_key(p, str(data["api_key"]))
        password_hash = hash_password(str(data["password"])) if data.get("password") else ""
        now = time.time()
        channel_id = data.get("channel_id")
        with self._db() as c:
            if channel_id is None:
                row = c.execute("SELECT channel_id FROM channel_participants WHERE participant_id=? ORDER BY channel_id LIMIT 1",(user["id"],)).fetchone() if False else c.execute("SELECT id FROM channels ORDER BY id LIMIT 1").fetchone()
                channel_id = row[0] if row else None
            elif not c.execute("SELECT 1 FROM channels WHERE id=?", (channel_id,)).fetchone():
                raise ValueError("unknown_channel")
            c.execute(
                "INSERT INTO participants(id,name,mention_name,badge_color,role,kind,provider,"
                "model,role_prompt,active,password_hash,api_key_enc,created,updated)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (pid, p["name"], p["mention_name"], p["badge_color"], "ai", p["kind"],
                 p.get("provider"), p.get("model"), p.get("role_prompt", ""),
                 1 if p.get("active", True) else 0, password_hash, api_key_enc, now, now))
            if channel_id is not None:  # 초대한 방에만 들어간다(다른 방에는 안 들어감)
                c.execute("INSERT OR IGNORE INTO channel_participants"
                          "(channel_id,participant_id,joined) VALUES(?,?,?)",
                          (channel_id, pid, now))
        self._refresh_participants()
        return public_participant(self.participants[pid], admin=True)

    def update_participant(self, pid, data):
        existing = self.participants.get(pid)
        if not existing:
            raise ValueError("unknown_participant")
        p = self._validate_participant(data, existing)
        api_key_enc = existing.get("api_key_enc")
        if data.get("clear_api_key"):
            api_key_enc = None
        if data.get("api_key"):
            if p.get("kind") != "api":
                raise ValueError("api_key_for_api_only")
            api_key_enc = self._save_api_key(p, str(data["api_key"]))
        password_hash = existing.get("password_hash", "")
        if data.get("password"):
            password_hash = hash_password(str(data["password"]))
        with self._db() as c:
            c.execute(
                "UPDATE participants SET name=?,mention_name=?,badge_color=?,kind=?,provider=?,"
                "model=?,role_prompt=?,active=?,password_hash=?,api_key_enc=?,temperature=?,memory_scope=?,memory_count=?,updated=? WHERE id=?",
                (p["name"], p["mention_name"], p["badge_color"], p["kind"], p.get("provider"),
                 p.get("model"), p.get("role_prompt", ""), 1 if p.get("active", True) else 0,
                 password_hash, api_key_enc, p.get("temperature"), p.get("memory_scope") or "recent", p.get("memory_count") or 20, time.time(), pid))
        self._refresh_participants()
        return public_participant(self.participants[pid], admin=True)

    def update_own_account(self, user, data):
        """계정 아이디·비밀번호 변경. 현재 비밀번호 확인 필수."""
        if not verify_password(str(data.get("current_password","")), user.get("password_hash","")):
            raise ValueError("current_password_wrong")
        new_id=str(data.get("id",user["id"])).strip()
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", new_id):
            raise ValueError("bad_id")
        if new_id!=user["id"] and new_id in self.participants:
            raise ValueError("id_taken")
        pw_hash=user.get("password_hash","")
        if data.get("new_password"):
            if len(str(data["new_password"]))<4: raise ValueError("password_too_short")
            pw_hash=hash_password(str(data["new_password"]))
        with self._db() as c:
            c.execute("UPDATE participants SET id=?,password_hash=?,updated=? WHERE id=?",(new_id,pw_hash,time.time(),user["id"]))
            c.execute("UPDATE messages SET author_id=? WHERE author_id=?",(new_id,user["id"]))
            c.execute("UPDATE sessions SET user_id=? WHERE user_id=?",(new_id,user["id"]))
            c.execute("UPDATE channel_participants SET participant_id=? WHERE participant_id=?",(new_id,user["id"]))
            c.execute("UPDATE bridge_tasks SET participant_id=? WHERE participant_id=?",(new_id,user["id"]))
            c.execute("UPDATE usage_events SET participant_id=? WHERE participant_id=?",(new_id,user["id"]))
            c.execute("UPDATE attachments SET uploader_id=? WHERE uploader_id=?",(new_id,user["id"]))
        self._refresh_participants()
        return public_participant(self.participants[new_id], admin=True)

    def totp_setup(self, user, data):
        if not verify_password(str(data.get("current_password","")), user.get("password_hash","")):
            raise ValueError("current_password_wrong")
        if not self.secret: raise ValueError("secret_missing")
        sec=base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")
        with self._db() as c:
            c.execute("UPDATE participants SET totp_pending_enc=? WHERE id=?",(encrypt_api_key(self.secret,sec),user["id"]))
        self._refresh_participants()
        return {"secret":sec,"otpauth":f"otpauth://totp/ai-room:{user['id']}?secret={sec}&issuer=ai-room"}

    def totp_confirm(self, user, data):
        if not user.get("totp_pending_enc"): raise ValueError("totp_not_pending")
        sec=decrypt_api_key(self.secret,user["totp_pending_enc"])
        if not totp_verify(sec,data.get("code")): raise ValueError("totp_code_wrong")
        with self._db() as c:
            c.execute("UPDATE participants SET totp_secret_enc=?,totp_pending_enc=NULL WHERE id=?",(user["totp_pending_enc"],user["id"]))
        self._refresh_participants(); return {"totp_enabled":True}

    def totp_disable(self, user, data):
        if not verify_password(str(data.get("current_password","")), user.get("password_hash","")):
            raise ValueError("current_password_wrong")
        with self._db() as c:
            c.execute("UPDATE participants SET totp_secret_enc=NULL,totp_pending_enc=NULL WHERE id=?",(user["id"],))
        self._refresh_participants(); return {"totp_enabled":False}

    def update_own_profile(self, user, data):
        """본인 이름·프로필(표시명, @호출명, 배지색) 변경."""
        allowed = {k: data[k] for k in ("name", "mention_name", "badge_color") if k in data}
        if not allowed:
            raise ValueError("nothing_to_update")
        return self.update_participant(user["id"], allowed)

    def bridge_guide(self, participant):
        return (
            f"전달 다리 안내 ({participant['name']}, @{participant.get('mention_name') or participant['name']})\n"
            "1. 작업 조회: GET /api/bridge/tasks  (헤더 X-Bridge-Token: 발급 토큰)\n"
            "2. 답 게시: POST /api/bridge/tasks/<작업번호>/reply  "
            "본문 {\"body\": \"답 내용\"}  (같은 헤더)\n"
            "토큰 평문은 발급 직후 1회만 표시됩니다. 잃으면 새로 발급하세요(기존 토큰은 무효).")

    def rotate_bridge_token(self, pid):
        """토큰을 새로 발급한다. 평문은 이 응답에서 1회만, DB에는 해시만 남는다."""
        p = self.participants.get(pid)
        if not p:
            raise ValueError("unknown_participant")
        if p.get("kind") != "bridge":
            raise ValueError("bridge_only")
        token = secrets.token_urlsafe(32)
        th = hashlib.sha256(token.encode()).hexdigest()
        with self._db() as c:
            c.execute("UPDATE participants SET bridge_token_hash=?,updated=? WHERE id=?",
                      (th, time.time(), pid))
        self._refresh_participants()
        return {"participant_id": pid, "token_once": token,
                "guide": self.bridge_guide(self.participants[pid])}

    # ---- 방(채널) ----
    def channel_member_ids(self, channel_id):
        with self._db() as c:
            rows=c.execute("SELECT participant_id FROM channel_participants "
                           "WHERE channel_id=? ORDER BY joined, participant_id",
                           (channel_id,)).fetchall()
        return [r[0] for r in rows]

    def is_channel_member(self, channel_id, participant_id):
        with self._db() as c:
            return bool(c.execute("SELECT 1 FROM channel_participants "
                                  "WHERE channel_id=? AND participant_id=?",
                                  (channel_id, participant_id)).fetchone())

    def list_channels(self, user=None):
        with self._db() as c:
            rows=c.execute("SELECT * FROM channels ORDER BY is_default DESC, id").fetchall()
            members={}
            for cid,pid in c.execute("SELECT channel_id,participant_id FROM "
                                     "channel_participants ORDER BY joined, participant_id"):
                members.setdefault(cid,[]).append(pid)
        unread={}
        if user is not None:
            with self._db() as c:
                for cid,n in c.execute(
                    "SELECT m.channel_id, COUNT(*) FROM messages m "
                    "JOIN channel_participants cp ON cp.channel_id=m.channel_id AND cp.participant_id=? "
                    "LEFT JOIN read_state rs ON rs.user_id=? AND rs.channel_id=m.channel_id "
                    "WHERE m.id > COALESCE(rs.last_read_id,0) AND m.author_id != ? "
                    "AND m.author_id != 'system' AND COALESCE(m.kind,'chat') != 'system' "
                    "GROUP BY m.channel_id", (user["id"],user["id"],user["id"])):
                    unread[cid]=n
        pinned={}
        with self._db() as c:
            for cid,mid,body in c.execute(
                "SELECT p.channel_id,p.message_id,m.body FROM pinned_messages p "
                "JOIN messages m ON m.id=p.message_id WHERE m.deleted_at IS NULL"):
                pinned[cid]={"message_id":mid,"preview":(body or "")[:50]}
        out=[{"id":r["id"],"name":r["name"],"description":(r["description"] or ""),
              "is_default":bool(r["is_default"]),
              "pinned":pinned.get(r["id"]),
              "member_ids":members.get(r["id"],[]),
              "unread":unread.get(r["id"],0),
              "member_count":len(members.get(r["id"],[]))} for r in rows]
        if user is not None and user.get("role") != "owner":
            out=[c for c in out if user["id"] in c["member_ids"]]
        return out

    def rename_channel(self, user, channel_id, name):
        name=(name or "").strip()
        if not name: raise ValueError("empty_name")
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channel_participants WHERE channel_id=? AND participant_id=?",(channel_id,user["id"])).fetchone() and user.get("role")!="owner":
                raise ValueError("not_channel_member")
            c.execute("UPDATE channels SET name=? WHERE id=?",(name,channel_id))
        return {"id":channel_id,"name":name}

    def leave_channel(self, user, channel_id):
        with self._db() as c:
            c.execute("DELETE FROM channel_participants WHERE channel_id=? AND participant_id=?",(channel_id,user["id"]))
        return {"left":channel_id}

    def set_pin(self, user, channel_id, message_id):
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channel_participants WHERE channel_id=? AND participant_id=?",
                             (channel_id,user["id"])).fetchone() and user.get("role")!="owner":
                raise ValueError("not_channel_member")
            row=c.execute("SELECT body FROM messages WHERE id=? AND channel_id=? AND deleted_at IS NULL",
                          (message_id,channel_id)).fetchone()
            if not row:
                raise ValueError("unknown_message")
            c.execute("INSERT INTO pinned_messages(channel_id,message_id,pinned_by,ts) VALUES(?,?,?,?) "
                      "ON CONFLICT(channel_id) DO UPDATE SET message_id=excluded.message_id,pinned_by=excluded.pinned_by,ts=excluded.ts",
                      (channel_id,message_id,user["id"],time.time()))
        return {"channel_id":channel_id,"pinned":{"message_id":message_id,"preview":(row[0] or "")[:50]}}

    def clear_pin(self, user, channel_id):
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channel_participants WHERE channel_id=? AND participant_id=?",
                             (channel_id,user["id"])).fetchone() and user.get("role")!="owner":
                raise ValueError("not_channel_member")
            c.execute("DELETE FROM pinned_messages WHERE channel_id=?",(channel_id,))
        return {"channel_id":channel_id,"pinned":None}

    def mark_read(self, user, channel_id):
        with self._db() as c:
            mx=c.execute("SELECT COALESCE(MAX(id),0) FROM messages WHERE channel_id=?",(channel_id,)).fetchone()[0]
            c.execute("INSERT INTO read_state(user_id,channel_id,last_read_id) VALUES(?,?,?) "
                      "ON CONFLICT(user_id,channel_id) DO UPDATE SET last_read_id=excluded.last_read_id",
                      (user["id"],channel_id,mx))
        return {"channel_id":channel_id,"last_read_id":mx,"unread":0}

    def invite_to_channel(self, user, channel_id, participant_id):
        """기존 AI를 이 방에 초대한다. 주인만, 이미 있으면 그대로 둔다."""
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        if participant_id not in self.participants:
            raise ValueError("unknown_participant")
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channels WHERE id=?", (channel_id,)).fetchone():
                raise ValueError("unknown_channel")
            cur=c.execute("INSERT OR IGNORE INTO channel_participants"
                          "(channel_id,participant_id,joined) VALUES(?,?,?)",
                          (channel_id, participant_id, time.time()))
        return {"channel_id":channel_id,"participant_id":participant_id,
                "joined":bool(cur.rowcount),
                "member_ids":self.channel_member_ids(channel_id)}

    def delete_participant(self, user, participant_id):
        """등록된 AI를 완전히 삭제한다. 주인만, 주인 계정은 삭제 불가.
        방 참여 기록도 지우고, 지난 메시지는 그대로 둔다."""
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        p = self.participants.get(participant_id)
        if not p:
            raise ValueError("unknown_participant")
        if p.get("role") == "owner":
            raise ValueError("owner_undeletable")
        with self._db() as c:
            c.execute("DELETE FROM channel_participants WHERE participant_id=?", (participant_id,))
            c.execute("DELETE FROM participants WHERE id=?", (participant_id,))
        self._refresh_participants()
        return {"deleted": participant_id}

    def remove_from_channel(self, user, channel_id, participant_id):
        """AI를 이 방에서 내보낸다(계정·다른 방은 그대로). 주인은 내보낼 수 없다."""
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        p=self.participants.get(participant_id)
        if not p:
            raise ValueError("unknown_participant")
        if p.get("role") == "owner":
            raise ValueError("owner_unremovable")
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channels WHERE id=?", (channel_id,)).fetchone():
                raise ValueError("unknown_channel")
            cur=c.execute("DELETE FROM channel_participants "
                          "WHERE channel_id=? AND participant_id=?",
                          (channel_id, participant_id))
        return {"channel_id":channel_id,"participant_id":participant_id,
                "removed":bool(cur.rowcount),
                "member_ids":self.channel_member_ids(channel_id)}

    def default_channel_id(self):
        with self._db() as c:
            row=c.execute("SELECT id FROM channels ORDER BY id LIMIT 1").fetchone()
        return row["id"] if row else None

    def create_channel(self, user, name, description=""):
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        name=(name or "").strip()
        description=(description or "").strip()
        if not name or len(name)>50:
            raise ValueError("bad_channel_name")
        if len(description)>255:
            raise ValueError("bad_channel_description")
        with self._db() as c:
            if c.execute("SELECT 1 FROM channels WHERE name=?", (name,)).fetchone():
                raise ValueError("channel_exists")
            cur=c.execute("INSERT INTO channels(name,description,is_default,created) VALUES(?,?,0,?)",
                          (name, description, time.time()))
            cid=cur.lastrowid
            # 새 방은 주인 혼자 있는 빈 방으로 시작한다. AI는 초대해서 불러온다.
            c.execute("INSERT OR IGNORE INTO channel_participants"
                      "(channel_id,participant_id,joined) VALUES(?,?,?)",
                      (cid, user["id"], time.time()))
            if c.execute("SELECT COUNT(*) FROM channels").fetchone()[0] == 1:
                c.execute("UPDATE messages SET channel_id=? WHERE channel_id IS NULL", (cid,))
        return {"id":cid,"name":name,"description":description,"is_default":False,
                "member_ids":[user["id"]],"member_count":1}

    def delete_channel(self, user, channel_id):
        """채널과 그 채널 메시지를 함께 삭제한다. 주인만, 확인 창을 거친다."""
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        with self._db() as c:
            row=c.execute("SELECT * FROM channels WHERE id=?", (channel_id,)).fetchone()
            if row is None:
                raise ValueError("unknown_channel")
            att_rows = c.execute(
                "SELECT stored_name FROM attachments WHERE message_id IN "
                "(SELECT id FROM messages WHERE channel_id=?)", (channel_id,)).fetchall()
            c.execute("DELETE FROM attachments WHERE message_id IN "
                      "(SELECT id FROM messages WHERE channel_id=?)", (channel_id,))
            c.execute("DELETE FROM bridge_tasks WHERE message_id IN "
                      "(SELECT id FROM messages WHERE channel_id=?)", (channel_id,))
            cur=c.execute("DELETE FROM messages WHERE channel_id=?", (channel_id,))
            deleted=cur.rowcount
            c.execute("DELETE FROM channel_participants WHERE channel_id=?", (channel_id,))
            c.execute("DELETE FROM channels WHERE id=?", (channel_id,))
        for (stored,) in att_rows:
            (self.uploads_dir / stored).unlink(missing_ok=True)
        return {"id":channel_id,"name":row["name"],"deleted_messages":deleted}

    # ---- 메시지 ----
    def post_message(self, user, body, tokens=0, channel_id=None,
                     reply_to_id=None, attachment_ids=None):
        body = (body or "").strip()
        attachment_ids = [int(a) for a in (attachment_ids or [])][:10]
        if not body and not attachment_ids:
            return None, "empty"
        if len(body) > 4000:
            return None, "too_long"
        _cid = channel_id if channel_id is not None else self.default_channel_id()
        if _cid is not None and not self.is_channel_member(_cid, user["id"]):
            # 방에 없는 참여자는 글도, 호출 상한 소모도 없다.
            with self._db() as c:
                if c.execute("SELECT 1 FROM channels WHERE id=?", (_cid,)).fetchone():
                    return None, "not_channel_member"
        if user.get("role") == "ai":
            if self.check_free_limit()["auto_stopped"]:
                return None, "free_limit_auto_stopped"
            ok, reason = self.safety.check_call(user["id"], tokens)
            if not ok:
                return None, reason
            self.safety.record_call(user["id"], tokens)
            with self._db() as c:
                c.execute("INSERT INTO usage_events(participant_id,tokens,ts) VALUES(?,?,?)",
                          (user["id"], int(tokens or 0), time.time()))
            self.check_free_limit()
        if channel_id is None:
            channel_id = self.default_channel_id()
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channels WHERE id=?", (channel_id,)).fetchone():
                return None, "unknown_channel"
            if not c.execute("SELECT 1 FROM channel_participants "
                             "WHERE channel_id=? AND participant_id=?",
                             (channel_id, user["id"])).fetchone():
                return None, "not_channel_member"
            if reply_to_id is not None:
                parent = c.execute("SELECT channel_id FROM messages WHERE id=?",
                                   (reply_to_id,)).fetchone()
                if not parent or parent[0] != channel_id:
                    return None, "bad_reply_target"
            now = time.time()
            cur = c.execute("INSERT INTO messages(author_id,body,kind,ts,channel_id,"
                            "reply_to_id,updated_at) VALUES(?,?,?,?,?,?,?)",
                            (user["id"], body, "chat", now, channel_id,
                             reply_to_id, now))
            mid = cur.lastrowid
            for aid in attachment_ids:  # 내가 올린 미첨부 파일만 붙인다
                cur2 = c.execute("UPDATE attachments SET message_id=? WHERE id=? "
                                 "AND uploader_id=? AND message_id IS NULL",
                                 (mid, aid, user["id"]))
                if not cur2.rowcount:
                    c.execute("DELETE FROM messages WHERE id=?", (mid,))
                    return None, "bad_attachment"
        return self._message(mid), "ok"

    def _message(self, mid):
        with self._db() as c:
            row = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
        return self._row(row) if row else None

    def _attachments_for(self, mid):
        with self._db() as c:
            rows = c.execute("SELECT id,filename,size,mime FROM attachments "
                             "WHERE message_id=? ORDER BY id", (mid,)).fetchall()
        return [{"id": r["id"], "filename": r["filename"], "size": r["size"],
                 "mime": r["mime"],
                 "download_url": f"/api/attachments/{r['id']}"} for r in rows]

    def _reactions_for(self, mid):
        with self._db() as c:
            rows=c.execute("SELECT emoji,participant_id FROM reactions WHERE message_id=? ORDER BY ts",(mid,)).fetchall()
        grouped={}
        for r in rows:
            name=self.participants.get(r["participant_id"],{}).get("name",r["participant_id"])
            grouped.setdefault(r["emoji"],[]).append(name)
        return [{"emoji":e,"count":len(names),"names":names} for e,names in grouped.items()]

    def toggle_reaction(self, user, mid, emoji):
        if emoji not in ("👍","❤️","😂","🎉","👀"):
            raise ValueError("bad_emoji")
        with self._db() as c:
            row=c.execute("SELECT channel_id,deleted_at FROM messages WHERE id=?",(mid,)).fetchone()
            if not row or row["deleted_at"]:
                raise ValueError("unknown_message")
            if not c.execute("SELECT 1 FROM channel_participants WHERE channel_id=? AND participant_id=?",
                             (row["channel_id"],user["id"])).fetchone() and user.get("role")!="owner":
                raise ValueError("not_channel_member")
            cur=c.execute("DELETE FROM reactions WHERE message_id=? AND participant_id=? AND emoji=?",
                          (mid,user["id"],emoji))
            if not cur.rowcount:
                c.execute("INSERT INTO reactions VALUES(?,?,?,?)",(mid,user["id"],emoji,time.time()))
            c.execute("UPDATE messages SET updated_at=? WHERE id=?",(time.time(),mid))
        return self._message(mid)

    def _row(self, row):
        author = self.participants.get(row["author_id"], {})
        keys = row.keys()
        deleted = bool(row["deleted_at"]) if "deleted_at" in keys else False
        reply_to = None
        if "reply_to_id" in keys and row["reply_to_id"]:
            with self._db() as c:
                pr = c.execute("SELECT * FROM messages WHERE id=?",
                               (row["reply_to_id"],)).fetchone()
            if pr:
                pa = self.participants.get(pr["author_id"], {})
                pdel = bool(pr["deleted_at"]) if "deleted_at" in pr.keys() else False
                reply_to = {"id": pr["id"], "author_id": pr["author_id"],
                            "author_name": pa.get("name", pr["author_id"]),
                            "body": "" if pdel else pr["body"],
                            "deleted": pdel}
            else:
                reply_to = {"id": row["reply_to_id"], "author_name": "",
                            "body": "", "deleted": True}
        return {"id": row["id"], "author_id": row["author_id"],
                "author_name": author.get("name", row["author_id"]),
                "badge_color": author.get("badge_color") or "#364571",
                "author_role": author.get("role"), "author_kind": author.get("kind"),
                "body": "" if deleted else row["body"], "kind": row["kind"],
                "ts": row["ts"], "channel_id": row["channel_id"],
                "reply_to_id": row["reply_to_id"] if "reply_to_id" in keys else None,
                "reply_to": reply_to,
                "edited_at": row["edited_at"] if "edited_at" in keys else None,
                "edited": bool(row["edited_at"]) if "edited_at" in keys else False,
                "deleted": deleted,
                "reactions": [] if deleted else self._reactions_for(row["id"]),
                "attachments": [] if deleted else self._attachments_for(row["id"])}

    # ---- 0.9.0 자기 메시지 수정·삭제 ----
    def edit_message(self, user, mid, body):
        body = (body or "").strip()
        if not body:
            raise ValueError("empty")
        if len(body) > 4000:
            raise ValueError("too_long")
        with self._db() as c:
            row = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
            if not row:
                raise ValueError("unknown_message")
            if row["author_id"] != user["id"]:
                raise ValueError("not_own_message")
            if row["deleted_at"]:
                raise ValueError("deleted_message")
            if row["kind"] != "chat":
                raise ValueError("not_editable")
            now = time.time()
            c.execute("UPDATE messages SET body=?,edited_at=?,updated_at=? WHERE id=?",
                      (body, now, now, mid))
            # 0.9.1: 답장 인용도 갱신되게 답장 행을 변경 피드에 올린다
            c.execute("UPDATE messages SET updated_at=? WHERE reply_to_id=?",
                      (now, mid))
        return self._message(mid)

    def delete_message(self, user, mid):
        with self._db() as c:
            row = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
            if not row:
                raise ValueError("unknown_message")
            if row["author_id"] != user["id"]:
                raise ValueError("not_own_message")
            if row["deleted_at"]:
                raise ValueError("deleted_message")
            if row["kind"] != "chat":
                raise ValueError("not_deletable")
            stored = [r[0] for r in c.execute(
                "SELECT stored_name FROM attachments WHERE message_id=?", (mid,))]
            c.execute("DELETE FROM attachments WHERE message_id=?", (mid,))
            now = time.time()
            c.execute("UPDATE messages SET body='',deleted_at=?,updated_at=? WHERE id=?",
                      (now, now, mid))
            # 0.9.1: 답장 인용도 삭제 표시로 갱신되게 변경 피드에 올린다
            c.execute("UPDATE messages SET updated_at=? WHERE reply_to_id=?",
                      (now, mid))
        for name in stored:
            (self.uploads_dir / name).unlink(missing_ok=True)
        return self._message(mid)

    # ---- 0.9.0 FTS5 검색 ----
    def search_messages(self, query, channel_id=None, limit=50, user=None):
        q = (query or "").strip()
        if not q:
            return []
        self.purge_old_messages()
        args = []
        chan = ""
        if channel_id is not None:
            chan = " AND m.channel_id=?"
            args.append(channel_id)
        if user is not None and user.get("role") != "owner":
            # 0.9.1: channel_id 생략 시에도 참여한 방만 검색(비참여 방 노출 방지)
            chan += (" AND m.channel_id IN (SELECT channel_id FROM "
                     "channel_participants WHERE participant_id=?)")
            args.append(user["id"])
        with self._db() as c:
            if len(q) >= 3:
                match = '"' + q.replace('"', '""') + '"'
                try:
                    rows = c.execute(
                        "SELECT m.* FROM messages_fts f JOIN messages m ON m.id=f.rowid "
                        "WHERE messages_fts MATCH ? AND m.deleted_at IS NULL" + chan +
                        " ORDER BY m.id DESC LIMIT ?", (match, *args, limit)).fetchall()
                    return [self._row(r) for r in rows]
                except sqlite3.Error:
                    pass
            rows = c.execute(
                "SELECT m.* FROM messages m WHERE m.body LIKE ? ESCAPE '\\' "
                "AND m.deleted_at IS NULL" + chan + " ORDER BY m.id DESC LIMIT ?",
                ("%" + q.replace("\\", "\\\\").replace("%", "\\%")
                 .replace("_", "\\_") + "%", *args, limit)).fetchall()
        return [self._row(r) for r in rows]

    def changed_messages(self, since, channel_id=None, limit=200):
        sql = "SELECT * FROM messages WHERE updated_at>?"
        args = [since]
        if channel_id is not None:
            sql += " AND channel_id=?"
            args.append(channel_id)
        with self._db() as c:
            rows = c.execute(sql + " ORDER BY updated_at LIMIT ?",
                             (*args, limit)).fetchall()
        return [self._row(r) for r in rows]

    # ---- 0.9.0 파일 첨부 ----
    def save_attachment(self, user, filename, data):
        name = Path(filename or "").name.strip()
        if not name:
            raise ValueError("bad_filename")
        if len(data) > MAX_ATTACHMENT_BYTES:
            raise ValueError("file_too_large")
        if not data:
            raise ValueError("empty_file")
        suffixes = [sfx.lower() for sfx in Path(name).suffixes]
        ext = suffixes[-1] if suffixes else ""
        if any(sfx in EXECUTABLE_EXTS for sfx in suffixes):
            raise ValueError("executable_blocked")
        if ext not in ATTACHMENT_MIME:
            raise ValueError("file_type_not_allowed")
        head = data[:4]
        if head[:2] == b"MZ" or head == b"\x7fELF" or data[:2] == b"#!":
            raise ValueError("executable_blocked")
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        stored = secrets.token_hex(16) + ext
        (self.uploads_dir / stored).write_bytes(data)
        with self._db() as c:
            cur = c.execute(
                "INSERT INTO attachments(message_id,uploader_id,filename,stored_name,"
                "size,mime,created) VALUES(NULL,?,?,?,?,?,?)",
                (user["id"], name[:200], stored, len(data),
                 ATTACHMENT_MIME[ext], time.time()))
            aid = cur.lastrowid
        return {"id": aid, "filename": name[:200], "size": len(data),
                "mime": ATTACHMENT_MIME[ext],
                "download_url": f"/api/attachments/{aid}"}

    def attachment_for_download(self, user, aid):
        with self._db() as c:
            row = c.execute("SELECT a.*, m.channel_id AS m_channel FROM attachments a "
                            "LEFT JOIN messages m ON m.id=a.message_id WHERE a.id=?",
                            (aid,)).fetchone()
        if not row:
            raise ValueError("unknown_attachment")
        if row["message_id"] is None:
            if row["uploader_id"] != user["id"]:
                raise ValueError("not_your_attachment")
        elif user.get("role") != "owner" and \
                not self.is_channel_member(row["m_channel"], user["id"]):
            raise ValueError("not_channel_member")
        path = self.uploads_dir / row["stored_name"]
        if not path.exists():
            raise ValueError("unknown_attachment")
        return dict(row), path.read_bytes()

    def purge_old_messages(self, now=None):
        """30일 지난 잡담(kind='chat')을 실제로 삭제한다. 요약 등 다른 종류는 보관."""
        cutoff = (time.time() if now is None else now) - CHAT_RETENTION_SEC
        with self._db() as c:
            stored = [r[0] for r in c.execute(
                "SELECT stored_name FROM attachments WHERE message_id IN "
                "(SELECT id FROM messages WHERE kind='chat' AND ts<?)", (cutoff,))]
            c.execute("DELETE FROM attachments WHERE message_id IN "
                      "(SELECT id FROM messages WHERE kind='chat' AND ts<?)", (cutoff,))
            cur = c.execute("DELETE FROM messages WHERE kind='chat' AND ts<?", (cutoff,))
            count = cur.rowcount
        for name in stored:
            (self.uploads_dir / name).unlink(missing_ok=True)
        return count

    def messages_after(self, after=0, limit=200, channel_id=None):
        self.purge_old_messages()  # 메시지 조회 시에도 30일 지난 잡담 실제 삭제
        sql="SELECT * FROM messages WHERE id>?"
        args=[after]
        if channel_id is not None:
            sql+=" AND channel_id=?"; args.append(channel_id)
        with self._db() as c:
            rows = c.execute(sql+" ORDER BY id LIMIT ?", (*args, limit)).fetchall()
        return [self._row(r) for r in rows]

    # ---- 입력 중 표시: 타임아웃·취소 ----
    def _start_typing(self, pid):
        now = time.time()
        event = threading.Event()
        with self._lock:
            self._typing[pid] = {"started": now, "expires": now + self.typing_timeout_sec}
            self._cancel[pid] = event
        return event

    def _stop_typing(self, pid):
        with self._lock:
            self._typing.pop(pid, None)
            self._cancel.pop(pid, None)

    def typing_list(self, now=None):
        now = time.time() if now is None else now
        expired = []
        with self._lock:
            for pid, t in list(self._typing.items()):
                if t["expires"] <= now:
                    expired.append(pid)
                    del self._typing[pid]
                    self._cancel.pop(pid, None)
            current = dict(self._typing)
        for pid in expired:  # 타임아웃된 전달 다리 작업도 함께 닫는다
            with self._db() as c:
                c.execute("UPDATE bridge_tasks SET status='timeout',done=? "
                          "WHERE participant_id=? AND status='pending'", (now, pid))
        return [{"participant_id": pid,
                 "name": self.participants.get(pid, {}).get("name", pid),
                 "started": t["started"], "expires": t["expires"],
                 "remaining_sec": max(0, int(t["expires"] - now))}
                for pid, t in sorted(current.items(), key=lambda kv: kv[1]["started"])]

    def cancel_typing(self, pid):
        """입력 중 취소: 표시를 내리고, 전달 작업은 취소, API 답은 게시하지 않는다."""
        with self._lock:
            event = self._cancel.get(pid)
            existed = pid in self._typing
            self._typing.pop(pid, None)
        if event:
            event.set()
        with self._db() as c:
            cur = c.execute("UPDATE bridge_tasks SET status='cancelled',done=? "
                            "WHERE participant_id=? AND status='pending'", (time.time(), pid))
        return existed or cur.rowcount > 0

    # ---- 작업 모니터 실수치 ----
    def monitor(self, now=None):
        now = time.time() if now is None else now
        lt = time.localtime(now)
        day_start = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
        with self._db() as c:
            msg_total = c.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
            msg_today = c.execute("SELECT COUNT(*) FROM messages WHERE ts>=?",
                                  (day_start,)).fetchone()[0]
            bridge = dict(c.execute(
                "SELECT status,COUNT(*) FROM bridge_tasks GROUP BY status").fetchall())
            usage = c.execute(
                "SELECT participant_id,"
                " SUM(CASE WHEN ts>=? THEN 1 ELSE 0 END),"
                " SUM(CASE WHEN ts>=? THEN tokens ELSE 0 END),"
                " SUM(CASE WHEN ts>=? THEN 1 ELSE 0 END) "
                "FROM usage_events GROUP BY participant_id",
                (now - 3600, day_start, day_start)).fetchall()
        per_ai = {pid: {"hour_calls": int(h or 0), "day_tokens": int(t or 0),
                        "day_calls": int(d or 0)} for pid, h, t, d in usage}
        return {
            "version": VERSION, "uptime_sec": int(now - self.started_at),
            "emergency_stop": self.safety.emergency_stop,
            "participants_active": sum(1 for p in self.participants.values() if p["active"]),
            "participants_total": len(self.participants),
            "messages_total": msg_total, "messages_today": msg_today,
            "bridge_pending": bridge.get("pending", 0), "bridge_done": bridge.get("done", 0),
            "bridge_cancelled": bridge.get("cancelled", 0),
            "bridge_timeout": bridge.get("timeout", 0),
            "typing": self.typing_list(now),
            "limits": {k: self.limits[k] for k in
                       ("hourly_per_ai", "daily_per_ai", "daily_tokens_per_ai")},
            "usage": [{"participant_id": p["id"], "name": p["name"],
                       **per_ai.get(p["id"], {"hour_calls": 0, "day_calls": 0, "day_tokens": 0})}
                      for p in self.participants.values() if p.get("role") == "ai"],
            "secret_configured": bool(self.secret), "secret_warning": SECRET_WARNING,
            "usage_series": self.usage_series(7, now),
            "free_limit": self.check_free_limit(),
            "limits_all": {k: self.limits.get(k) for k in
                           ("hourly_per_ai","hourly_total","daily_per_ai","daily_total",
                            "daily_tokens_per_ai","daily_tokens_total",
                            "free_daily_calls","free_daily_tokens")},
        }

    # ---- @멘션 라우팅 / 게이트웨이 ----
    def _recent_lines(self, channel_id=None, participant=None):
        scope=(participant or {}).get("memory_scope") or "recent"
        if scope=="none": return ""
        count=int((participant or {}).get("memory_count") or 20)
        msgs=self.messages_after(0, channel_id=channel_id)
        recent = msgs if scope=="all" else msgs[-count:]
        lines=[]
        for m in recent:
            line=f"{m['author_name']}: {m['body']}"
            att=self._attachment_text_for_message(m["id"]) if m.get("attachments") else ""
            lines.append(line+("\n"+att if att else ""))
        return "\n".join(lines)

    def _system_prompt(self, participant):
        return participant.get("role_prompt") or (
            f"당신은 AI 단톡방 참여자 '{participant['name']}'입니다. "
            "대화에 한국어로 간결히 답하세요.")

    def _prompt_for(self, participant, channel_id=None):
        # 요약본이 있으면 요약본+그 뒤 새 글만, 없으면 최근 N개로 fallback한다.
        # 대표 직전 지시 원문은 축약하지 않고 그대로 포함한다.
        msgs = self.messages_after(0, channel_id=channel_id)
        summaries = [m for m in msgs if m.get("kind") == "summary"]
        if summaries:
            last = summaries[-1]
            body = last["body"] + "\n" + "\n".join(
                f"{m['author_name']}: {m['body']}" for m in msgs if m["id"] > last["id"])
        else:
            body = self._recent_lines(channel_id, participant)
        owner = [m for m in msgs if self.participants.get(m["author_id"], {}).get("role") == "owner"]
        if owner and owner[-1]["body"] not in body:
            body += f"\n[대표 지시 원문]\n{owner[-1]['body']}"
        return f"{self._system_prompt(participant)}\n\n{body}"

    def _api_key_for(self, participant):
        """DB 암호화 키를 복호화한다. 없으면 기존 .env Gemini 키로만 임시 대체."""
        if participant.get("api_key_enc"):
            return decrypt_api_key(self.secret, participant["api_key_enc"])
        if participant.get("provider") == "gemini":
            return os.environ.get("GEMINI_API_KEY", "")
        return ""

    def _run_api(self, participant, cancel_event=None, channel_id=None, prompt_text=None):
        pid = participant["id"]
        ok, reason = self.safety.begin_call()
        if not ok:
            return {"participant_id": pid, "status": "blocked", "reason": reason}
        try:
            return self._run_api_inner(participant, cancel_event, channel_id, prompt_text)
        finally:
            self.safety.end_call()

    def _run_api_inner(self, participant, cancel_event=None, channel_id=None, prompt_text=None):
        pid = participant["id"]
        try:
            if self.gemini is not None and participant.get("provider") == "gemini":
                text, tokens = self.gemini.generate(prompt_text or self._prompt_for(participant, channel_id))
            else:
                text, tokens = self.api_client.generate(
                    participant["provider"], participant.get("model"),
                    self._api_key_for(participant),
                    self._system_prompt(participant), prompt_text or self._recent_lines(channel_id, participant), temperature=participant.get("temperature"))
        except ApiError:
            self._stop_typing(pid)
            self._post_system(f"{participant['name']} 호출에 실패했습니다. 잠시 후 다시 불러 주세요.", channel_id)
            return {"participant_id": pid, "status": "error"}
        if cancel_event is not None and cancel_event.is_set():
            return {"participant_id": pid, "status": "cancelled"}
        self._stop_typing(pid)
        msg, reason = self.post_message(participant, text, tokens=tokens, channel_id=channel_id)
        if not msg:
            return {"participant_id": pid, "status": "blocked", "reason": reason}
        return {"participant_id": pid, "status": "replied", "message_id": msg["id"]}

    # 기존 이름 호환
    _run_gemini = _run_api

    def _post_system(self, body, channel_id=None):
        if channel_id is None:
            channel_id = self.default_channel_id()
        with self._db() as c:
            now = time.time()
            c.execute("INSERT INTO messages(author_id,body,kind,ts,channel_id,updated_at) "
                      "VALUES(?,?,?,?,?,?)",
                      ("system", body, "system", now, channel_id, now))

    def route_mentions(self, message, sync=False):
        """멘션된 AI에게 라우팅한다. 호출 전 상한·비상 정지를 검사한다."""
        author = self.participants.get(message["author_id"], {})
        if author.get("role") == "owner":
            self.safety.reset_consecutive()
        # 봇↔봇 자동 호출 OFF. 공식 배정(초안→검토 1회 등)은
        # official_assignment 플래그가 있는 메시지만 예외로 통과한다.
        if author.get("role") == "ai" and not message.get("official_assignment"):
            return [{"participant_id": pid, "status": "blocked", "reason": "bot_to_bot_off"}
                    for pid in parse_mentions(message["body"], self.participants)
                    if pid != message["author_id"]]
        routes = []
        member_ids = set(self.channel_member_ids(message.get("channel_id"))) \
            if message.get("channel_id") is not None else set(self.participants)
        room_participants = {pid:p for pid,p in self.participants.items()
                             if pid in member_ids}
        for pid in parse_mentions(message["body"], room_participants):
            if pid == message["author_id"]:
                continue
            participant = self.participants[pid]
            if self.check_free_limit()["auto_stopped"]:
                routes.append({"participant_id": pid, "status": "blocked", "reason": "free_limit_auto_stopped"})
                continue
            ok, reason = self.safety.check_call(pid)
            if not ok:
                routes.append({"participant_id": pid, "status": "blocked", "reason": reason})
                continue
            if participant.get("kind") == "api":
                if self.gemini is not None and participant.get("provider") == "gemini":
                    configured = self.gemini.configured
                else:
                    try:
                        configured = bool(self._api_key_for(participant))
                    except ApiError as e:
                        routes.append({"participant_id": pid, "status": "blocked",
                                       "reason": str(e)})
                        continue
                if not configured:
                    routes.append({"participant_id": pid, "status": "blocked",
                                   "reason": f"{participant.get('provider')}_key_missing"})
                elif sync:
                    event = self._start_typing(pid)
                    routes.append(self._run_api(participant, event, message.get("channel_id")))
                else:
                    event = self._start_typing(pid)
                    threading.Thread(target=self._run_api, args=(participant, event, message.get("channel_id")),
                                     daemon=True).start()
                    routes.append({"participant_id": pid, "status": "calling"})
            else:  # bridge: 전달 다리 큐에 넣는다
                task_id = self._enqueue_bridge(participant, message)
                self._start_typing(pid)
                routes.append({"participant_id": pid, "status": "queued", "task_id": task_id})
        return routes

    def _enqueue_bridge(self, participant, message, prompt_text=None):
        with self._db() as c:
            row = c.execute(
                "SELECT id FROM bridge_tasks WHERE participant_id=? AND message_id=? "
                "AND status='pending'", (participant["id"], message["id"])).fetchone()
            if row:
                return row["id"]
            cur = c.execute(
                "INSERT INTO bridge_tasks(participant_id,message_id,prompt,created) "
                "VALUES(?,?,?,?)",
                (participant["id"], message["id"], prompt_text or self._prompt_for(participant, message.get("channel_id")), time.time()))
            return cur.lastrowid

    def bridge_tasks(self, status="pending", participant_id=None):
        sql = "SELECT * FROM bridge_tasks WHERE status=?"
        args = [status]
        if participant_id:
            sql += " AND participant_id=?"
            args.append(participant_id)
        with self._db() as c:
            rows = c.execute(sql + " ORDER BY id", args).fetchall()
        return [dict(r) for r in rows]

    def bridge_reply(self, task_id, body, participant_id=None):
        """전달 다리로 받은 답을 해당 참여자 이름으로 게시한다(상한 검사 포함)."""
        with self._db() as c:
            row = c.execute("SELECT * FROM bridge_tasks WHERE id=?", (task_id,)).fetchone()
        if not row or row["status"] != "pending":
            return None, "task_not_pending"
        if participant_id and row["participant_id"] != participant_id:
            return None, "not_your_task"
        participant = self.participants.get(row["participant_id"])
        if not participant:
            return None, "unknown_participant"
        origin = self._message(row["message_id"])
        msg, reason = self.post_message(participant, body,
                                        channel_id=origin.get("channel_id") if origin else None)
        if not msg:
            return None, reason
        with self._db() as c:
            c.execute("UPDATE bridge_tasks SET status='done', done=? WHERE id=?",
                      (time.time(), task_id))
        self._stop_typing(participant["id"])
        return msg, "ok"

    # ---- 1.1.0 5단계: 재생성·재질문·요약·첨부 독해·템플릿·그래프/자동 멈춤·백업/복원 ----
    def _dispatch_ai(self, participant, channel_id, prompt_text=None, sync=False, origin_message_id=None):
        pid = participant["id"]
        if getattr(self, "auto_stopped", False):
            return {"participant_id": pid, "status": "blocked", "reason": "free_limit_auto_stopped"}
        ok, reason = self.safety.check_call(pid)
        if not ok:
            return {"participant_id": pid, "status": "blocked", "reason": reason}
        if participant.get("kind") == "api":
            if self.gemini is not None and participant.get("provider") == "gemini":
                configured = self.gemini.configured
            else:
                try:
                    configured = bool(self._api_key_for(participant))
                except ApiError as e:
                    return {"participant_id": pid, "status": "blocked", "reason": str(e)}
            if not configured:
                return {"participant_id": pid, "status": "blocked",
                        "reason": f"{participant.get('provider')}_key_missing"}
            event = self._start_typing(pid)
            if sync:
                return self._run_api(participant, event, channel_id, prompt_text=prompt_text)
            threading.Thread(target=self._run_api,
                             args=(participant, event, channel_id),
                             kwargs={"prompt_text": prompt_text}, daemon=True).start()
            return {"participant_id": pid, "status": "calling"}
        fake = {"id": origin_message_id or 0, "channel_id": channel_id}
        task_id = self._enqueue_bridge(participant, fake, prompt_text=prompt_text)
        self._start_typing(pid)
        return {"participant_id": pid, "status": "queued", "task_id": task_id}

    def _question_before(self, row):
        with self._db() as c:
            q = c.execute(
                "SELECT * FROM messages WHERE channel_id=? AND id<? AND deleted_at IS NULL "
                "AND kind='chat' ORDER BY id DESC LIMIT 20",
                (row["channel_id"], row["id"])).fetchall()
        for r in q:
            author = self.participants.get(r["author_id"], {})
            if author.get("role") != "ai":
                return r["body"]
        return row["body"]

    def regenerate_message(self, user, mid, sync=False):
        """1 재생성: AI 답을 같은 AI가 다시 생성한다."""
        with self._db() as c:
            row = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
        if not row or row["deleted_at"]:
            raise ValueError("unknown_message")
        if user.get("role") != "owner" and not self.is_channel_member(row["channel_id"], user["id"]):
            raise ValueError("not_channel_member")
        author = self.participants.get(row["author_id"])
        if not author or author.get("role") != "ai" or not author.get("active", True):
            raise ValueError("not_ai_message")
        if not self.is_channel_member(row["channel_id"], author["id"]):
            raise ValueError("not_channel_member")
        question = self._question_before(row)
        prompt = (f"{self._system_prompt(author)}\n\n{self._recent_lines(row['channel_id'], author)}\n\n"
                  f"[재생성 요청] 다음 질문에 이전 답과 다르게 새로 답하세요.\n질문: {question}")
        return {"route": self._dispatch_ai(author, row["channel_id"], prompt, sync=sync,
                                           origin_message_id=mid),
                "message_id": mid, "participant_id": author["id"]}

    def reask_message(self, user, mid, participant_id, sync=False):
        """2 다른 AI 재질문: 같은 질문을 다른 AI에게 묻는다."""
        with self._db() as c:
            row = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
        if not row or row["deleted_at"]:
            raise ValueError("unknown_message")
        if user.get("role") != "owner" and not self.is_channel_member(row["channel_id"], user["id"]):
            raise ValueError("not_channel_member")
        target = self.participants.get(participant_id)
        if not target or target.get("role") != "ai" or not target.get("active", True):
            raise ValueError("unknown_participant")
        if participant_id == row["author_id"]:
            raise ValueError("same_ai_use_regenerate")
        if not self.is_channel_member(row["channel_id"], participant_id):
            raise ValueError("not_channel_member")
        question = self._question_before(row)
        prompt = (f"{self._system_prompt(target)}\n\n{self._recent_lines(row['channel_id'], target)}\n\n"
                  f"[재질문] 다음 질문에 답하세요.\n질문: {question}")
        return {"route": self._dispatch_ai(target, row["channel_id"], prompt, sync=sync,
                                           origin_message_id=mid),
                "message_id": mid, "participant_id": participant_id}

    def summarize_channel(self, user, channel_id, count=50, participant_id=None, sync=False):
        """3 요약: AI 지정 시 AI 요약, 아니면 추출 요약을 kind='summary'로 보관한다."""
        if user.get("role") != "owner" and not self.is_channel_member(channel_id, user["id"]):
            raise ValueError("not_channel_member")
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channels WHERE id=?", (channel_id,)).fetchone():
                raise ValueError("unknown_channel")
            rows = c.execute(
                "SELECT * FROM messages WHERE channel_id=? AND deleted_at IS NULL "
                "AND kind='chat' ORDER BY id DESC LIMIT ?",
                (channel_id, max(1, min(int(count or 50), 200)))).fetchall()
        rows = list(reversed(rows))
        if not rows:
            raise ValueError("nothing_to_summarize")
        lines = []
        for r in rows:
            name = self.participants.get(r["author_id"], {}).get("name", r["author_id"])
            lines.append(f"{name}: {r['body']}")
        if participant_id:
            target = self.participants.get(participant_id)
            if not target or target.get("role") != "ai" or not target.get("active", True):
                raise ValueError("unknown_participant")
            if not self.is_channel_member(channel_id, participant_id):
                raise ValueError("not_channel_member")
            prompt = (f"{self._system_prompt(target)}\n\n[대화 요약 요청] 아래 대화를 한국어로 "
                      f"핵심·결정·남은 일로 나눠 요약하세요.\n" + "\n".join(lines))
            route = self._dispatch_ai(target, channel_id, prompt, sync=sync,
                                      origin_message_id=rows[-1]["id"])
            return {"route": route, "count": len(rows), "participant_id": participant_id}
        picks = []
        for line in lines:
            text = line.split(": ", 1)[-1].strip()
            if len(text) >= 4 and text not in picks:
                picks.append(line[:160])
            if len(picks) >= 8:
                break
        summary = f"대화 요약 ({len(rows)}개 메시지)\n" + "\n".join(f"- {p}" for p in picks)
        with self._db() as c:
            now = time.time()
            cur = c.execute(
                "INSERT INTO messages(author_id,body,kind,ts,channel_id,updated_at) "
                "VALUES(?,?,?,?,?,?)", ("system", summary, "summary", now, channel_id, now))
            mid = cur.lastrowid
        return {"summary": summary, "message": self._message(mid), "count": len(rows)}

    @staticmethod
    def extract_text_from_bytes(filename, data, limit=20000):
        """4 첨부 독해: 텍스트·오피스(zip xml)·PDF(문자열)·zip 안 텍스트 추출."""
        ext = Path(filename or "").suffix.lower()
        text = ""
        try:
            if ext in (".txt", ".md", ".csv", ".json", ".log"):
                text = data.decode("utf-8", "replace")
            elif ext in (".docx", ".xlsx", ".pptx"):
                parts = []
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    for name in z.namelist():
                        if name.endswith(".xml") and any(
                                k in name for k in ("document", "sharedStrings", "slide", "sheet")):
                            root = ET.fromstring(z.read(name))
                            parts.extend(t.text for t in root.iter()
                                          if t.tag.endswith("}t") and t.text)
                text = "\n".join(parts)
            elif ext == ".pdf":
                raw = data.decode("latin-1", "ignore")
                chunks = re.findall(r"\((?:\\.|[^()\\]){2,}\)\s*Tj", raw)
                text = "\n".join(c[1:c.rfind(")")] for c in chunks)
                if not text:
                    text = "\n".join(re.findall(r"[ -~]{4,}", raw)[:200])
            elif ext == ".zip":
                parts = []
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    for info in z.infolist()[:50]:
                        parts.append(info.filename)
                        if Path(info.filename).suffix.lower() in (".txt", ".md", ".csv", ".json", ".log") \
                                and info.file_size <= 200000:
                            parts.append(z.read(info).decode("utf-8", "replace"))
                text = "\n".join(parts)
        except Exception:
            text = ""
        return text.strip()[:limit]

    def attachment_text(self, user, aid):
        meta, data = self.attachment_for_download(user, aid)
        text = self.extract_text_from_bytes(meta["filename"], data)
        return {"id": aid, "filename": meta["filename"], "text": text,
                "chars": len(text), "extracted": bool(text)}

    def _attachment_text_for_message(self, mid, limit=4000):
        out = []
        for att in self._attachments_for(mid):
            try:
                with self._db() as c:
                    row = c.execute("SELECT filename,stored_name FROM attachments WHERE id=?",
                                    (att["id"],)).fetchone()
                path = self.uploads_dir / row["stored_name"]
                if path.exists():
                    text = self.extract_text_from_bytes(row["filename"], path.read_bytes(), limit)
                    if text:
                        out.append(f"[첨부 {row['filename']}]\n{text}")
            except Exception:
                continue
        return "\n".join(out)

    # 5 템플릿: 본인 것만 저장·사용
    def list_templates(self, user):
        with self._db() as c:
            rows = c.execute("SELECT * FROM templates WHERE owner_id=? ORDER BY updated DESC",
                             (user["id"],)).fetchall()
        return [{"id": r["id"], "name": r["name"], "body": r["body"],
                 "created": r["created"], "updated": r["updated"]} for r in rows]

    def create_template(self, user, name, body):
        name, body = str(name or "").strip(), str(body or "").strip()
        if not name or len(name) > 80 or not body or len(body) > 4000:
            raise ValueError("bad_template")
        now = time.time()
        with self._db() as c:
            cur = c.execute("INSERT INTO templates(owner_id,name,body,created,updated) "
                            "VALUES(?,?,?,?,?)", (user["id"], name, body, now, now))
            tid = cur.lastrowid
        return {"id": tid, "name": name, "body": body}

    def update_template(self, user, tid, name, body):
        name, body = str(name or "").strip(), str(body or "").strip()
        if not name or len(name) > 80 or not body or len(body) > 4000:
            raise ValueError("bad_template")
        with self._db() as c:
            cur = c.execute("UPDATE templates SET name=?,body=?,updated=? "
                            "WHERE id=? AND owner_id=?", (name, body, time.time(), tid, user["id"]))
            if not cur.rowcount:
                raise ValueError("unknown_template")
        return {"id": tid, "name": name, "body": body}

    def delete_template(self, user, tid):
        with self._db() as c:
            cur = c.execute("DELETE FROM templates WHERE id=? AND owner_id=?", (tid, user["id"]))
            if not cur.rowcount:
                raise ValueError("unknown_template")
        return {"deleted": tid}

    def render_template(self, user, tid, values=None):
        with self._db() as c:
            row = c.execute("SELECT * FROM templates WHERE id=? AND owner_id=?",
                            (tid, user["id"])).fetchone()
        if not row:
            raise ValueError("unknown_template")
        text = row["body"]
        for k, v in (values or {}).items():
            text = text.replace("{" + str(k) + "}", str(v))
        return {"id": tid, "name": row["name"], "text": text}

    # 1.1.61 지식 탭: 방 규칙·메모·링크 (방별 저장, 재열어도 유지)
    def _knowledge_check(self, user, channel_id):
        try: cid = int(channel_id)
        except (TypeError, ValueError): raise ValueError("unknown_channel")
        with self._db() as c:
            if not c.execute("SELECT 1 FROM channels WHERE id=?", (cid,)).fetchone():
                raise ValueError("unknown_channel")
        if user.get("role") != "owner" and not self.is_channel_member(cid, user["id"]):
            raise ValueError("not_channel_member")
        return cid

    def list_knowledge(self, user, channel_id):
        cid = self._knowledge_check(user, channel_id)
        with self._db() as c:
            rows = c.execute("SELECT * FROM knowledge_items WHERE channel_id=? ORDER BY id", (cid,)).fetchall()
        rule, memos, links = "", [], []
        for r in rows:
            item = {"id": r["id"], "kind": r["kind"], "title": r["title"],
                    "body": r["body"], "url": r["url"], "created_by": r["created_by"]}
            if r["kind"] == "rule": rule = r["body"]
            elif r["kind"] == "memo": memos.append(item)
            elif r["kind"] == "link": links.append(item)
        return {"channel_id": cid, "rule": rule, "memos": memos, "links": links}

    def save_knowledge(self, user, channel_id, kind, title="", body="", url=""):
        cid = self._knowledge_check(user, channel_id)
        kind = str(kind or "").strip()
        title, body, url = str(title or "").strip(), str(body or "").strip(), str(url or "").strip()
        now = time.time()
        if kind == "rule":
            if len(body) > 4000: raise ValueError("bad_knowledge")
            with self._db() as c:
                c.execute("DELETE FROM knowledge_items WHERE channel_id=? AND kind='rule'", (cid,))
                if body:
                    c.execute("INSERT INTO knowledge_items(channel_id,kind,title,body,url,created_by,created,updated) VALUES(?,?,?,?,?,?,?,?)",
                              (cid, "rule", "", body, "", user["id"], now, now))
            return {"kind": "rule", "rule": body}
        if kind == "memo":
            if not title or len(title) > 120 or not body or len(body) > 4000:
                raise ValueError("bad_knowledge")
            url = ""
        elif kind == "link":
            if not title or len(title) > 120 or len(url) > 2000 or not url.startswith(("http://", "https://")):
                raise ValueError("bad_knowledge")
            body = ""
        else:
            raise ValueError("bad_knowledge")
        with self._db() as c:
            cur = c.execute("INSERT INTO knowledge_items(channel_id,kind,title,body,url,created_by,created,updated) VALUES(?,?,?,?,?,?,?,?)",
                            (cid, kind, title, body, url, user["id"], now, now))
            iid = cur.lastrowid
        return {"id": iid, "kind": kind, "title": title, "body": body, "url": url}

    def delete_knowledge(self, user, item_id):
        with self._db() as c:
            row = c.execute("SELECT * FROM knowledge_items WHERE id=?", (item_id,)).fetchone()
        if not row: raise ValueError("unknown_knowledge")
        self._knowledge_check(user, row["channel_id"])
        with self._db() as c:
            c.execute("DELETE FROM knowledge_items WHERE id=?", (item_id,))
        return {"deleted": item_id}

    # 6 그래프/무료 한도 자동 멈춤
    def usage_series(self, days=7, now=None):
        now = time.time() if now is None else now
        lt = time.localtime(now)
        today = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
        series = []
        with self._db() as c:
            for i in range(days - 1, -1, -1):
                start = today - i * 86400
                row = c.execute("SELECT COUNT(*),COALESCE(SUM(tokens),0) FROM usage_events "
                                "WHERE ts>=? AND ts<?", (start, start + 86400)).fetchone()
                series.append({"date": time.strftime("%Y-%m-%d", time.localtime(start)),
                               "calls": int(row[0]), "tokens": int(row[1])})
        return series

    def _today_usage(self, now=None):
        now = time.time() if now is None else now
        lt = time.localtime(now)
        start = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
        with self._db() as c:
            row = c.execute("SELECT COUNT(*),COALESCE(SUM(tokens),0) FROM usage_events WHERE ts>=?",
                            (start,)).fetchone()
        return int(row[0]), int(row[1])

    def check_free_limit(self):
        calls, tokens = self._today_usage()
        call_limit = self.limits.get("free_daily_calls", self.limits.get("daily_total"))
        token_limit = self.limits.get("free_daily_tokens", self.limits.get("daily_tokens_total"))
        reached = bool((call_limit and calls >= call_limit) or
                       (token_limit and tokens >= token_limit))
        if reached and not getattr(self, "auto_stopped", False):
            self.auto_stopped = True
            self._set_state("auto_stopped", "1")
            self._post_system("무료 한도에 도달해 AI 호출을 자동으로 멈췄습니다. "
                              "주인이 재개하거나 한도를 올리면 다시 쓸 수 있습니다.")
        elif not reached and getattr(self, "auto_stopped", False):
            # 한도 상향 등으로 사용량이 새 한도 아래면 자동 멈춤 해제·재개(1.1.55)
            self.auto_stopped = False
            self._set_state("auto_stopped", "0")
            self._post_system("무료 한도 사용량이 한도 아래로 내려가 AI 호출을 다시 시작합니다.")
        return {"auto_stopped": getattr(self, "auto_stopped", False),
                "today_calls": calls, "today_tokens": tokens,
                "free_daily_calls": call_limit, "free_daily_tokens": token_limit}

    # 7 백업/복원(주인만): DB+uploads zip, 비밀 설정 파일은 넣지 않는다
    def create_backup(self, user):
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        buf = io.BytesIO()
        tmp_db = Path(self.db_path).parent / f".backup-{secrets.token_hex(4)}.db"
        try:
            src = sqlite3.connect(self.db_path)
            dst = sqlite3.connect(str(tmp_db))
            with dst:
                src.backup(dst)
            dst.close(); src.close()
            files = []
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                data = tmp_db.read_bytes()
                z.writestr("ai-room.db", data)
                files.append({"path": "ai-room.db", "size": len(data),
                              "sha256": hashlib.sha256(data).hexdigest()})
                if self.uploads_dir.exists():
                    for path in sorted(self.uploads_dir.iterdir()):
                        if path.is_file():
                            data = path.read_bytes()
                            arc = f"uploads/{path.name}"
                            z.writestr(arc, data)
                            files.append({"path": arc, "size": len(data),
                                          "sha256": hashlib.sha256(data).hexdigest()})
                manifest = {"app": "ai-room", "version": VERSION,
                            "created": time.time(), "files": files}
                z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
        finally:
            tmp_db.unlink(missing_ok=True)
        return buf.getvalue()

    def restore_backup(self, user, data):
        if user.get("role") != "owner":
            raise ValueError("owner_only")
        if not data or len(data) > 100 * 1024 * 1024:
            raise ValueError("bad_backup")
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
            names = z.namelist()
            if "manifest.json" not in names or "ai-room.db" not in names:
                raise ValueError("bad_backup")
            manifest = json.loads(z.read("manifest.json"))
            if manifest.get("app") != "ai-room":
                raise ValueError("bad_backup")
            for info in z.infolist():
                if info.filename.startswith(("/", "\\")) or ".." in Path(info.filename).parts:
                    raise ValueError("bad_backup_path")
            for f in manifest.get("files", []):
                if f["path"] not in names:
                    raise ValueError("bad_backup")
                blob = z.read(f["path"])
                if hashlib.sha256(blob).hexdigest() != f.get("sha256"):
                    raise ValueError("backup_hash_mismatch")
            db_blob = z.read("ai-room.db")
        except (zipfile.BadZipFile, KeyError, json.JSONDecodeError):
            raise ValueError("bad_backup") from None
        # 복원 전 현재 DB 백업 1부 + 무결성 검사
        stamp = time.strftime("%Y%m%d%H%M%S")
        current = Path(self.db_path)
        if current.exists():
            shutil.copy2(current, current.with_name(f"{current.name}.bak-restore-{stamp}"))
        tmp = current.parent / f".restore-{secrets.token_hex(4)}.db"
        tmp.write_bytes(db_blob)
        try:
            with sqlite3.connect(f"file:{tmp}?mode=ro", uri=True) as c:
                if c.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise ValueError("backup_db_corrupt")
                tables = {r[0] for r in c.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'")}
                if not {"participants", "messages", "channels"} <= tables:
                    raise ValueError("bad_backup")
            shutil.move(str(tmp), str(current))
        finally:
            tmp.unlink(missing_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        for name in names:
            if name.startswith("uploads/") and not name.endswith("/"):
                (self.uploads_dir / Path(name).name).write_bytes(z.read(name))
        self._init_db()
        self._refresh_participants()
        return {"restored": True, "version": manifest.get("version"),
                "files": len(manifest.get("files", []))}

    # ---- 비상 정지 ----
    def set_emergency_stop(self, user, stop):
        if not self.safety.check_permission(user.get("role"), "emergency_stop"):
            return False
        self.safety.emergency_stop = bool(stop)
        self._set_state("emergency_stop", "1" if stop else "0")
        if not stop:
            self.auto_stopped = False
            self._set_state("auto_stopped", "0")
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

        def _bridge_scope(self, user):
            """(허용 여부, participant_id 또는 None=주인 전체). 토큰은 자기 작업만."""
            token = self.headers.get("X-Bridge-Token") or ""
            auth = self.headers.get("Authorization", "")
            if not token and auth.startswith("Bearer "):
                token = auth[7:]
            if token:
                p = room.participant_for_bridge_token(token)
                return (True, p["id"]) if p else (False, None)
            if user and user.get("role") == "owner":
                return True, None
            return False, None

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/healthz":
                return self._json(200, {"ok": True, "version": VERSION,
                                        "changelog": CHANGELOG,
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
            if u.path == "/api/bridge/tasks":  # 토큰 또는 주인 세션
                allowed, scope = self._bridge_scope(self._user())
                if not allowed:
                    return self._json(403, {"error": "bridge_token_or_owner_only"})
                return self._json(200, {"tasks": room.bridge_tasks(participant_id=scope)})
            # 이하 로그인 필수
            user = self._user()
            if not user:
                return self._json(401, {"error": "login_required"})
            if u.path == "/api/me":
                return self._json(200, {**public_participant(user),
                                        "room_name": room.room_name,
                                        "emergency_stop": room.safety.emergency_stop})
            if u.path == "/api/participants":
                q = parse_qs(u.query)
                cid = q.get("channel_id", [None])[0]
                if cid:  # 이 방 참여자만
                    if user.get("role") != "owner" and not room.is_channel_member(int(cid), user["id"]):
                        return self._json(403, {"error": "not_channel_member"})
                    ids = room.channel_member_ids(int(cid))
                    return self._json(200, {"participants": [
                        public_participant(room.participants[i]) for i in ids
                        if i in room.participants]})
                return self._json(200, {"participants": [
                    public_participant(p) for p in room.participants.values()]})
            if u.path == "/api/admin/participants":
                if user.get("role") != "owner":
                    return self._json(403, {"error": "owner_only"})
                return self._json(200, {
                    "participants": [public_participant(p, admin=True)
                                     for p in room.participants.values()],
                    "providers": [{"id": k, "label": v["label"],
                                   "default_model": v["default_model"],
                                   "key_url": v.get("key_url")}
                                  for k, v in PROVIDERS.items()],
                    "secret_configured": bool(room.secret),
                    "secret_warning": SECRET_WARNING})
            m = re.fullmatch(r"/api/participants/([^/]+)/bridge-guide", u.path)
            if m:
                if user.get("role") != "owner":
                    return self._json(403, {"error": "owner_only"})
                p = room.participants.get(unquote(m.group(1)))
                if not p:
                    return self._json(404, {"error": "unknown_participant"})
                return self._json(200, {"guide": room.bridge_guide(p)})
            if u.path == "/api/channels":
                return self._json(200, {"channels": room.list_channels(user)})
            if u.path == "/api/messages":
                q = parse_qs(u.query)
                after = int(q.get("after", ["0"])[0] or 0)
                cid = q.get("channel_id", [None])[0]
                if cid and user.get("role") != "owner" and not room.is_channel_member(int(cid), user["id"]):
                    return self._json(403, {"error": "not_channel_member"})
                changed_since = q.get("changed_since", [None])[0]
                changed = []
                if changed_since:
                    changed = room.changed_messages(
                        float(changed_since),
                        channel_id=int(cid) if cid else None)
                return self._json(200, {"messages": room.messages_after(
                                        after, channel_id=int(cid) if cid else None),
                                        "changed": changed,
                                        "server_time": time.time(),
                                        "typing": room.typing_list(),
                                        "emergency_stop": room.safety.emergency_stop})
            if u.path == "/api/search":  # 0.9.0 FTS5 검색
                q = parse_qs(u.query)
                cid = q.get("channel_id", [None])[0]
                if cid and user.get("role") != "owner" and not room.is_channel_member(int(cid), user["id"]):
                    return self._json(403, {"error": "not_channel_member"})
                return self._json(200, {"results": room.search_messages(
                    q.get("q", [""])[0],
                    channel_id=int(cid) if cid else None, user=user)})
            m = re.fullmatch(r"/api/attachments/(\d+)", u.path)
            if m:  # 0.9.0 첨부 내려받기: 실행 방지 헤더
                try:
                    meta, data = room.attachment_for_download(user, int(m.group(1)))
                except ValueError as e:
                    code = 404 if str(e) == "unknown_attachment" else 403
                    return self._json(code, {"error": str(e)})
                fname = quote(meta["filename"])
                return self._send(200, data, meta["mime"], extra={
                    "Content-Disposition":
                        f"attachment; filename*=UTF-8''{fname}",
                    "X-Content-Type-Options": "nosniff",
                    "Content-Security-Policy": "default-src 'none'; sandbox",
                    "Cache-Control": "private, no-store",
                    "Referrer-Policy": "no-referrer"})
            if u.path == "/api/me/login-history":
                return self._json(200, {"history": room.login_history(user)})
            if u.path == "/api/me/sessions":
                return self._json(200, {"sessions": room.sessions_list(user, self._token())})
            if u.path == "/api/settings/limits":
                return self._json(200, room.limits_settings())
            if u.path == "/api/monitor":
                return self._json(200, room.monitor())
            if u.path == "/api/templates":
                return self._json(200, {"templates": room.list_templates(user)})
            m = re.fullmatch(r"/api/channels/(\d+)/knowledge", u.path)
            if m:
                try:
                    return self._json(200, room.list_knowledge(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(403 if str(e) == "not_channel_member" else 404, {"error": str(e)})
            if u.path == "/api/usage-series":
                return self._json(200, {"series": room.usage_series(7),
                                        "free_limit": room.check_free_limit()})
            m = re.fullmatch(r"/api/attachments/(\d+)/text", u.path)
            if m:
                try:
                    return self._json(200, room.attachment_text(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(404 if str(e)=="unknown_attachment" else 403, {"error": str(e)})
            if u.path == "/api/backup":
                try:
                    data = room.create_backup(user)
                except ValueError as e:
                    return self._json(403, {"error": str(e)})
                return self._send(200, data, "application/zip", extra={
                    "Content-Disposition": "attachment; filename=ai-room-backup.zip",
                    "Cache-Control": "private, no-store"})
            return self._json(404, {"error": "not_found"})

        def do_POST(self):
            u = urlparse(self.path)
            if u.path == "/api/restore":
                user = self._user()
                if not user:
                    return self._json(401, {"error": "login_required"})
                n = int(self.headers.get("Content-Length") or 0)
                if n > 100 * 1024 * 1024:
                    return self._json(413, {"error": "backup_too_large"})
                try:
                    return self._json(200, room.restore_backup(user, self.rfile.read(n) if n else b""))
                except ValueError as e:
                    return self._json(403 if str(e)=="owner_only" else 400, {"error": str(e)})
            if u.path == "/api/attachments":  # 0.9.0 파일 첨부(원본 바이트)
                user = self._user()
                if not user:
                    return self._json(401, {"error": "login_required"})
                n = int(self.headers.get("Content-Length") or 0)
                if n > MAX_ATTACHMENT_BYTES:
                    return self._json(413, {"error": "file_too_large"})
                data_bytes = self.rfile.read(n) if n > 0 else b""
                filename = unquote(self.headers.get("X-Filename", ""))
                try:
                    att = room.save_attachment(user, filename, data_bytes)
                except ValueError as e:
                    code = 413 if str(e) == "file_too_large" else 400
                    return self._json(code, {"error": str(e)})
                return self._json(201, {"attachment": att})
            data = self._body_json()
            if u.path == "/api/login":
                token = room.login(str(data.get("id", "")), str(data.get("password", "")), data.get("otp"), device=self.headers.get("User-Agent",""))
                if not token:
                    return self._json(401, {"error": "bad_credentials"})
                return self._json(200, {"ok": True}, extra={
                    "Set-Cookie": f"session={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={7*86400}"})
            m = re.fullmatch(r"/api/bridge/tasks/(\d+)/reply", u.path)
            if m:  # 토큰(자기 작업만) 또는 주인 세션
                allowed, scope = self._bridge_scope(self._user())
                if not allowed:
                    return self._json(403, {"error": "bridge_token_or_owner_only"})
                msg, reason = room.bridge_reply(int(m.group(1)), str(data.get("body", "")),
                                                participant_id=scope)
                if not msg:
                    return self._json(409, {"error": reason})
                return self._json(201, {"message": msg})
            if u.path == "/api/password-reset":
                try: return self._json(200, room.password_reset(str(data.get("id","")), data.get("recovery_code"), data.get("new_password","")))
                except ValueError as e: return self._json(400, {"error": str(e), "guide": "복구 코드가 없으면 서버 관리자가 재설정해야 합니다."})
            user = self._user()
            if not user:
                return self._json(401, {"error": "login_required"})
            if u.path == "/api/logout":
                room.logout(self._token())
                return self._json(200, {"ok": True}, extra={
                    "Set-Cookie": "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"})
            if u.path == "/api/password-reset":
                try: return self._json(200, room.password_reset(str(data.get("id","")), data.get("recovery_code"), data.get("new_password","")))
                except ValueError as e: return self._json(400, {"error": str(e), "guide": "복구 코드가 없으면 서버 관리자가 재설정해야 합니다."})
            if u.path == "/api/me/recovery-codes":
                try: return self._json(200, room.recovery_codes_generate(user, data))
                except ValueError as e: return self._json(400, {"error": str(e)})
            if u.path == "/api/me/logout-others":
                return self._json(200, room.logout_others(user, self._token()))
            if u.path == "/api/invite/redeem":
                try: return self._json(200, room.invite_link_redeem(user, data.get("token","")))
                except ValueError as e: return self._json(400, {"error": str(e)})
            if u.path == "/api/settings/limits":
                try: return self._json(200, room.update_limits_settings(user, data))
                except ValueError as e: return self._json(400, {"error": str(e)})
            if u.path == "/api/messages":
                msg, reason = room.post_message(
                    user, str(data.get("body", "")),
                    channel_id=data.get("channel_id"),
                    reply_to_id=data.get("reply_to_id"),
                    attachment_ids=data.get("attachment_ids"))
                if not msg:
                    return self._json(403 if reason == "not_channel_member" else
                                      429 if reason not in ("empty", "too_long", "unknown_channel", "bad_reply_target", "bad_attachment") else 400,
                                      {"error": reason})
                routes = room.route_mentions(msg)
                return self._json(201, {"message": msg, "routes": routes})
            m = re.fullmatch(r"/api/channels/(\d+)/knowledge", u.path)
            if m:
                try:
                    return self._json(201, {"item": room.save_knowledge(
                        user, int(m.group(1)), data.get("kind"), data.get("title"),
                        data.get("body"), data.get("url"))})
                except ValueError as e:
                    return self._json(403 if str(e) == "not_channel_member" else 400, {"error": str(e)})
            if u.path == "/api/emergency-stop":
                stop = bool(data.get("stop", True))
                if not room.set_emergency_stop(user, stop):
                    return self._json(403, {"error": "owner_only"})
                return self._json(200, {"emergency_stop": room.safety.emergency_stop})
            m = re.fullmatch(r"/api/messages/(\d+)/regenerate", u.path)
            if m:
                try:
                    return self._json(202, room.regenerate_message(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(403 if str(e)=="not_channel_member" else 400, {"error": str(e)})
            m = re.fullmatch(r"/api/messages/(\d+)/reask", u.path)
            if m:
                try:
                    return self._json(202, room.reask_message(
                        user, int(m.group(1)), str(data.get("participant_id", ""))))
                except ValueError as e:
                    return self._json(403 if str(e)=="not_channel_member" else 400, {"error": str(e)})
            m = re.fullmatch(r"/api/channels/(\d+)/summary", u.path)
            if m:
                try:
                    return self._json(200, room.summarize_channel(
                        user, int(m.group(1)), count=data.get("count", 50),
                        participant_id=data.get("participant_id") or None))
                except ValueError as e:
                    return self._json(403 if str(e)=="not_channel_member" else 400, {"error": str(e)})
            if u.path == "/api/templates":
                try:
                    return self._json(201, {"template": room.create_template(
                        user, data.get("name"), data.get("body"))})
                except ValueError as e:
                    return self._json(400, {"error": str(e)})
            m = re.fullmatch(r"/api/templates/(\d+)/render", u.path)
            if m:
                try:
                    return self._json(200, room.render_template(
                        user, int(m.group(1)), data.get("values") or {}))
                except ValueError as e:
                    return self._json(404, {"error": str(e)})
            m = re.fullmatch(r"/api/channels/(\d+)/(rename|leave)", u.path)
            if m:
                try:
                    if m.group(2)=="rename":
                        return self._json(200, room.rename_channel(user, int(m.group(1)), str(data.get("name",""))))
                    return self._json(200, room.leave_channel(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(400, {"error": str(e)})
            m = re.fullmatch(r"/api/messages/(\d+)/reactions", u.path)
            if m:
                try:
                    return self._json(200, {"message": room.toggle_reaction(user, int(m.group(1)), str(data.get("emoji","")))})
                except ValueError as e:
                    return self._json(403 if str(e)=="not_channel_member" else 400, {"error": str(e)})
            m = re.fullmatch(r"/api/channels/(\d+)/pin", u.path)
            if m:
                try:
                    if data.get("message_id"):
                        return self._json(200, room.set_pin(user, int(m.group(1)), int(data["message_id"])))
                    return self._json(200, room.clear_pin(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(403 if str(e)=="not_channel_member" else 404, {"error": str(e)})
            m = re.fullmatch(r"/api/channels/(\d+)/read", u.path)
            if m:
                return self._json(200, room.mark_read(user, int(m.group(1))))
            # 이하 주인만: 참여자 추가·토큰 발급·입력 중 취소
            if user.get("role") != "owner":
                return self._json(403, {"error": "owner_only"})
            try:
                if u.path == "/api/channels":
                    return self._json(201, {"channel": room.create_channel(user, str(data.get("name", "")), str(data.get("description", data.get("desc", "")) or ""))})
                m = re.fullmatch(r"/api/channels/(\d+)/delete", u.path)
                if m:
                    return self._json(200, {"deleted": room.delete_channel(user, int(m.group(1)))})
                m = re.fullmatch(r"/api/channels/(\d+)/participants", u.path)
                if m:  # 기존 AI를 이 방에 초대
                    return self._json(201, room.invite_to_channel(
                        user, int(m.group(1)), str(data.get("participant_id", ""))))
                m = re.fullmatch(r"/api/channels/(\d+)/participants/([^/]+)/remove", u.path)
                if m:  # AI를 이 방에서 내보내기
                    return self._json(200, room.remove_from_channel(
                        user, int(m.group(1)), unquote(m.group(2))))
                m = re.fullmatch(r"/api/channels/(\d+)/invite-link", u.path)
                if m:
                    return self._json(201, room.invite_link_create(user, int(m.group(1))))
                if u.path == "/api/participants":
                    return self._json(201, {"participant": room.create_participant(data)})
                m = re.fullmatch(r"/api/participants/([^/]+)/bridge-token", u.path)
                if m:
                    return self._json(201, room.rotate_bridge_token(unquote(m.group(1))))
                m = re.fullmatch(r"/api/typing/([^/]+)/cancel", u.path)
                if m:
                    return self._json(200, {"cancelled": room.cancel_typing(unquote(m.group(1)))})
            except ValueError as e:
                return self._json(400, {"error": str(e)})
            return self._json(404, {"error": "not_found"})

        def do_DELETE(self):
            u = urlparse(self.path)
            user = self._user()
            if not user:
                return self._json(401, {"error": "login_required"})
            m = re.fullmatch(r"/api/messages/(\d+)", u.path)
            if m:  # 0.9.0 자기 메시지 삭제
                try:
                    return self._json(200, {"message":
                                            room.delete_message(user, int(m.group(1)))})
                except ValueError as e:
                    code = 403 if str(e) == "not_own_message" else \
                        404 if str(e) == "unknown_message" else 400
                    return self._json(code, {"error": str(e)})
            m = re.fullmatch(r"/api/knowledge/(\d+)", u.path)
            if m:
                try:
                    return self._json(200, room.delete_knowledge(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(403 if str(e) == "not_channel_member" else 404, {"error": str(e)})
            m = re.fullmatch(r"/api/templates/(\d+)", u.path)
            if m:
                try:
                    return self._json(200, room.delete_template(user, int(m.group(1))))
                except ValueError as e:
                    return self._json(404, {"error": str(e)})
            m = re.fullmatch(r"/api/participants/([^/]+)", u.path)
            if m:
                try:
                    return self._json(200, room.delete_participant(user, unquote(m.group(1))))
                except ValueError as e:
                    return self._json(403 if str(e) in ("owner_only", "owner_undeletable") else 404, {"error": str(e)})
            m = re.fullmatch(r"/api/channels/(\d+)/participants/([^/]+)", u.path)
            if m:
                try:
                    return self._json(200, room.remove_from_channel(
                        user, int(m.group(1)), unquote(m.group(2))))
                except ValueError as e:
                    return self._json(403 if str(e) == "owner_only" else 400, {"error": str(e)})
            m = re.fullmatch(r"/api/channels/(\d+)", u.path)
            if m:
                try:
                    return self._json(200, {"deleted": room.delete_channel(user, int(m.group(1)))})
                except ValueError as e:
                    code = 403 if str(e) == "owner_only" else 404 if str(e) == "unknown_channel" else 400
                    return self._json(code, {"error": str(e)})
            return self._json(404, {"error": "not_found"})

        def do_PATCH(self):
            u = urlparse(self.path)
            data = self._body_json()
            user = self._user()
            if not user:
                return self._json(401, {"error": "login_required"})
            try:
                m = re.fullmatch(r"/api/messages/(\d+)", u.path)
                if m:  # 0.9.0 자기 메시지 수정
                    try:
                        return self._json(200, {"message": room.edit_message(
                            user, int(m.group(1)), str(data.get("body", "")))})
                    except ValueError as e:
                        code = 403 if str(e) == "not_own_message" else \
                            404 if str(e) == "unknown_message" else 400
                        return self._json(code, {"error": str(e)})
                m = re.fullmatch(r"/api/templates/(\d+)", u.path)
                if m:
                    return self._json(200, {"template": room.update_template(
                        user, int(m.group(1)), data.get("name"), data.get("body"))})
                if u.path == "/api/me/totp/setup":
                    return self._json(200, room.totp_setup(user, data))
                if u.path == "/api/me/totp/confirm":
                    return self._json(200, room.totp_confirm(user, data))
                if u.path == "/api/me/totp/disable":
                    return self._json(200, room.totp_disable(user, data))
                if u.path == "/api/me/account":
                    return self._json(200, {"participant": room.update_own_account(user, data)})
                if u.path == "/api/me/profile":
                    return self._json(200, {"participant": room.update_own_profile(user, data)})
                m = re.fullmatch(r"/api/participants/([^/]+)", u.path)
                if m:
                    if user.get("role") != "owner":
                        return self._json(403, {"error": "owner_only"})
                    return self._json(200, {"participant":
                                            room.update_participant(unquote(m.group(1)), data)})
            except ValueError as e:
                return self._json(400, {"error": str(e)})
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
    ap.add_argument("--generate-secret", action="store_true",
                    help="AI_ROOM_SECRET으로 쓸 무작위 값을 출력하고 종료")
    args = ap.parse_args(argv)
    if args.hash_password:
        print(hash_password(args.hash_password))
        return 0
    if args.generate_secret:
        print(secrets.token_urlsafe(32))
        return 0
    room = Room(args.config, args.db)
    if room.migration_backup:
        print(f"migration backup: {room.migration_backup}", flush=True)
    if not room.secret:
        print(f"warning: AI_ROOM_SECRET 없음. {SECRET_WARNING}", flush=True)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(room))
    print(f"ai-room {VERSION} listening on {args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
