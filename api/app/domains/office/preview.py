from __future__ import annotations

import asyncio
import logging
import secrets
from io import BytesIO

from app.core.config import ALLOWED, IMAGE
from app.core.storage import content_listeners, file_dir, read_meta, write_meta
from app.domains.office.service import convert_document
from fastapi import HTTPException
from fastapi.responses import Response
from PIL import Image

logger = logging.getLogger(__name__)
SUPPORTED = ALLOWED - IMAGE


def _save(ws: str, meta: dict, png: bytes):
    tmp = file_dir(ws, meta["id"]) / f"preview.{secrets.token_hex(8)}.tmp"
    try:
        with Image.open(BytesIO(png), formats=["PNG"]) as image:
            image.thumbnail((1240, image.height), Image.Resampling.LANCZOS)
            image.info.clear()
            image.save(tmp, format="WEBP", quality=80)
            info = {"version": meta["version"], "w": image.width, "h": image.height}
        write_meta(ws, meta, preview=(tmp, info))
    finally:
        tmp.unlink(missing_ok=True)


def _ready(ws: str, meta: dict) -> bool:
    return (meta.get("preview", {}).get("version") == meta["version"]
            and (file_dir(ws, meta["id"]) / "preview.webp").is_file())


async def _generate(ws: str, fid: str):
    meta = read_meta(ws, fid)
    if meta["ext"] not in SUPPORTED or _ready(ws, meta):
        return
    png = await convert_document(ws, fid, meta, "png", thumbnail={
        "aspect": 1, "first": True, "width": 1240, "height": 1754,
    })
    await asyncio.to_thread(_save, ws, meta, png)


class PreviewWorker:
    def __init__(self):
        self.pending: dict[tuple[str, str], float] = {}
        self.active = None
        self.wake = asyncio.Event()

    def schedule(self, ws: str, fid: str, *, backfill=False):
        key = (ws, fid)
        now = asyncio.get_running_loop().time()
        if backfill:
            # 지금 문서를 여는 사람이 있으면 저장 대기열보다 먼저 만든다.
            if key == self.active:
                return
            # 저장 예약 시각은 과거일 수 있으니 확실히 앞서도록 아주 이른 시각을 준다.
            self.pending[key] = min(self.pending.get(key, now), now - 1_000_000)
        else:
            self.pending[key] = now + 3  # 연속 저장은 마지막 저장 3초 뒤 한 번만 만든다
        self.wake.set()

    async def run(self):
        loop = asyncio.get_running_loop()

        def stored(ws, fid):
            # 동기 라우터의 스레드에서도 저장 알림이 들어온다.
            loop.call_soon_threadsafe(self.schedule, ws, fid)

        content_listeners.append(stored)
        try:
            while True:
                self.wake.clear()
                if not self.pending:
                    await self.wake.wait()
                    continue
                key = min(self.pending, key=self.pending.get)
                delay = self.pending[key] - loop.time()
                if delay > 0:
                    try:
                        await asyncio.wait_for(self.wake.wait(), delay)
                    except asyncio.TimeoutError:
                        pass
                    continue
                del self.pending[key]
                self.active = key
                started = loop.time()
                try:
                    await _generate(*key)
                    logger.info("첫 페이지 생성 %s %.1fs 남은 작업 %d", key[1], loop.time() - started, len(self.pending))
                except FileNotFoundError:
                    pass  # 대기 중 삭제된 파일
                except HTTPException as exc:
                    if exc.status_code != 404:  # 대기 중 삭제된 파일
                        logger.warning("첫 페이지 변환 실패 (%s)", exc.status_code)
                except Exception as exc:
                    logger.info("첫 페이지 생성 실패 (%s)", type(exc).__name__)
                finally:
                    self.active = None
        finally:
            content_listeners.remove(stored)
            self.pending.clear()
            self.wake = asyncio.Event()


worker = PreviewWorker()


def preview_response(ws: str, fid: str):
    meta = read_meta(ws, fid)
    if meta["ext"] in SUPPORTED:
        if _ready(ws, meta):
            try:
                data = (file_dir(ws, fid) / "preview.webp").read_bytes()
                return Response(data, media_type="image/webp", headers={
                    "Cache-Control": "private, no-cache", "ETag": f'"{meta["version"]}"',
                })
            except FileNotFoundError:
                pass
        worker.schedule(ws, fid, backfill=True)
    raise HTTPException(404, "첫 페이지 미리보기가 없습니다")
