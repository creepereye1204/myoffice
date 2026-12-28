from __future__ import annotations

import io
from pathlib import Path

from app.core.config import ALLOWED, APP_NEW, HANCOM_NATIVE, IMAGE_FORMATS, IMAGE_TARGETS, NEW_TYPES, TEMPLATE_DIR
from app.core.file_types import (
    check_file_size as check_file_size,
    doc_type as doc_type,
    validate_image as validate_image,
    validate_svg as validate_svg,
)
from fastapi import HTTPException
from PIL import Image


def upload_extension(name: str) -> str:
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext in HANCOM_NATIVE:
        raise HTTPException(400, f"한셀/한쇼 고유 형식(.{ext})은 열 수 없습니다. 한셀·한쇼에서 xlsx/pptx로 저장한 뒤 올려 주세요")
    if ext not in ALLOWED:
        raise HTTPException(400, f"지원하지 않는 형식입니다: .{ext}")
    return ext


def convert_image(path: Path, ext: str, to: str) -> bytes:
    if ext not in IMAGE_FORMATS or to not in IMAGE_TARGETS or IMAGE_FORMATS[ext] == IMAGE_FORMATS[to]:
        raise HTTPException(400, "지원하지 않는 이미지 변환")
    buf = io.BytesIO()
    with Image.open(path, formats=[IMAGE_FORMATS[ext]]) as image:
        rgba = image.convert("RGBA")
        if to == "jpg":
            with Image.new("RGB", rgba.size, "white") as background:
                background.paste(rgba, mask=rgba.getchannel("A"))
                background.save(buf, format="JPEG", quality=92)
        else:
            rgba.save(buf, format=IMAGE_FORMATS[to])
    data = buf.getvalue()
    check_file_size(len(data))
    return data


def new_document(kind: str) -> tuple[str, bytes]:
    if kind == "image":
        buf = io.BytesIO()
        with Image.new("RGB", (1280, 720), "white") as image:
            image.save(buf, format="PNG")
        return "png", buf.getvalue()
    ext = APP_NEW.get(kind, kind)
    if ext not in NEW_TYPES:
        raise HTTPException(400, "지원하지 않는 형식")
    data = (TEMPLATE_DIR / f"blank.{ext}").read_bytes()
    return ext, data
