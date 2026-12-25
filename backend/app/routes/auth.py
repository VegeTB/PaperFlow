import time
from collections import defaultdict, deque
from typing import Deque, Dict

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from ..auth import (
    SESSION_COOKIE_NAME,
    TOKEN_TTL_SECONDS,
    extract_token,
    is_auth_enabled,
    issue_token,
    verify_password,
    verify_token,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

_LOGIN_WINDOW_SEC = 300
_MAX_FAILED_ATTEMPTS = 10
_failed_attempts: Dict[str, Deque[float]] = defaultdict(deque)


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if fwd:
        return fwd
    return request.client.host if request.client else "unknown"


def _prune_attempts(ip: str, now: float) -> Deque[float]:
    q = _failed_attempts[ip]
    cutoff = now - _LOGIN_WINDOW_SEC
    while q and q[0] < cutoff:
        q.popleft()
    return q


def _is_https_request(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return proto == "https" or request.url.scheme == "https"


class LoginBody(BaseModel):
    password: str = ""


@router.get("/status")
def auth_status(request: Request):
    enabled = is_auth_enabled()
    token = extract_token(request, allow_query=False)
    return {
        "authRequired": enabled,
        "authenticated": (not enabled) or verify_token(token),
    }


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response):
    if not is_auth_enabled():
        return {"ok": True, "authRequired": False, "token": ""}

    ip = _client_ip(request)
    now = time.monotonic()
    attempts = _prune_attempts(ip, now)
    if len(attempts) >= _MAX_FAILED_ATTEMPTS:
        raise HTTPException(status_code=429, detail="尝试次数过多，请 5 分钟后再试")

    if not verify_password(body.password):
        attempts.append(now)
        raise HTTPException(status_code=401, detail="访问口令不正确")

    _failed_attempts.pop(ip, None)
    token = issue_token()
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        max_age=TOKEN_TTL_SECONDS,
        path="/",
    )
    return {"ok": True, "authRequired": True, "token": token}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}
