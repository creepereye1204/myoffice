from __future__ import annotations

import time

import httpx
import jwt
from app.core.config import ALLOWED, IMAGE
from app.core.security import check_sig, decode_token
from app.core.state import error_logs, rooms
from app.core.storage import clean_name, content_path, file_bytes_response, read_meta, store_bytes, write_meta
from app.services.onlyoffice import active_docs, to_internal
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

rooms_router = APIRouter()


@rooms_router.get("/internal/live-rooms", include_in_schema=False)
async def live_rooms():
    return rooms.active_counts()


router = APIRouter()


@router.get("/internal/dl/{ws}/{fid}")
def oo_download(ws: str, fid: str, sig: str):
    check_sig(sig, "oo-dl", ws, fid)
    meta = read_meta(ws, fid)
    if meta["ext"] in IMAGE:
        raise HTTPException(400, "이미지는 이미지 편집기로 엽니다")
    return file_bytes_response(ws, meta)


@router.post("/internal/callback/{ws}/{fid}")
async def oo_callback(ws: str, fid: str, sig: str, request: Request):
    check_sig(sig, "oo-cb", ws, fid)
    body = await request.json()
    token = body.get("token")
    if not token:
        auth = request.headers.get("Authorization", "")
        token = auth[7:] if auth.startswith("Bearer ") else None
    if not token:
        return JSONResponse({"error": 1, "message": "no token"}, status_code=403)
    try:
        payload = decode_token(token)
    except jwt.PyJWTError:
        return JSONResponse({"error": 1, "message": "bad token"}, status_code=403)
    payload = payload.get("payload", payload)  # 헤더 토큰이면 payload 안에 들어있다
    status = payload.get("status")
    key = payload.get("key")
    if key and status == 1:
        active_docs[key] = time.time()
    elif key and status in (2, 3, 4):
        active_docs.pop(key, None)
    if status in (3, 7):
        error_logs.server(request.scope, 200, message=f"ONLYOFFICE 저장 콜백 오류 ({status})")
    if status in (2, 6):  # 2: 편집 종료 후 저장, 6: 강제 저장
        try:
            meta = read_meta(ws, fid)
        except HTTPException:  # 편집 중에 파일(또는 계정)이 지워졌으면 저장할 곳이 없다 → 정상 처리
            return {"error": 0}
        if meta["ext"] in IMAGE:
            return {"error": 1}
        request.state.log_private_values.extend((fid, ws, sig))
        url = payload.get("url")
        if not url:
            error_logs.server(request.scope, 200, message="ONLYOFFICE 저장 결과 주소 없음")
            return {"error": 1}
        async with httpx.AsyncClient(timeout=120) as c:
            r = None
            for u in (to_internal(url), url):
                try:
                    r = await c.get(u)
                    if r.status_code == 200:
                        break
                except httpx.HTTPError:
                    r = None
            if r is None or r.status_code != 200:
                error_logs.server(request.scope, 200, message="ONLYOFFICE 저장 결과 다운로드 실패")
                return {"error": 1}
        new_ext = (payload.get("filetype") or meta["ext"]).lower()
        if new_ext != meta["ext"] and new_ext in ALLOWED - IMAGE:
            content_path(ws, meta).unlink(missing_ok=True)
            meta["ext"] = new_ext
            meta["name"] = clean_name(meta["name"].rsplit(".", 1)[0], new_ext)
        store_bytes(ws, meta, r.content)
        if status == 2:
            meta["version"] += 1  # 세션이 끝났으니 다음 편집은 새 key
        write_meta(ws, meta)
        # 편집기 자체 저장(Ctrl+S 등)이 저장소에 반영됐음을 편집 화면에 알림 → '저장했습니다'
        await rooms.broadcast(fid, {"type": "oo-saved", "forcesavetype": payload.get("forcesavetype")})
    return {"error": 0}
