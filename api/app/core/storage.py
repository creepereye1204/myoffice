from __future__ import annotations

import fcntl
import json
import logging
import os
import re
import secrets
import shutil
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import quote

from app.core import config as settings
from app.core.config import APP_EXT, HWP, ID_RE, IMAGE, MAX_FOLDER_DEPTH, OO_EDITABLE, PDF
from app.core.file_types import MIME_TYPES, check_file_size, doc_type, validate_image
from app.core.redaction import remember_document
from fastapi import HTTPException
from fastapi.responses import Response


content_listeners: list[Callable[[str, str], None]] = []


def ws_dir(ws: str) -> Path:
    return settings.DATA_DIR / "ws" / ws


def file_dir(ws: str, fid: str) -> Path:
    return ws_dir(ws) / fid


def read_meta(ws: str, fid: str) -> dict:
    if not ID_RE.match(fid):
        raise HTTPException(404, "not found")
    p = file_dir(ws, fid) / "meta.json"
    if not p.exists():
        raise HTTPException(404, "not found")
    meta = json.loads(p.read_text())
    remember_document(meta)
    return meta


def write_meta(ws: str, meta: dict, *, drive_file_id: str | None = None,
               placement: dict | None = None, preview: tuple[Path, dict] | None = None) -> None:
    d = file_dir(ws, meta["id"])
    path = d / "meta.json"
    # Content saves and renames may carry older Drive and placement metadata.
    directory = os.open(d, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        if path.exists():
            current = json.loads(path.read_text())
            if preview is not None:
                # 변환 중 저장된 문서나 다른 메타 변경을 덮어쓰지 않는다.
                if (current["version"] != meta["version"]
                        or current.get("content_id") != meta.get("content_id")):
                    return
                image, info = preview
                image.replace(d / "preview.webp")
                meta = {**current, "preview": info}
            elif placement is not None:
                meta = {**current, **placement}
            elif drive_file_id:
                meta = {**current, "drive_file_id": drive_file_id}
            else:
                for key in ("drive_file_id", "folder", "pos"):
                    if key in current:
                        meta[key] = current[key]
        elif drive_file_id or placement is not None or preview is not None:
            raise HTTPException(404, "파일을 찾을 수 없습니다")
        tmp = d / f"meta.json.{secrets.token_hex(4)}.tmp"
        tmp.write_text(json.dumps(meta, ensure_ascii=False))
        tmp.replace(path)
    finally:
        os.close(directory)


def content_path(ws: str, meta: dict) -> Path:
    return file_dir(ws, meta["id"]) / f"content.{meta['ext']}"


def file_bytes_response(ws: str, meta: dict, filename: Optional[str] = None, headers: Optional[dict] = None):
    """파일을 한 번에 읽어서 보낸다. FileResponse 는 크기를 먼저 재고 나중에 읽어서, 그 사이 저장(파일 교체)이
    끼어들면 'Content-Length 불일치'로 전송이 끊긴다 (변환기 다운로드 실패 code -4 의 원인)."""
    h = dict(headers or {})
    if filename:
        h["Content-Disposition"] = f"attachment; filename*=UTF-8''{quote(filename)}"
    ext = meta["ext"]
    if ext in IMAGE:
        h["X-Content-Type-Options"] = "nosniff"
    if ext == "svg":
        h["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    mime = MIME_TYPES[ext] if ext in IMAGE else "application/octet-stream"
    return Response(content_path(ws, meta).read_bytes(), media_type=mime, headers=h)


def ws_usage(ws: str) -> tuple[int, int]:
    total, count = 0, 0
    d = ws_dir(ws)
    if d.exists():
        for f in d.glob("*/content.*"):
            total += f.stat().st_size
            count += 1
    return total, count


def clean_name(name: str, ext: str) -> str:
    name = re.sub(r"[\\/\x00-\x1f<>:\"|?*]", "_", (name or "").strip())[:120].strip(". ") or "제목 없음"
    if not name.lower().endswith("." + ext):
        name = f"{name}.{ext}"
    return name


def public(meta: dict) -> dict:
    return {
        "id": meta["id"],
        "name": meta["name"],
        "ext": meta["ext"],
        "type": doc_type(meta["ext"]),
        "size": meta["size"],
        "version": meta["version"],
        "created": meta["created"],
        "modified": meta["modified"],
        "editable": meta["ext"] in OO_EDITABLE | HWP | IMAGE,
        "app": meta.get("app") if meta.get("app") in APP_EXT and meta["ext"] in APP_EXT[meta["app"]] else None,
        "shared": bool(meta.get("share")),
    }


def store_bytes(ws: str, meta: dict, data: bytes) -> dict:
    check_file_size(len(data))
    path = content_path(ws, meta)
    old = path.stat().st_size if path.exists() else 0
    used, _ = ws_usage(ws)
    if used - old + len(data) > settings.MAX_WS_BYTES:
        raise HTTPException(413, "작업공간 저장 용량을 초과했습니다")
    tmp = path.with_suffix(f"{path.suffix}.{secrets.token_hex(4)}.tmp")  # 동시에 두 번 저장돼도 서로 안 섞이게
    tmp.write_bytes(data)
    tmp.replace(path)
    # ONLYOFFICE 강제 저장은 세션 버전을 유지하므로 내용 변경을 따로 구분한다.
    meta.pop("preview", None)
    if meta["ext"] not in IMAGE:
        meta["content_id"] = secrets.token_hex(8)
        for listener in content_listeners:
            try:
                listener(ws, meta["id"])
            except Exception:
                logging.getLogger(__name__).exception("파일 저장 알림 실패")
    meta["size"] = len(data)
    meta["modified"] = int(time.time())
    return meta


def create_file(ws: str, name: str, ext: str, data: bytes, app: Optional[str] = None,
                *, drive_file_id: str | None = None) -> dict:
    if ext in IMAGE:
        validate_image(ext, data)
    _, count = ws_usage(ws)
    if count >= settings.MAX_FILES:
        raise HTTPException(413, f"파일 개수 한도({settings.MAX_FILES})를 넘었습니다")
    fid = uuid.uuid4().hex
    file_dir(ws, fid).mkdir(parents=True)
    now = int(time.time())
    meta = {"id": fid, "name": clean_name(name, ext), "ext": ext, "size": 0,
            "version": 1, "created": now, "modified": now}
    if app:
        meta["app"] = app
    if drive_file_id:
        meta["drive_file_id"] = drive_file_id
    try:
        store_bytes(ws, meta, data)
    except HTTPException:
        shutil.rmtree(file_dir(ws, fid), ignore_errors=True)
        raise
    write_meta(ws, meta)
    return meta


def file_placement(meta: dict) -> dict:
    return {**public(meta), "folder": meta.get("folder"), "pos": meta.get("pos")}


@contextmanager
def lock_folders(ws: str):
    directory = ws_dir(ws)
    directory.mkdir(parents=True, exist_ok=True)
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def read_folders(ws: str) -> list[dict]:
    try:
        return json.loads((ws_dir(ws) / "folders.json").read_text())
    except FileNotFoundError:
        return []


def write_folders(ws: str, folders: list[dict]) -> None:
    path = ws_dir(ws) / "folders.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(folders, ensure_ascii=False))
    tmp.replace(path)


def require_folder(folders: list[dict], fid: str) -> dict:
    for folder in folders:
        if folder["id"] == fid:
            return folder
    raise HTTPException(404, "폴더를 찾을 수 없습니다")


def validate_folders(folders: list[dict]) -> None:
    parents = {f["id"]: f["parent"] for f in folders}
    names = set()
    for folder in folders:
        name = folder["name"]
        if not 1 <= len(name) <= 60 or re.search(r"[\\/\x00-\x1f\x7f]", name):
            raise HTTPException(400, "폴더 이름은 1~60자이며 슬래시나 제어 문자를 포함할 수 없습니다")
        key = (folder["parent"], name.casefold())
        if key in names:
            raise HTTPException(409, "같은 이름의 폴더가 이미 있습니다")
        names.add(key)
        seen = set()
        ancestor = folder["id"]
        while ancestor is not None:
            if ancestor in seen:
                raise HTTPException(400, "폴더를 자기 자신이나 하위 폴더로 이동할 수 없습니다")
            if ancestor not in parents:
                raise HTTPException(404, "상위 폴더를 찾을 수 없습니다")
            seen.add(ancestor)
            ancestor = parents[ancestor]
        if len(seen) > MAX_FOLDER_DEPTH:
            raise HTTPException(400, "폴더는 8단계까지 만들 수 있습니다")


def save_binary(ws: str, fid: str, ext: str, data: bytes, base_version: Optional[int]) -> dict:
    if ext in PDF:
        if not data.startswith(b"%PDF-"):
            raise HTTPException(400, "PDF 파일 헤더가 올바르지 않습니다")
        lock_name = ".pdf-save.lock"
    else:
        validate_image(ext, data)
        lock_name = ".image-save.lock"
    with (file_dir(ws, fid) / lock_name).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        meta = read_meta(ws, fid)
        if ext in PDF and base_version is not None and base_version != meta["version"]:
            raise HTTPException(409, "그 사이 다른 사람이 저장했습니다. 최신 내용을 다시 불러오세요")
        store_bytes(ws, meta, data)
        meta["version"] += 1
        write_meta(ws, meta)
    return public(meta)


def workspace_files(ws: str) -> list[dict]:
    out = []
    for m in ws_dir(ws).glob("*/meta.json"):
        try:
            out.append(file_placement(json.loads(m.read_text())))
        except Exception:
            continue
    out.sort(key=lambda x: x["modified"], reverse=True)
    return out
