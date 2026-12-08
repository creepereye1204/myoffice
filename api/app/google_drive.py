"""Google Drive requests using a browser-supplied, short-lived token."""
import json
import re
import secrets

import httpx
from fastapi import HTTPException

FILES = "/drive/v3/files"
UPLOADS = "/upload" + FILES
FILE_ID = re.compile(r"[A-Za-z0-9_-]{1,256}")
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
NATIVE_EXPORTS = {
    "application/vnd.google-apps.document": "docx",
    "application/vnd.google-apps.spreadsheet": "xlsx",
    "application/vnd.google-apps.presentation": "pptx",
}


def check_size(size: int, limit: int) -> None:
    if size > limit:
        raise HTTPException(413, f"파일이 너무 큽니다 (최대 {limit // 1048576}MB)")


async def request(method: str, path: str, token: str, *, limit: int = 64 * 1024,
                  content_type: str | None = None, **kwargs) -> httpx.Response:
    headers = {"Authorization": f"Bearer {token}"}
    if content_type:
        headers["Content-Type"] = content_type
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30, connect=10), trust_env=False) as client:
            async with client.stream(method, "https://www.googleapis.com" + path, headers=headers, **kwargs) as response:
                data = bytearray()
                if response.is_success:
                    async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                        check_size(len(data) + len(chunk), limit)
                        data.extend(chunk)
                return httpx.Response(response.status_code, content=bytes(data))
    except httpx.HTTPError:
        raise HTTPException(502, "Google 드라이브에 연결할 수 없습니다") from None


def check_response(response: httpx.Response) -> None:
    if response.is_success:
        return
    if response.status_code in (401, 403, 404):
        raise HTTPException(403, "Google 드라이브 파일에 접근할 권한이 없습니다")
    if response.status_code == 400:
        raise HTTPException(400, "Google 드라이브에서 요청을 처리할 수 없습니다")
    raise HTTPException(502, "Google 드라이브에서 응답을 받을 수 없습니다")


def response_json(response: httpx.Response) -> dict:
    check_response(response)
    try:
        result = response.json()
    except ValueError:
        result = None
    if not isinstance(result, dict):
        raise HTTPException(502, "Google 드라이브 응답이 올바르지 않습니다")
    return result


async def save(token: str, meta: dict, data: bytes, linked_id: str | None = None) -> dict:
    mime = MIME_TYPES[meta["ext"]]
    params = {"fields": "id,webViewLink", "supportsAllDrives": "true"}
    if linked_id:
        response = await request(
            "PATCH", f"{UPLOADS}/{linked_id}", token,
            params={**params, "uploadType": "media"}, content_type=mime, content=data,
        )
        # 404: the file is gone or this app can no longer see it. Other errors (403 rate limits
        # included) must not silently create a second copy.
        if response.status_code != 404:
            return response_json(response)

    boundary = secrets.token_hex(16)
    metadata = json.dumps({"name": meta["name"], "mimeType": mime}, ensure_ascii=False).encode()
    content = b"".join((
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode(),
        metadata,
        f"\r\n--{boundary}\r\nContent-Type: {mime}\r\n\r\n".encode(),
        data,
        f"\r\n--{boundary}--\r\n".encode(),
    ))
    return response_json(await request(
        "POST", UPLOADS, token, params={**params, "uploadType": "multipart"},
        content_type=f"multipart/related; boundary={boundary}", content=content,
    ))
