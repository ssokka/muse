"""ai-room 안전·상한 모듈. 상한값은 설정에서 읽는다(하드코딩 금지 M01)."""
import json, time
from dataclasses import dataclass, field

DEFAULT_CONFIG = {
 "consecutive_limit": 6, "cooldown_sec": 600,
 "hourly_per_ai": 30, "hourly_total": 120,
 "daily_per_ai": 200, "daily_total": 800,
 "daily_tokens_per_ai": 200000, "daily_tokens_total": 1000000,
 "chat_retention_days": 30, "error_suppress_sec": 600,
 "max_in_flight": 2, "retry_limit": 1, "session_ttl_sec": 86400,
}
def load_config(path=None):
    cfg = dict(DEFAULT_CONFIG)
    if path:
        with open(path, encoding="utf-8") as f: cfg.update(json.load(f))
    return cfg

@dataclass
class Safety:
    config: dict = field(default_factory=lambda: dict(DEFAULT_CONFIG))
    emergency_stop: bool = False
    _events: list = field(default_factory=list)  # (ts, ai, tokens)
    _consecutive: dict = field(default_factory=dict)
    _cooldown_until: dict = field(default_factory=dict)
    _last_error_alert: dict = field(default_factory=dict)
    _in_flight: int = 0
    _retries: dict = field(default_factory=dict)

    def check_permission(self, role, action):
        # 주인만 비상정지·설정 변경, AI는 일반 답글만
        if action in ("emergency_stop", "config_change", "delete_all"):
            return role == "owner"
        return role in ("owner", "ai")

    def check_call(self, ai, tokens=0, now=None):
        now = time.time() if now is None else now
        if self.emergency_stop:
            return False, "emergency_stop"
        if now < self._cooldown_until.get(ai, 0):
            return False, "cooldown"
        if self._consecutive.get(ai, 0) >= self.config["consecutive_limit"]:
            self._cooldown_until[ai] = now + self.config["cooldown_sec"]
            self._consecutive[ai] = 0
            return False, "consecutive_limit"
        for window, per, total, tok_per, tok_tot in [
            (3600, "hourly_per_ai", "hourly_total", None, None),
            (86400, "daily_per_ai", "daily_total", "daily_tokens_per_ai", "daily_tokens_total")]:
            ev = [e for e in self._events if now - e[0] < window]
            if sum(1 for e in ev if e[1] == ai) >= self.config[per]: return False, per
            if len(ev) >= self.config[total]: return False, total
            if tok_per:
                if sum(e[2] for e in ev if e[1] == ai) + tokens > self.config[tok_per]: return False, tok_per
                if sum(e[2] for e in ev) + tokens > self.config[tok_tot]: return False, tok_tot
        return True, "ok"

    def reset_consecutive(self):
        # 주인 발언 시 연속 답글 카운터를 초기화한다.
        self._consecutive.clear()

    def record_call(self, ai, tokens=0, now=None, consecutive=True):
        now = time.time() if now is None else now
        self._events.append((now, ai, tokens))
        self._consecutive[ai] = self._consecutive.get(ai, 0) + 1 if consecutive else 0

    def begin_call(self):
        # 동시 실행 상한(max_in_flight)을 넘으면 거절한다.
        if self._in_flight >= self.config["max_in_flight"]:
            return False, "max_in_flight"
        self._in_flight += 1
        return True, "ok"

    def end_call(self):
        self._in_flight = max(0, self._in_flight - 1)

    def retry_allowed(self, key):
        # 같은 실패는 retry_limit회까지만 다시 시도한다.
        used = self._retries.get(key, 0)
        if used >= self.config["retry_limit"]:
            return False
        self._retries[key] = used + 1
        return True

    def session_expired(self, started_at, now=None):
        now = time.time() if now is None else now
        return now - started_at >= self.config["session_ttl_sec"]

    def expired_chat_ids(self, messages, now=None):
        now = time.time() if now is None else now
        cutoff = now - self.config["chat_retention_days"] * 86400
        return [m["id"] for m in messages if m.get("kind") == "chat" and m["ts"] < cutoff]

    def should_alert_error(self, key, now=None):
        now = time.time() if now is None else now
        if now - self._last_error_alert.get(key, -1e18) < self.config["error_suppress_sec"]:
            return False
        self._last_error_alert[key] = now
        return True
