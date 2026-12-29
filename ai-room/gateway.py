"""ai-room AI 게이트웨이: @멘션 라우팅 + API 프리셋 5종 + 전달 다리.

- 참여자는 DB participants 테이블에서 불러온다(이름 하드코딩 금지 M01).
  kind: "api"(API 직접 호출) | "bridge"(전달 다리 큐) | "owner"
- API 키는 DB에 Fernet 암호화 저장한다. 마스터키는 .env의 AI_ROOM_SECRET이며
  분실·변경 시 기존 키를 복호화할 수 없으므로 .env를 반드시 백업한다.
  키 평문은 화면·git·Issue에 다시 노출하지 않는다.
- 호출 전 상한 검사(safety.check_call)를 거치고, 응답 토큰 사용량을 기록한다.
"""
import base64
import hashlib
import json
import os
import urllib.request

# API형 프리셋: 제공자별 엔드포인트와 기본 모델. 모델은 참여자별로 바꿀 수 있다.
PROVIDERS = {
    "openai": {"label": "OpenAI", "default_model": "gpt-4o-mini",
               "url": "https://api.openai.com/v1/chat/completions", "style": "openai",
               "key_url": "https://platform.openai.com/api-keys"},
    "anthropic": {"label": "Anthropic", "default_model": "claude-3-5-haiku-latest",
                  "url": "https://api.anthropic.com/v1/messages", "style": "anthropic",
                   "key_url": "https://console.anthropic.com/settings/keys"},
    "gemini": {"label": "Gemini", "default_model": "gemini-2.5-flash",
               "url": "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
               "style": "gemini", "key_url": "https://aistudio.google.com/apikey"},
    "groq": {"label": "Groq", "default_model": "llama-3.3-70b-versatile",
             "url": "https://api.groq.com/openai/v1/chat/completions", "style": "openai",
             "key_url": "https://console.groq.com/keys"},
    "openrouter": {"label": "OpenRouter", "default_model": "openai/gpt-4o-mini",
                   "url": "https://openrouter.ai/api/v1/chat/completions", "style": "openai",
                   "key_url": "https://openrouter.ai/keys"},
}

GEMINI_ENDPOINT = PROVIDERS["gemini"]["url"]
DEFAULT_MODEL = PROVIDERS["gemini"]["default_model"]


def parse_mentions(body, participants):
    """본문의 @호출명/@이름/@id 멘션을 참여자 목록과 대조해 대상 id를 순서대로 반환.

    이름이 긴 참여자부터 대조해 부분 일치를 피하고, 중복은 한 번만 센다.
    비활성 참여자는 부르지 않는다.
    """
    body = body or ""
    ai = [p for p in participants.values()
          if p.get("role") == "ai" and p.get("active", True)]
    if "@전체" in body or "@all" in body:  # 활성 AI 모두 호출
        return [p["id"] for p in ai]
    found = []
    def tokens(p):
        return ["@" + t for t in (p.get("mention_name"), p.get("name"), p["id"]) if t]
    for p in sorted(ai, key=lambda x: -max(len(t) for t in tokens(x))):
        if any(t != "@" and t in body for t in tokens(p)):
            if p["id"] not in found:
                found.append(p["id"])
    def pos(pid):
        idx = [body.find(t) for t in tokens(participants[pid])]
        idx = [i for i in idx if i >= 0]
        return min(idx) if idx else len(body)
    return sorted(found, key=pos)


class ApiError(Exception):
    pass


GeminiError = ApiError  # 기존 이름 호환


# ---- Fernet 암호화 (마스터키 AI_ROOM_SECRET) ----
def _fernet(secret):
    if not secret:
        raise ApiError("secret_missing")
    try:
        from cryptography.fernet import Fernet
    except ImportError:
        raise ApiError("cryptography_missing") from None
    # 어떤 길이의 비밀값이든 SHA-256으로 Fernet 키(32바이트)로 파생한다.
    key = base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest())
    return Fernet(key)


def encrypt_api_key(secret, plain):
    return _fernet(secret).encrypt(plain.encode()).decode()


def decrypt_api_key(secret, cipher):
    try:
        return _fernet(secret).decrypt(cipher.encode()).decode()
    except ApiError:
        raise
    except Exception:
        # AI_ROOM_SECRET 분실·변경 시 여기로 온다. 평문·암호문은 오류에 싣지 않는다.
        raise ApiError("decrypt_failed") from None


class ApiClient:
    """프리셋 5종 공통 클라이언트. transport 주입으로 시험 가능."""

    def __init__(self, transport=None, timeout=60):
        self.transport = transport or self._http_transport
        self.timeout = timeout

    def _http_transport(self, url, headers, payload):
        req = urllib.request.Request(
            url, data=json.dumps(payload).encode(),
            headers={**headers, "Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode())
        except Exception as e:  # 비밀값·응답 본문을 오류 메시지에 싣지 않는다
            raise ApiError(f"api_http_error:{type(e).__name__}") from None

    def _request(self, provider, model, api_key, system, prompt, max_tokens=1024, temperature=None):
        preset = PROVIDERS.get(provider)
        if not preset:
            raise ApiError("unknown_provider")
        if not api_key:
            raise ApiError(f"{provider}_key_missing")
        model = model or preset["default_model"]
        style = preset["style"]
        if style == "gemini":
            url = preset["url"].format(model=model)
            headers = {"x-goog-api-key": api_key}
            text = f"{system}\n\n{prompt}" if system else prompt
            payload = {"contents": [{"parts": [{"text": text}]}],
                       "generationConfig": {"maxOutputTokens": max_tokens, **({"temperature": temperature} if temperature is not None else {})}}
        elif style == "anthropic":
            url = preset["url"]
            headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
            payload = {"model": model, "max_tokens": max_tokens, **({"temperature": temperature} if temperature is not None else {}),
                       "messages": [{"role": "user", "content": prompt}]}
            if system:
                payload["system"] = system
        else:  # openai 호환 (OpenAI·Groq·OpenRouter)
            url = preset["url"]
            headers = {"Authorization": f"Bearer {api_key}"}
            messages = ([{"role": "system", "content": system}] if system else []) + \
                       [{"role": "user", "content": prompt}]
            payload = {"model": model, "messages": messages, "max_tokens": max_tokens, **({"temperature": temperature} if temperature is not None else {})}
        return url, headers, payload

    def _parse(self, provider, data):
        style = PROVIDERS[provider]["style"]
        try:
            if style == "gemini":
                parts = data["candidates"][0]["content"]["parts"]
                text = "".join(p.get("text", "") for p in parts).strip()
                tokens = int((data.get("usageMetadata") or {}).get("totalTokenCount") or 0)
            elif style == "anthropic":
                text = "".join(b.get("text", "") for b in data["content"]
                               if b.get("type") == "text").strip()
                usage = data.get("usage") or {}
                tokens = int(usage.get("input_tokens") or 0) + int(usage.get("output_tokens") or 0)
            else:
                text = data["choices"][0]["message"]["content"].strip()
                tokens = int((data.get("usage") or {}).get("total_tokens") or 0)
        except (KeyError, IndexError, TypeError, AttributeError):
            raise ApiError("api_empty_response") from None
        if not text:
            raise ApiError("api_empty_response")
        return text, tokens

    def generate(self, provider, model, api_key, system, prompt, temperature=None):
        """(응답 텍스트, 총 토큰 수) 반환. 실패 시 ApiError."""
        url, headers, payload = self._request(provider, model, api_key, system, prompt, temperature=temperature)
        return self._parse(provider, self.transport(url, headers, payload))

    def test(self, provider, model, api_key):
        """키 저장 전 시험 호출. 성공하면 True, 실패하면 ApiError."""
        url, headers, payload = self._request(
            provider, model, api_key, "", "ping", max_tokens=1)
        self._parse(provider, self.transport(url, headers, payload))
        return True


class GeminiClient:
    """기존 Gemini 전용 클라이언트(호환용). 새 코드는 ApiClient를 쓴다."""

    def __init__(self, api_key=None, model=None, transport=None, timeout=60):
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self.model = model or os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL
        self._client = ApiClient(transport=transport, timeout=timeout)

    @property
    def configured(self):
        return bool(self.api_key)

    def generate(self, prompt):
        return self._client.generate("gemini", self.model, self.api_key, "", prompt)
