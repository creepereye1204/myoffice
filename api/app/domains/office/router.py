from __future__ import annotations

import time
from typing import Optional

import httpx
import jwt
from app.domains.sharing.access import Access, access, can_edit
from app.core.config import ALLOWED, API_INTERNAL_URL, DS_PUBLIC_PATH, HWP, IMAGE, OO_EDITABLE
from app.core.security import check_sig, decode_token, encode_token, sign
from app.domains.auth.dependencies import optional_user
from app.container import error_logs, rooms
from app.core.storage import clean_name, content_path, file_bytes_response, public, read_meta, store_bytes, write_meta
from app.domains.files.service import doc_type
from app.domains.office.preview import preview_response
from app.domains.office.service import active_docs, clean_user, forcesave, to_internal
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

rooms_router = APIRouter()


@rooms_router.get("/internal/live-rooms", include_in_schema=False)
async def live_rooms():
    return rooms.active_counts()


router = APIRouter()


@router.get("/api/files/{fid}/onlyoffice")
def onlyoffice_config(mobile: bool = False, uid: Optional[str] = None, name: Optional[str] = None,
                      a: Access = Depends(access), user: Optional[dict] = Depends(optional_user)):
    ws, fid = a.ws, a.fid
    meta = read_meta(ws, fid)
    ext = meta["ext"]
    if ext in HWP | IMAGE:
        raise HTTPException(400, "이 형식은 전용 편집기로 엽니다")
    # ONLYOFFICE Community 는 모바일 편집을 막고 매번 라이선스 경고창을 띄운다. 휴대폰은 처음부터 보기로 연다.
    editable = ext in OO_EDITABLE and can_edit(a) and not mobile
    if user:  # 계정 사용자는 기기·탭이 달라도 같은 사람으로
        uid, name = f"u{user['id']}", user["name"]
    uid, name = clean_user(uid, name)
    # 같은 key = 같은 공동 편집 세션 (ONLYOFFICE가 WebSocket으로 실시간 병합)
    key = f"{fid}_{meta['version']}"
    config = {
        "document": {
            "fileType": ext,
            "key": key,
            "title": meta["name"],
            "url": f"{API_INTERNAL_URL}/internal/dl/{ws}/{fid}?sig={sign('oo-dl', ws, fid)}",
            "permissions": {"edit": editable, "download": True, "print": True,
                            "comment": editable, "review": editable, "chat": True},
        },
        "documentType": doc_type(ext),
        "editorConfig": {
            "mode": "edit" if editable else "view",
            "lang": "ko",
            "region": "ko-KR",
            "callbackUrl": f"{API_INTERNAL_URL}/internal/callback/{ws}/{fid}?sig={sign('oo-cb', ws, fid)}",
            "user": {"id": uid, "name": name},
            "coEditing": {"mode": "fast", "change": True},
            "customization": {"forcesave": True, "autosave": True, "compactHeader": False,
                              "hideRightMenu": False, "uiTheme": "theme-classic-light"},
        },
        "type": "mobile" if mobile else "desktop",
        "width": "100%",
        "height": "100%",
    }
    config["token"] = encode_token(config)
    if editable:
        active_docs[key] = time.time()
    # 상대 경로: 페이지와 같은 출처의 /office/ 로 로드 → ONLYOFFICE가 그 호스트 기준으로 URL 생성
    return {"config": config, "apiUrl": f"{DS_PUBLIC_PATH}web-apps/apps/api/documents/api.js"}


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


save_router = APIRouter()


@save_router.post("/api/files/{fid}/save")
async def save_now(a: Access = Depends(access)):
    """편집 화면의 Ctrl+S — 열려 있는 Office 문서를 바로 저장소에 반영 (자동 저장을 기다리지 않음).
    saved=false 면 확인하지 못한 것 (화면에 '저장 실패'로 알림)."""
    if not can_edit(a):
        raise HTTPException(403, "보기 전용입니다")
    meta, saved = await forcesave(a.ws, a.fid, wait=15)
    return {**public(meta), "saved": saved}


@save_router.get("/api/files/{fid}/preview")
async def first_page(a: Access = Depends(access)):
    return preview_response(a.ws, a.fid)
