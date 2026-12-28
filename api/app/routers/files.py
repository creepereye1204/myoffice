from __future__ import annotations

import fcntl
import shutil
import time
from typing import Optional
from urllib.parse import quote

from app import google_drive
from app.core import config as settings
from app.core import state as runtime
from app.core.access import access, can_edit, owner, share_path
from app.core.config import API_INTERNAL_URL, APP_NEW, DEFAULT_NAMES, DS_PUBLIC_PATH, HWP, IMAGE, OO_EDITABLE, PDF
from app.core.security import check_sig, encode_token, optional_user, sign, workspace
from app.core.state import rooms
from app.core.storage import (
    clean_name,
    content_path,
    create_file,
    file_bytes_response,
    file_dir,
    file_placement,
    lock_folders,
    public,
    read_folders,
    read_meta,
    require_folder,
    save_binary,
    store_bytes,
    workspace_files,
    write_meta,
)
from app.schemas.files import Access, Convert, DriveImport, DriveToken, FileFolder, NewFile, Placement, Rename
from app.services.documents import check_file_size, doc_type, new_document, upload_extension
from app.services.onlyoffice import active_docs, clean_user, convert_bytes, flush_onlyoffice, forcesave
from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

list_router = APIRouter()


@list_router.get("/api/files")
def list_files(ws: str = Depends(workspace)):
    return workspace_files(ws)


create_router = APIRouter()


@create_router.post("/api/files/new")
def new_file(body: NewFile, ws: str = Depends(workspace)):
    kind = body.type.lower()
    ext, data = new_document(kind)
    name = body.name or ("이미지" if kind == "image" else DEFAULT_NAMES[kind])
    return public(create_file(ws, name, ext, data, kind if kind in APP_NEW else None))


@create_router.post("/api/files/upload")
async def upload(file: UploadFile = File(...), ws: str = Depends(workspace)):
    name = file.filename or "upload"
    ext = upload_extension(name)
    data = await file.read(settings.MAX_FILE_BYTES + 1)
    return public(await run_in_threadpool(create_file, ws, name, ext, data))


@create_router.post("/api/files/drive/import")
async def import_drive(body: DriveImport, request: Request, ws: str = Depends(workspace)):
    token = body.token(request)
    path = f"{google_drive.FILES}/{body.drive_file_id}"
    metadata = google_drive.response_json(await google_drive.request(
        "GET", path, token, params={"fields": "id,name,mimeType,size", "supportsAllDrives": "true"},
    ))
    name, mime = metadata.get("name"), metadata.get("mimeType")
    if not isinstance(name, str) or not name or not isinstance(mime, str):
        raise HTTPException(502, "Google 드라이브 파일 정보가 올바르지 않습니다")

    native_ext = google_drive.NATIVE_EXPORTS.get(mime)
    if native_ext:
        name = clean_name(name, native_ext)
        path += "/export"
        params = {"mimeType": google_drive.MIME_TYPES[native_ext]}
    else:
        if mime.startswith("application/vnd.google-apps."):
            raise HTTPException(400, "지원하지 않는 Google 드라이브 파일 형식입니다")
        params = {"alt": "media", "supportsAllDrives": "true"}
        try:
            size = int(metadata.get("size", 0))
        except (ValueError, TypeError, OverflowError):
            raise HTTPException(502, "Google 드라이브 파일 크기가 올바르지 않습니다") from None
        google_drive.check_size(size, settings.MAX_FILE_BYTES)

    ext = upload_extension(name)
    response = await google_drive.request("GET", path, token, params=params, limit=settings.MAX_FILE_BYTES)
    google_drive.check_response(response)
    meta = await run_in_threadpool(
        create_file, ws, name, ext, response.content,
        drive_file_id=None if native_ext else body.drive_file_id,
    )
    return public(meta)


@create_router.patch("/api/files/{fid}/folder")
def move_file(body: FileFolder, a: Access = Depends(owner)):
    with lock_folders(a.ws):
        if body.folder is not None:
            require_folder(read_folders(a.ws), body.folder)
        meta = read_meta(a.ws, a.fid)
        if meta.get("folder") != body.folder:
            write_meta(a.ws, meta, placement={"folder": body.folder, "pos": None})
        return file_placement(read_meta(a.ws, a.fid))


@create_router.patch("/api/files/{fid}/position")
def position_file(body: Placement, a: Access = Depends(owner)):
    with lock_folders(a.ws):
        meta = read_meta(a.ws, a.fid)
        write_meta(a.ws, meta, placement={"pos": body.model_dump()})
        return file_placement(read_meta(a.ws, a.fid))


detail_router = APIRouter()


@detail_router.get("/api/files/{fid}")
def get_file(a: Access = Depends(access)):
    meta = read_meta(a.ws, a.fid)
    out = {**public(meta), "role": a.role}
    if a.role == "owner" and meta.get("share"):
        out["share"] = meta["share"]
    return out


router = APIRouter()


@router.patch("/api/files/{fid}")
async def rename(body: Rename, a: Access = Depends(access)):
    if not can_edit(a):
        raise HTTPException(403, "보기 전용입니다")
    meta = read_meta(a.ws, a.fid)
    meta["name"] = clean_name(body.name, meta["ext"])
    write_meta(a.ws, meta)
    await rooms.broadcast(a.fid, {"type": "renamed", "name": meta["name"]})
    return public(meta)


@router.delete("/api/files/{fid}")
def delete(a: Access = Depends(owner)):
    with lock_folders(a.ws):
        meta = read_meta(a.ws, a.fid)
        if meta.get("share"):
            share_path(meta["share"]["token"]).unlink(missing_ok=True)
        runtime.accounts.revoke_file(a.fid)
        shutil.rmtree(file_dir(a.ws, a.fid), ignore_errors=True)
    return {"ok": True}


@router.get("/api/files/{fid}/content")
def content(a: Access = Depends(access)):
    meta = read_meta(a.ws, a.fid)
    return file_bytes_response(a.ws, meta, headers={"X-File-Version": str(meta["version"]), "Cache-Control": "no-store",
                                                    "Access-Control-Expose-Headers": "X-File-Version"})


@router.put("/api/files/{fid}/content")
async def put_content(request: Request, a: Access = Depends(access),
                      x_client: Optional[str] = Header(None), x_base_version: Optional[int] = Header(None)):
    """이미지, PDF 또는 한글 편집기 저장."""
    if not can_edit(a):
        raise HTTPException(403, "보기 전용입니다")
    meta = read_meta(a.ws, a.fid)
    if meta["ext"] in IMAGE | PDF:
        if meta["ext"] == "svg":
            raise HTTPException(400, "SVG 편집 내용은 PNG 사본으로 저장하세요")
        data = bytearray()
        async for chunk in request.stream():
            check_file_size(len(data) + len(chunk))
            data.extend(chunk)
        return await run_in_threadpool(save_binary, a.ws, a.fid, meta["ext"], bytes(data), x_base_version)
    if meta["ext"] not in HWP:
        raise HTTPException(400, "이 형식은 ONLYOFFICE에서 저장됩니다")
    holder = rooms.lock_holder(a.fid)
    if holder and holder != x_client:
        raise HTTPException(409, "다른 사람이 편집 중입니다")
    if x_base_version is not None and x_base_version != meta["version"]:
        raise HTTPException(409, "그 사이 다른 사람이 저장했습니다. 최신 내용을 다시 불러오세요")
    data = await request.body()
    if not data:
        raise HTTPException(400, "empty body")
    store_bytes(a.ws, meta, data)
    meta["version"] += 1
    write_meta(a.ws, meta)
    by = rooms.name_of(a.fid, x_client)
    await rooms.broadcast(a.fid, {"type": "saved", "version": meta["version"], "by": by}, exclude=x_client)
    return public(meta)


@router.get("/api/files/{fid}/download-link")
def download_link(a: Access = Depends(access)):
    """브라우저 다운로드용 단기 서명 링크 (헤더를 붙일 수 없는 <a href> 용)."""
    meta = read_meta(a.ws, a.fid)
    exp = str(int(time.time()) + 300)
    return {"url": f"/dl/{a.ws}/{a.fid}?exp={exp}&sig={sign('dl', a.ws, a.fid, exp)}", "name": meta["name"]}


@router.get("/dl/{ws}/{fid}")
def download(ws: str, fid: str, exp: str, sig: str):
    check_sig(sig, "dl", ws, fid, exp)
    if int(exp) < time.time():
        raise HTTPException(403, "link expired")
    meta = read_meta(ws, fid)
    return file_bytes_response(ws, meta, filename=meta["name"])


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


conversion_router = APIRouter()


@conversion_router.post("/api/files/{fid}/save")
async def save_now(a: Access = Depends(access)):
    """편집 화면의 Ctrl+S — 열려 있는 Office 문서를 바로 저장소에 반영 (자동 저장을 기다리지 않음).
    saved=false 면 확인하지 못한 것 (화면에 '저장 실패'로 알림)."""
    if not can_edit(a):
        raise HTTPException(403, "보기 전용입니다")
    meta, saved = await forcesave(a.ws, a.fid, wait=15)
    return {**public(meta), "saved": saved}


@conversion_router.post("/api/files/{fid}/drive/save")
async def save_drive(body: DriveToken, request: Request, a: Access = Depends(access)):
    if not can_edit(a):
        raise HTTPException(403, "보기 전용입니다")
    token = body.token(request)
    # Serialize Drive writes across API workers without blocking the event loop.
    try:
        lock = (file_dir(a.ws, a.fid) / ".drive-save.lock").open("a")
    except FileNotFoundError:
        raise HTTPException(404, "파일을 찾을 수 없습니다") from None
    with lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise HTTPException(409, "Google 드라이브에 저장 중입니다") from None
        meta = read_meta(a.ws, a.fid)
        data = content_path(a.ws, meta).read_bytes()
        # The Drive link belongs to the owner's Drive. A shared editor saves a copy to their own
        # Drive and must not replace the owner's link.
        is_owner = a.role == "owner"
        result = await google_drive.save(token, meta, data, meta.get("drive_file_id") if is_owner else None)
        linked_id = result.get("id")
        if not isinstance(linked_id, str) or not google_drive.FILE_ID.fullmatch(linked_id):
            raise HTTPException(502, "Google 드라이브 파일 정보가 올바르지 않습니다")
        if is_owner and linked_id != meta.get("drive_file_id"):
            write_meta(a.ws, meta, drive_file_id=linked_id)
        link = result.get("webViewLink")
        return {"drive_file_id": linked_id,
                "webViewLink": link if isinstance(link, str) else f"https://drive.google.com/open?id={linked_id}"}


@conversion_router.post("/api/files/{fid}/convert")
async def convert(body: Convert, a: Access = Depends(owner)):
    """다른 형식의 사본을 작업 공간에 만든다."""
    meta = await flush_onlyoffice(a.ws, a.fid)
    to = body.to.lower()
    data = await convert_bytes(a.ws, a.fid, meta, to)
    base = meta["name"].rsplit(".", 1)[0]
    return public(await run_in_threadpool(create_file, a.ws, base, to, data, meta.get("app")))


@conversion_router.post("/api/files/{fid}/export")
async def export(body: Convert, a: Access = Depends(access)):
    """저장하지 않고 바로 내려받기 (편집기의 'PDF로 다운로드'). 보기 권한이면 충분."""
    meta = await flush_onlyoffice(a.ws, a.fid)
    to = body.to.lower()
    data = await convert_bytes(a.ws, a.fid, meta, to)
    name = f"{meta['name'].rsplit('.', 1)[0]}.{to}"
    return Response(data, media_type=google_drive.MIME_TYPES[to] if to in IMAGE | PDF else "application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})
