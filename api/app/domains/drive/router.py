from __future__ import annotations

import fcntl

from app.core import config as settings
from app.domains.sharing.access import Access, access, can_edit
from app.domains.auth.dependencies import workspace
from app.core.storage import (
    clean_name,
    content_path,
    create_file,
    file_dir,
    public,
    read_meta,
    write_meta,
)
from app.domains.drive import service as google_drive
from app.domains.files.service import upload_extension
from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from .schemas import DriveImport, DriveToken

import_router = APIRouter()
save_router = APIRouter()


@import_router.post("/api/files/drive/import")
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


@save_router.post("/api/files/{fid}/drive/save")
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
