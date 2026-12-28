from __future__ import annotations

import hashlib
import hmac
import time
from typing import Optional

import jwt
from app.core import config as settings
from app.core.config import SIGN_SECRET
from fastapi import HTTPException, Request


def sign(*parts: str) -> str:
    return hmac.new(SIGN_SECRET, "|".join(parts).encode(), hashlib.sha256).hexdigest()


def check_sig(sig: str, *parts: str) -> None:
    if not hmac.compare_digest(sig or "", sign(*parts)):
        raise HTTPException(403, "bad signature")


def bearer(authorization: Optional[str]) -> Optional[str]:
    return authorization[7:] if authorization and authorization.startswith("Bearer ") else None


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
