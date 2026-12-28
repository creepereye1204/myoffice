from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

from app.core import config as settings
from app import container as runtime
from app.core.config import ID_RE, RANK, SHARE_RE
from app.domains.auth.dependencies import optional_user
from app.core.storage import file_dir, read_meta
from fastapi import Depends, Header, HTTPException, Request
from pydantic import BaseModel

# ---------------------------------------------------------------- 파일 접근 (소유자 / 공유 링크)


class Access(BaseModel):
    ws: str
    fid: str
    role: str  # owner | edit | view


def share_path(token: str) -> Path:
    return settings.DATA_DIR / "shares" / f"{token}.json"


def load_share(token: Optional[str]) -> Optional[dict]:
    if not token or not SHARE_RE.match(token):
        return None
    p = share_path(token)
    if not p.exists():
        return None
    sh = json.loads(p.read_text())
    try:
        meta = read_meta(sh["ws"], sh["fid"])
    except HTTPException:
        return None
    if (meta.get("share") or {}).get("token") != token:  # 해제된 링크
        return None
    return sh


def resolve_access(fid: str, user: Optional[dict], share_token: Optional[str]) -> Access:
    """권한이 여러 경로(소유/사용자 공유/링크)로 겹치면 가장 높은 것."""
    if not ID_RE.match(fid):
        raise HTTPException(404, "not found")
    best: Optional[Access] = None
    if user:
        if (file_dir(user["ws"], fid) / "meta.json").exists():
            return Access(ws=user["ws"], fid=fid, role="owner")
        g = runtime.accounts.grant_for(fid, user["id"])
        if g and (file_dir(g["owner_ws"], fid) / "meta.json").exists():
            best = Access(ws=g["owner_ws"], fid=fid, role=g["role"])
    if share_token:
        sh = load_share(share_token)
        if not sh or sh["fid"] != fid:
            if not best:
                raise HTTPException(403, "공유 링크가 유효하지 않습니다")
        else:
            mode = read_meta(sh["ws"], fid)["share"]["mode"]
            if not best or RANK[mode] > RANK[best.role]:
                best = Access(ws=sh["ws"], fid=fid, role=mode)
    if best:
        return best
    if user:
        raise HTTPException(404, "not found")
    raise HTTPException(401, "로그인이 필요합니다")


def access(fid: str, request: Request, u: Optional[dict] = Depends(optional_user),
           x_share: Optional[str] = Header(None)) -> Access:
    a = resolve_access(fid, u, x_share)
    request.state.log_private_values.extend((a.fid, a.ws))
    return a


def owner(a: Access = Depends(access)) -> Access:
    if a.role != "owner":
        raise HTTPException(403, "소유자만 할 수 있습니다")
    return a


def can_edit(a: Access) -> bool:
    return a.role in ("owner", "edit")
