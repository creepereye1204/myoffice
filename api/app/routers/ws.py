from __future__ import annotations

import json
import time
from typing import Optional

from app.core import state as runtime
from app.core.access import can_edit, resolve_access
from app.core.config import CORS_ORIGINS
from app.core.state import rooms
from app.services.onlyoffice import clean_user
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect

router = APIRouter()


# ---------------------------------------------------------------- 실시간 (WebSocket)
@router.websocket("/ws/files/{fid}")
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
