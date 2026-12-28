from __future__ import annotations

import shutil
import time
import uuid
from typing import Optional
from urllib.parse import quote

from app.core import config as settings
from app import container as runtime
from app.domains.sharing.access import Access, access, can_edit, owner, share_path
from app.core.config import APP_NEW, DEFAULT_NAMES, HWP, IMAGE, MAX_FOLDERS, PDF
from app.core.security import check_sig, sign
from app.domains.auth.dependencies import workspace
from app.container import rooms
from app.core.storage import (
    clean_name,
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
    validate_folders,
    workspace_files,
    write_folders,
    write_meta,
    ws_usage,
)
from app.domains.drive import service as google_drive
from app.domains.files.schemas import Convert, FileFolder, FolderPatch, NewFile, NewFolder, Placement, Rename
from app.domains.files.service import check_file_size, new_document, upload_extension
from app.domains.office.service import convert_bytes, flush_onlyoffice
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


placement_router = APIRouter()


@placement_router.patch("/api/files/{fid}/folder")
def move_file(body: FileFolder, a: Access = Depends(owner)):
    with lock_folders(a.ws):
        if body.folder is not None:
            require_folder(read_folders(a.ws), body.folder)
        meta = read_meta(a.ws, a.fid)
        if meta.get("folder") != body.folder:
            write_meta(a.ws, meta, placement={"folder": body.folder, "pos": None})
        return file_placement(read_meta(a.ws, a.fid))


@placement_router.patch("/api/files/{fid}/position")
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


conversion_router = APIRouter()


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


workspaces_router = APIRouter()


@workspaces_router.get("/api/workspaces/me")
def ws_info(ws: str = Depends(workspace)):
    used, count = ws_usage(ws)
    return {"used": used, "quota": settings.MAX_WS_BYTES, "files": count, "maxFiles": settings.MAX_FILES,
            "maxFileSize": settings.MAX_FILE_BYTES}


folders_router = APIRouter()


@folders_router.get("/api/folders")
def list_folders(ws: str = Depends(workspace)):
    return read_folders(ws)


@folders_router.post("/api/folders")
def new_folder(body: NewFolder, ws: str = Depends(workspace)):
    with lock_folders(ws):
        folders = read_folders(ws)
        if len(folders) >= MAX_FOLDERS:
            raise HTTPException(413, "폴더는 200개까지 만들 수 있습니다")
        folder = {"id": uuid.uuid4().hex, "name": body.name.strip(),
                  "parent": body.parent, "created": int(time.time())}
        folders.append(folder)
        validate_folders(folders)
        write_folders(ws, folders)
        return folder


@folders_router.patch("/api/folders/{fid}")
def update_folder(fid: str, body: FolderPatch, ws: str = Depends(workspace)):
    with lock_folders(ws):
        folders = read_folders(ws)
        folder = require_folder(folders, fid)
        if "name" in body.model_fields_set:
            folder["name"] = (body.name or "").strip()
        if "parent" in body.model_fields_set and folder["parent"] != body.parent:
            folder["parent"] = body.parent
            folder.pop("pos", None)
        validate_folders(folders)
        write_folders(ws, folders)
        return folder


@folders_router.patch("/api/folders/{fid}/position")
def position_folder(fid: str, body: Placement, ws: str = Depends(workspace)):
    with lock_folders(ws):
        folders = read_folders(ws)
        folder = require_folder(folders, fid)
        folder["pos"] = body.model_dump()
        write_folders(ws, folders)
        return folder


@folders_router.delete("/api/folders/{fid}")
def delete_folder(fid: str, move_to_parent: bool = False, ws: str = Depends(workspace)):
    with lock_folders(ws):
        folders = read_folders(ws)
        folder = require_folder(folders, fid)
        children = [f for f in folders if f["parent"] == fid]
        contents = [f for f in workspace_files(ws) if f["folder"] == fid]
        if (children or contents) and not move_to_parent:
            raise HTTPException(409, "폴더가 비어 있지 않습니다")
        folders.remove(folder)
        for child in children:
            child["parent"] = folder["parent"]
            child.pop("pos", None)
        validate_folders(folders)
        for file in contents:
            write_meta(ws, file, placement={"folder": folder["parent"], "pos": None})
        write_folders(ws, folders)
        return {"ok": True}
