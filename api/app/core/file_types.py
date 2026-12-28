from __future__ import annotations

import io
import re
import warnings
from xml.etree import ElementTree

from app.core import config as settings
from app.core.config import CELL, IMAGE, IMAGE_FORMATS, MAX_GIF_FRAMES, PDF, SLIDE, WORD
from fastapi import HTTPException
from PIL import Image, ImageSequence

MIME_TYPES = {
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "doc": "application/msword",
    "xls": "application/vnd.ms-excel",
    "ppt": "application/vnd.ms-powerpoint",
    "odt": "application/vnd.oasis.opendocument.text",
    "ods": "application/vnd.oasis.opendocument.spreadsheet",
    "odp": "application/vnd.oasis.opendocument.presentation",
    "rtf": "application/rtf",
    "txt": "text/plain",
    "csv": "text/csv",
    "hwp": "application/x-hwp",
    "hwpx": "application/hwp+zip",
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
    "psd": "image/vnd.adobe.photoshop",
    "bmp": "image/bmp",
    "svg": "image/svg+xml",
}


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
