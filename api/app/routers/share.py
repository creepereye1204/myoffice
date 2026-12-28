from __future__ import annotations

import json
import secrets

from app.core import state as runtime
from app.core.access import load_share, owner, share_path
from app.core.security import current_user
from app.core.storage import public, read_meta, write_meta
from app.schemas.files import Access, GrantReq, ShareReq
from fastapi import APIRouter, Depends, HTTPException

link_router = APIRouter()


@link_router.get("/api/shared/{token}")
def shared_info(token: str):
    sh = load_share(token)
    if not sh:
        raise HTTPException(404, "공유 링크가 없거나 해제되었습니다")
    meta = read_meta(sh["ws"], sh["fid"])
    return {**public(meta), "role": meta["share"]["mode"]}


router = APIRouter()


@router.post("/api/files/{fid}/share")
def share(body: ShareReq, a: Access = Depends(owner)):
    if body.mode not in ("edit", "view"):
        raise HTTPException(400, "mode")
    meta = read_meta(a.ws, a.fid)
    token = (meta.get("share") or {}).get("token") or secrets.token_urlsafe(24)
    meta["share"] = {"token": token, "mode": body.mode}
    share_path(token).parent.mkdir(parents=True, exist_ok=True)
    share_path(token).write_text(json.dumps({"ws": a.ws, "fid": a.fid}))
    write_meta(a.ws, meta)
    return meta["share"]


def grants_out(fid: str) -> list:
    return [{"username": g["username"], "name": g["name"], "role": g["role"]} for g in runtime.accounts.grants_of_file(fid)]


@router.get("/api/files/{fid}/grants")
def list_grants(a: Access = Depends(owner)):
    return grants_out(a.fid)


@router.post("/api/files/{fid}/grants")
def add_grant(body: GrantReq, a: Access = Depends(owner)):
    if body.role not in ("edit", "view"):
        raise HTTPException(400, "role")
    target = runtime.accounts.by_username(body.username.strip().lower())
    if not target or target["disabled"]:
        raise HTTPException(404, "그런 아이디의 사용자가 없습니다")
    if target["ws"] == a.ws:
        raise HTTPException(400, "자기 자신에게는 공유할 수 없습니다")
    runtime.accounts.grant(a.fid, a.ws, target["id"], body.role)
    return grants_out(a.fid)


@router.delete("/api/files/{fid}/grants/{username}")
def del_grant(username: str, a: Access = Depends(owner)):
    target = runtime.accounts.by_username(username.lower())
    if target:
        runtime.accounts.revoke(a.fid, target["id"])
    return grants_out(a.fid)


@router.get("/api/shared-with-me")
def shared_with_me(u: dict = Depends(current_user)):
    out = []
    for g in runtime.accounts.grants_to_user(u["id"]):
        try:
            meta = read_meta(g["owner_ws"], g["fid"])
        except HTTPException:
            continue
        out.append({**public(meta), "role": g["role"], "owner": g["owner_name"]})
    out.sort(key=lambda x: x["modified"], reverse=True)
    return out


@router.delete("/api/files/{fid}/share")
def unshare(a: Access = Depends(owner)):
    meta = read_meta(a.ws, a.fid)
    if meta.get("share"):
        share_path(meta["share"]["token"]).unlink(missing_ok=True)
        meta.pop("share")
        write_meta(a.ws, meta)
    return {"ok": True}
