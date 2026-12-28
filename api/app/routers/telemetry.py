from __future__ import annotations

import json
import re
import time

from app.core import state as runtime
from app.core.config import RUM_BODY_LIMIT, RUM_SEGMENTS, build_sha
from app.core.metrics import FEEDBACK_TOTAL, RUM_DURATION, RUM_RESOURCES, RUM_TRANSFER
from app.core.security import _fails, client_ip, optional_user, too_many
from app.core.state import error_logs, feedback_triage
from app.error_reporting import CLIENT_BATCH, scrub
from app.feedback_images import prepare_feedback_images, read_feedback_request
from app.schemas.telemetry import Feedback, RumPayload
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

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


_feedback_window = -1


def feedback_rate_keys(request, uid):
    global _feedback_window
    now = time.time()
    window = int(now // 600)
    if _feedback_window != window:
        _feedback_window = window
        for key, timestamps in _fails.copy().items():
            if key.startswith("feedback:") and (not timestamps or now - timestamps[-1] >= 600):
                _fails.pop(key, None)
    keys = [f"feedback:ip:{client_ip(request)}"]
    if uid is not None:
        keys.append(f"feedback:user:{uid}")
    if any(too_many(key, limit=5, window=600) for key in keys):
        raise HTTPException(429, "의견을 너무 자주 보냈습니다. 잠시 후 다시 시도해 주세요")
    return keys


@router.post("/api/feedback", status_code=201)
async def submit_feedback(request: Request, user: dict | None = Depends(optional_user)):
    raw, uploads = await read_feedback_request(request)
    try:
        body = Feedback.model_validate_json(raw)
    except ValidationError:
        raise HTTPException(422, "의견 입력 내용을 확인해 주세요") from None
    message = body.message.strip()
    if len(message) < 5:
        raise HTTPException(422, "내용을 5자 이상 입력해 주세요")
    email = (body.email or "").strip() or None
    if email and not re.fullmatch(
        r"[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
        r"@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+",
        email, re.I | re.ASCII,
    ):
        raise HTTPException(422, "이메일 주소를 확인해 주세요")
    if body.errors and not body.session_id:
        raise HTTPException(422, "오류 기록의 세션 ID가 필요합니다")
    uid = user["id"] if user else None
    keys = feedback_rate_keys(request, uid)
    images = []
    if uploads:
        images = await run_in_threadpool(prepare_feedback_images, uploads)
        # 이미지 변환 중에 처리된 제출까지 포함해 저장 직전에 다시 확인한다.
        keys = feedback_rate_keys(request, uid)
    errors = [{"kind": item.kind, "message": scrub(item.message, 500)} for item in body.errors]
    fid = runtime.accounts.add_feedback((
        uid, body.kind, message, email, body.page, body.file_type if body.page == "edit" else None,
        scrub(body.ua, 160) if body.ua else None, body.screen, scrub(body.build, 100) if body.build else None,
        str(body.session_id) if body.session_id else None, json.dumps(errors, ensure_ascii=False),
    ), images)
    now = time.time()
    for key in keys:
        _fails[key].append(now)
    FEEDBACK_TOTAL.labels(body.kind).inc()
    feedback_triage.wake.set()
    return {"id": fid}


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
