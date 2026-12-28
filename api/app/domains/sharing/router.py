from __future__ import annotations

import json
import secrets
import time
from typing import Optional

from app import container as runtime
from app.domains.sharing.access import Access, can_edit, load_share, owner, resolve_access, share_path
from app.core.config import CORS_ORIGINS
from app.domains.auth.dependencies import current_user
from app.container import rooms
from app.core.storage import public, read_meta, write_meta
from app.domains.office.service import clean_user
from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect

from .schemas import GrantReq, ShareReq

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



ws_router = APIRouter()


# ---------------------------------------------------------------- 실시간 (WebSocket)
@ws_router.websocket("/ws/files/{fid}")
async def file_socket(sock: WebSocket, fid: str, uid: str = "", name: str = "",
                      t: Optional[str] = None, s: Optional[str] = None):
    """접속자 표시 + 마우스 포인터 + HWP 편집 잠금 + 저장 알림.
    (Office 문서의 글자 단위 공동 편집은 ONLYOFFICE 자체 WebSocket이 처리한다.)"""
    origin = sock.headers.get("origin")
    if origin and origin not in CORS_ORIGINS:
        await sock.close(code=4403)
        return
    user = runtime.accounts.session_user(t)
    try:
        a = resolve_access(fid, user, s)
    except HTTPException:
        await sock.close(code=4401)
        return
    uid, name = clean_user(f"u{user['id']}" if user else uid, user["name"] if user else name)
    await sock.accept()
    await rooms.join(fid, uid, name, sock, editor=can_edit(a))
    grace = None  # 갑자기 끊김: 편집 잠금을 잠시 유지
    next_cursor = 0.0
    try:
        while True:
            raw = await sock.receive_text()
            msg = json.loads(raw)
            if not isinstance(msg, dict):
                continue
            t = msg.get("type")
            if t == "bye":  # 창을 닫음 → 잠금을 바로 넘김
                grace = 0
                break
            if t == "ping":
                await sock.send_json({"type": "pong"})
            elif t == "cursor":
                now = time.monotonic()
                if now >= next_cursor and len(raw) <= 256 and await rooms.cursor(fid, uid, msg):
                    next_cursor = now + 0.04
            elif t == "name":
                await rooms.rename_user(fid, uid, clean_user(uid, msg.get("name"))[1])
            elif t == "release":
                await rooms.release(fid, uid)
            elif t == "request":
                await rooms.request_lock(fid, uid)
    except (WebSocketDisconnect, RuntimeError, ValueError):
        pass
    finally:
        await rooms.leave(fid, uid, sock, grace=grace)
