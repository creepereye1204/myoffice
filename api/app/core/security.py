from __future__ import annotations

import hashlib
import hmac
import time
from typing import Optional

import jwt
from app.core import config as settings
from app.core import state as runtime
from app.core.config import SIGN_SECRET
from app.core.storage import ws_dir
from fastapi import Depends, Header, HTTPException, Request


def sign(*parts: str) -> str:
    return hmac.new(SIGN_SECRET, "|".join(parts).encode(), hashlib.sha256).hexdigest()


def check_sig(sig: str, *parts: str) -> None:
    if not hmac.compare_digest(sig or "", sign(*parts)):
        raise HTTPException(403, "bad signature")


def bearer(authorization: Optional[str]) -> Optional[str]:
    return authorization[7:] if authorization and authorization.startswith("Bearer ") else None


def optional_user(request: Request, authorization: Optional[str] = Header(None)) -> Optional[dict]:
    u = runtime.accounts.session_user(bearer(authorization))
    if u:
        request.state.error_log_uid = u["id"]
    return u


def current_user(u: Optional[dict] = Depends(optional_user)) -> dict:
    if not u:
        raise HTTPException(401, "로그인이 필요합니다")
    return u


def admin_user(u: dict = Depends(current_user)) -> dict:
    if not u["is_admin"]:
        raise HTTPException(403, "관리자만 할 수 있습니다")
    return u


def workspace(u: dict = Depends(current_user)) -> str:
    d = ws_dir(u["ws"])
    d.mkdir(parents=True, exist_ok=True)
    return u["ws"]


_fails: dict[str, list[float]] = {}


def client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        return xff.split(",")[-1].strip()
    return request.client.host if request.client else ""


def too_many(key: str, limit: int = 10, window: int = 600) -> bool:
    now = time.time()
    lst = [t for t in _fails.get(key, []) if now - t < window]
    _fails[key] = lst
    return len(lst) >= limit


def encode_token(payload: dict) -> str:
    return jwt.encode(payload, settings.JWT_SECRET, algorithm="HS256")


def decode_token(token: str) -> dict:
    return jwt.decode(token, settings.JWT_SECRET, algorithms=["HS256"])
