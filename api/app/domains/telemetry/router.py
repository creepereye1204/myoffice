from __future__ import annotations

import time

from app.core.config import RUM_BODY_LIMIT, RUM_SEGMENTS, build_sha
from app.core.metrics import RUM_DURATION, RUM_RESOURCES, RUM_TRANSFER
from app.core.security import _fails, client_ip, too_many
from app.domains.auth.dependencies import optional_user
from app.container import error_logs
from app.domains.telemetry.schemas import RumPayload
from app.domains.telemetry.service import CLIENT_BATCH
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pydantic import ValidationError

health_router = APIRouter()


# ---------------------------------------------------------------- public API
@health_router.get("/api/health")
def health():
    return {"ok": True, "build": build_sha()}


router = APIRouter()


_rum_minute = -1
_rum_requests: dict[str, int] = {}


@router.post("/api/rum", status_code=204)
async def collect_rum(request: Request):
    global _rum_minute
    minute = int(time.monotonic() // 60)
    if minute != _rum_minute:
        _rum_requests.clear()
        _rum_minute = minute
    ip = client_ip(request)
    count = _rum_requests.get(ip, 0)
    if count >= 30 or (ip not in _rum_requests and len(_rum_requests) >= 10000):
        raise HTTPException(429, "too many samples")
    _rum_requests[ip] = count + 1

    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type not in {"text/plain", "application/json"}:
        raise HTTPException(415, "unsupported media type")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > RUM_BODY_LIMIT:
            raise HTTPException(413, "payload too large")
        body.extend(chunk)
    try:
        payload = RumPayload.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, "invalid samples") from None

    if (payload.fileType is not None and payload.page != "edit"
            or sum(group.count for group in payload.groups.values()) > 200):
        raise HTTPException(422, "invalid samples")
    for group in payload.groups.values():
        sums = tuple(sum(value or 0 for value in column) for column in zip(*(row[:8] for row in group.samples)))
        if group.count != len(group.samples) or group.sums != sums:
            raise HTTPException(422, "invalid group totals")

    for kind, group in payload.groups.items():
        for sample in group.samples:
            for segment, ms in zip(RUM_SEGMENTS, sample[:6]):
                if ms is not None:
                    RUM_DURATION.labels(kind, segment, payload.page).observe(min(120000, max(0, ms)) / 1000)
            transfer, encoded = (min(500000000, max(0, value)) for value in sample[6:8])
            RUM_TRANSFER.labels(kind, payload.page).observe(transfer)
            cached = transfer == 0 and encoded > 0
            RUM_RESOURCES.labels(kind, "true" if cached else "false", payload.page).inc()
    return Response(status_code=204)


errors_router = APIRouter()


_client_error_window = -1


@errors_router.post("/api/client-errors", status_code=204)
async def collect_client_errors(request: Request):
    global _client_error_window
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type not in {"text/plain", "application/json"}:
        raise HTTPException(415, "unsupported media type")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 64 * 1024:
            raise HTTPException(413, "payload too large")
        body.extend(chunk)
    try:
        items = CLIENT_BATCH.validate_json(body)
    except ValidationError:
        raise HTTPException(422, "invalid error records") from None

    # 만료된 IP 항목을 주기적으로 제거하고 한 배치의 레코드 수로 제한한다.
    now = time.time()
    window = int(now // 600)
    if _client_error_window != window:
        _client_error_window = window
        for key, timestamps in _fails.copy().items():
            if key.startswith("client-errors:") and (not timestamps or now - timestamps[-1] >= 600):
                _fails.pop(key, None)
    key = f"client-errors:{client_ip(request)}"
    if too_many(key, limit=61 - len(items)):
        raise HTTPException(429, "too many error records")
    _fails[key].extend([now] * len(items))
    user = optional_user(request, request.headers.get("authorization"))
    error_logs.client(items, user["id"] if user else None)
    return Response(status_code=204)
