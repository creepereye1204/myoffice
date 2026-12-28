from __future__ import annotations

import time
import uuid

from app.core.config import MAX_FOLDERS
from app.core.security import workspace
from app.core.storage import lock_folders, read_folders, require_folder, validate_folders, workspace_files, write_folders, write_meta
from app.schemas.files import FolderPatch, NewFolder, Placement
from fastapi import APIRouter, Depends, HTTPException

router = APIRouter()


@router.get("/api/folders")
def list_folders(ws: str = Depends(workspace)):
    return read_folders(ws)


@router.post("/api/folders")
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


@router.patch("/api/folders/{fid}")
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


@router.patch("/api/folders/{fid}/position")
def position_folder(fid: str, body: Placement, ws: str = Depends(workspace)):
    with lock_folders(ws):
        folders = read_folders(ws)
        folder = require_folder(folders, fid)
        folder["pos"] = body.model_dump()
        write_folders(ws, folders)
        return folder


@router.delete("/api/folders/{fid}")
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
