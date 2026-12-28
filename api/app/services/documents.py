from __future__ import annotations

import io
import re
import warnings
from pathlib import Path
from xml.etree import ElementTree

from app.core import config as settings
from app.core.config import (
    ALLOWED,
    APP_NEW,
    CELL,
    HANCOM_NATIVE,
    IMAGE,
    IMAGE_FORMATS,
    IMAGE_TARGETS,
    MAX_GIF_FRAMES,
    NEW_TYPES,
    PDF,
    SLIDE,
    TEMPLATE_DIR,
    WORD,
)
from fastapi import HTTPException
from PIL import Image, ImageSequence


# ---------------------------------------------------------------- helpers
def doc_type(ext: str) -> str:
    if ext in WORD:
        return "word"
    if ext in CELL:
        return "cell"
    if ext in SLIDE:
        return "slide"
    if ext in PDF:
        return "pdf"
    if ext in IMAGE:
        return "image"
    return "hwp"


def check_file_size(size: int) -> None:
    if size > settings.MAX_FILE_BYTES:
        raise HTTPException(413, f"파일이 너무 큽니다 (최대 {settings.MAX_FILE_BYTES // 1048576}MB)")


def validate_svg(data: bytes) -> None:
    """SVG 는 루트가 <svg> 인 XML 이어야 한다. DTD·엔티티(XXE, 엔티티 폭탄)는 받지 않는다."""
    bad = HTTPException(400, "SVG 데이터가 올바르지 않습니다")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise bad from None
    if not text.strip() or re.search(r"<!(DOCTYPE|ENTITY)", text, re.I):
        raise bad
    try:
        root = ElementTree.fromstring(text)
    except ElementTree.ParseError:
        raise bad from None
    if root.tag.rsplit("}", 1)[-1] != "svg":
        raise bad


def validate_image(ext: str, data: bytes) -> None:
    check_file_size(len(data))
    if ext == "svg":
        validate_svg(data)
        return
    if ext == "psd":
        if data[:6] not in (b"8BPS\x00\x01", b"8BPS\x00\x02"):
            raise HTTPException(400, "PSD 파일 헤더가 올바르지 않습니다")
        return
    fmt = IMAGE_FORMATS[ext]
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=[fmt]) as image:
                image.verify()
            with Image.open(io.BytesIO(data), formats=[fmt]) as image:
                if fmt == "GIF":
                    # 프레임 수가 지나치게 많은 GIF 는 디코딩 비용이 커서 받지 않는다.
                    if getattr(image, "n_frames", 1) > MAX_GIF_FRAMES:
                        raise ValueError("too many frames")
                    for frame in ImageSequence.Iterator(image):
                        frame.load()
                else:
                    image.load()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(400, "이미지 데이터가 손상되었거나 파일 확장자와 일치하지 않습니다") from None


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
