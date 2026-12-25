import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Optional

from fastapi import HTTPException, Request

from .config import ACCESS_PASSWORD

SESSION_COOKIE_NAME = "paperflow_session"
TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30  # 30 days


def is_auth_enabled() -> bool:
    return bool(ACCESS_PASSWORD)


def _signing_key() -> bytes:
    return hashlib.sha256(f"paperflow-v2-session:{ACCESS_PASSWORD}".encode("utf-8")).digest()


def verify_password(candidate: str) -> bool:
    if not is_auth_enabled():
        return True
    return hmac.compare_digest(candidate.encode("utf-8"), ACCESS_PASSWORD.encode("utf-8"))


def issue_token() -> str:
    payload_bytes = json.dumps(
        {"exp": int(time.time()) + TOKEN_TTL_SECONDS, "n": secrets.token_hex(8)}
    ).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(payload_bytes).decode("ascii").rstrip("=")
    sig = hmac.new(_signing_key(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
    return f"{payload_b64}.{sig_b64}"


def verify_token(token: Optional[str]) -> bool:
    if not is_auth_enabled():
        return True
    if not token or "." not in token:
        return False
    parts = token.split(".", 1)
    if len(parts) != 2:
        return False
    payload_b64, sig_b64 = parts
    expected = hmac.new(_signing_key(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    expected_b64 = base64.urlsafe_b64encode(expected).decode("ascii").rstrip("=")
    if not hmac.compare_digest(sig_b64, expected_b64):
        return False
    try:
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        return isinstance(data.get("exp"), int) and data["exp"] > int(time.time())
    except Exception:
        return False


def extract_token(request: Request, allow_query: bool = False) -> Optional[str]:
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_token:
        return cookie_token
    if allow_query:
        q_token = request.query_params.get("token")
        if q_token:
            return q_token.strip()
    return None


def require_auth(request: Request) -> None:
    if not is_auth_enabled():
        return
    token = extract_token(request, allow_query=False)
    if not verify_token(token):
        raise HTTPException(status_code=401, detail="Unauthorized")
