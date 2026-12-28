from __future__ import annotations

from typing import Optional

from app import container as runtime
from app.core.security import bearer
from app.core.storage import ws_dir
from fastapi import Depends, Header, HTTPException, Request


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
