"""ai-room AI 게이트웨이: @멘션 라우팅 + Gemini 무료 API + 전달 다리 큐.

- 참여자 목록·종류(kind)는 서버 설정에서만 불러온다(이름 하드코딩 금지 M01).
  kind: "gemini"(Gemini 무료 API 직접 호출) | "bridge"(팀장뮤즈 전달 다리 큐)
- GEMINI_API_KEY는 환경변수(.env)에서만 읽는다. 코드·설정·git에 넣지 않는다.
- 호출 전 상한 검사(safety.check_call)를 거치고, 응답 토큰 사용량을 기록한다.
표준 라이브러리만 사용한다.
"""
import json
import os
import urllib.request

GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemini-2.5-flash"  # 설정 gemini_model 또는 GEMINI_MODEL로 교체 가능


def parse_mentions(body, participants):
    """본문의 @이름 또는 @id 멘션을 참여자 목록과 대조해 대상 id를 순서대로 반환.

    이름이 긴 참여자부터 대조해 부분 일치를 피하고, 중복은 한 번만 센다.
    """
    body = body or ""
    found = []
    ai = [p for p in participants.values() if p.get("role") == "ai"]
    for p in sorted(ai, key=lambda x: -len(x.get("name", ""))):
        for token in ("@" + p.get("name", ""), "@" + p["id"]):
            if token != "@" and token in body:
                if p["id"] not in found:
                    found.append(p["id"])
                break
    # 본문에 등장한 순서대로 정렬
    def pos(pid):
        p = participants[pid]
        idx = [body.find("@" + p.get("name", "")), body.find("@" + pid)]
        idx = [i for i in idx if i >= 0]
        return min(idx) if idx else len(body)
    return sorted(found, key=pos)


class GeminiError(Exception):
    pass


class GeminiClient:
    """Gemini generateContent REST 클라이언트. transport 주입으로 시험 가능."""

    def __init__(self, api_key=None, model=None, transport=None, timeout=60):
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self.model = model or os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL
        self.transport = transport or self._http_transport
        self.timeout = timeout

    @property
    def configured(self):
        return bool(self.api_key)

    def _http_transport(self, url, headers, payload):
        req = urllib.request.Request(
            url, data=json.dumps(payload).encode(),
            headers={**headers, "Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode())
        except Exception as e:  # 비밀값·응답 본문을 오류 메시지에 싣지 않는다
            raise GeminiError(f"gemini_http_error:{type(e).__name__}") from None

    def generate(self, prompt):
        """(응답 텍스트, 총 토큰 수) 반환. 실패 시 GeminiError."""
        if not self.configured:
            raise GeminiError("gemini_key_missing")
        url = GEMINI_ENDPOINT.format(model=self.model)
        payload = {"contents": [{"parts": [{"text": prompt}]}]}
        data = self.transport(url, {"x-goog-api-key": self.api_key}, payload)
        try:
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts).strip()
        except (KeyError, IndexError, TypeError):
            raise GeminiError("gemini_empty_response") from None
        if not text:
            raise GeminiError("gemini_empty_response")
        tokens = int((data.get("usageMetadata") or {}).get("totalTokenCount") or 0)
        return text, tokens
