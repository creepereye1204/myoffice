from __future__ import annotations

import re
import secrets
import time
from typing import Optional
from urllib.parse import urlsplit

import httpx
from app.core.config import API_INTERNAL_URL, AUTOSAVE_SEC, CONVERT_TARGETS, DS_INTERNAL_URL, DS_PUBLIC_PATH, IMAGE
from app.core.metrics import OO_CONVERT, OO_FORCESAVE
from app.core.security import encode_token, sign
from app.core.storage import content_path, read_meta
from app.domains.files.service import convert_image, doc_type
from fastapi import HTTPException
from starlette.concurrency import run_in_threadpool

# ONLYOFFICE에서 열려 있는 문서 key → 마지막 활동 시각. 주기적으로 forcesave 명령을 보내
# 편집 중에도 저장소에 반영한다 (기본 동작은 모두 닫을 때만 저장).
active_docs: dict[str, float] = {}


async def autosave_loop():
    import asyncio
    while True:
        await asyncio.sleep(AUTOSAVE_SEC)
        now = time.time()
        for key, seen in list(active_docs.items()):
            if now - seen > 6 * 3600:
                active_docs.pop(key, None)
                continue
            body = {"c": "forcesave", "key": key}
            body["token"] = encode_token(dict(body))
            try:
                async with httpx.AsyncClient(timeout=20) as c:
                    res = (await c.post(f"{DS_INTERNAL_URL}command", json=body)).json()
                # 0: 저장 시작, 4: 바뀐 것 없음, 1: 그런 key 없음(세션 종료)
                if res.get("error") == 1:
                    active_docs.pop(key, None)
            except Exception:
                pass


# ---------------------------------------------------------------- ONLYOFFICE
def clean_user(uid: Optional[str], name: Optional[str]) -> tuple[str, str]:
    uid = uid if uid and re.fullmatch(r"[A-Za-z0-9_-]{2,40}", uid) else secrets.token_hex(8)
    name = re.sub(r"[\x00-\x1f<>]", "", (name or "").strip())[:30] or "손님"
    return uid, name


def to_internal(url: str) -> str:
    """ONLYOFFICE가 준 공개 URL(https://<www 도메인>/office/...)을 내부 주소로 바꾼다."""
    parts = urlsplit(url)
    if parts.path.startswith(DS_PUBLIC_PATH):
        rest = parts.path[len(DS_PUBLIC_PATH):] + (f"?{parts.query}" if parts.query else "")
        return DS_INTERNAL_URL + rest
    return url


async def convert_bytes(ws: str, fid: str, meta: dict, to: str) -> bytes:
    if meta["ext"] in IMAGE:
        return await run_in_threadpool(convert_image, content_path(ws, meta), meta["ext"], to)
    if to not in CONVERT_TARGETS[doc_type(meta["ext"])] or to == meta["ext"]:
        raise HTTPException(400, "지원하지 않는 변환")
    return await convert_document(ws, fid, meta, to)


async def convert_document(ws: str, fid: str, meta: dict, to: str, *, thumbnail: dict | None = None) -> bytes:
    req = {
        "async": False,
        "filetype": meta["ext"],
        "outputtype": to,
        "key": f"{fid}_{meta['version']}_{to}_{secrets.token_hex(4)}",
        "title": meta["name"],
        "url": f"{API_INTERNAL_URL}/internal/dl/{ws}/{fid}?sig={sign('oo-dl', ws, fid)}",
    }
    if thumbnail:
        req["thumbnail"] = thumbnail
    req["token"] = encode_token(req)
    with OO_CONVERT.labels("preview" if thumbnail else to).time():
        async with httpx.AsyncClient(timeout=180) as c:
            r = await c.post(f"{DS_INTERNAL_URL}converter", json=req, headers={"Accept": "application/json"})
            res = r.json()
            if res.get("error") or not res.get("endConvert"):
                raise HTTPException(502, f"변환 실패 (code {res.get('error')})")
            f = await c.get(to_internal(res["fileUrl"]))
            if f.status_code != 200:
                f = await c.get(res["fileUrl"])
            f.raise_for_status()
    return f.content


async def forcesave(ws: str, fid: str, wait: float = 8) -> tuple[dict, bool]:
    started = time.perf_counter()
    result = "error"
    try:
        meta, saved = await _forcesave(ws, fid, wait)
        result = "saved" if saved else "unconfirmed"
        return meta, saved
    finally:
        OO_FORCESAVE.labels(result).observe(time.perf_counter() - started)


async def _forcesave(ws: str, fid: str, wait: float = 8) -> tuple[dict, bool]:
    """편집 중인 Office 문서면 강제 저장을 요청하고 파일이 바뀔 때까지 기다린다.
    돌려주는 값: (최신 메타, 저장소가 최신인지). 열려 있지 않거나 바뀐 게 없으면(error 4) 이미 최신."""
    import asyncio
    meta = read_meta(ws, fid)
    key = f"{fid}_{meta['version']}"
    if meta["ext"] in IMAGE or key not in active_docs:
        return meta, True
    def stamp():
        m = read_meta(ws, fid)
        try:
            return m, (m["version"], content_path(ws, m).stat().st_mtime_ns)
        except FileNotFoundError:
            return m, (m["version"], 0)
    _, before = stamp()
    body = {"c": "forcesave", "key": key}
    body["token"] = encode_token(dict(body))
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            res = (await c.post(f"{DS_INTERNAL_URL}command", json=body)).json()
    except Exception:
        return meta, False
    if res.get("error") == 4:
        return meta, True
    if res.get("error") != 0:
        return meta, False
    for _ in range(int(wait / 0.25)):  # 콜백(status 6)으로 파일이 바뀔 때까지
        await asyncio.sleep(0.25)
        m, now = stamp()
        if now != before:
            return m, True
    return read_meta(ws, fid), False


async def flush_onlyoffice(ws: str, fid: str) -> dict:
    """변환·내보내기 전에 편집 중인 내용을 반영 (실패해도 진행)."""
    return (await forcesave(ws, fid))[0]
