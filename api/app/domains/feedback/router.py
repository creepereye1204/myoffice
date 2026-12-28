from __future__ import annotations

import json
import time

from app import container as runtime
from app.core.metrics import FEEDBACK_TOTAL
from app.core.security import _fails, client_ip, too_many
from app.domains.auth.dependencies import admin_user, optional_user
from app.container import feedback_triage, fix_pipeline
from app.domains.feedback.images import prepare_feedback_images, read_feedback_request
from app.domains.feedback.schemas import FeedbackKind, FeedbackPatch, FeedbackStatus
from app.domains.feedback.triage import Verdict
from app.domains.pipeline.service import FixState
from app.domains.telemetry.service import scrub
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from .service import validate_feedback

router = APIRouter()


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
    body, message, email = validate_feedback(raw)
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


@router.get("/api/admin/feedback")
def admin_feedback(status: FeedbackStatus | None = None, kind: FeedbackKind | None = None,
                   ai_verdict: Verdict | None = None, fix_state: FixState | None = None,
                   limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0, le=2**63 - 1),
                   _: dict = Depends(admin_user)):
    return fix_pipeline.feedback_list(status, kind, limit, offset, ai_verdict=ai_verdict, fix_state=fix_state)


@router.get("/api/admin/feedback/{fid}")
def admin_feedback_detail(fid: int, _: dict = Depends(admin_user)):
    if 0 < fid < 2**63:
        items = runtime.accounts.list_feedback(None, None, 1, 0, fid=fid)["items"]
        if items:
            return fix_pipeline.add_summaries({"items": items})["items"][0]
    raise HTTPException(404, "의견을 찾을 수 없습니다")


@router.post("/api/admin/feedback/{fid}/triage", status_code=202)
async def admin_triage_feedback(fid: int, _: dict = Depends(admin_user)):
    if not 0 < fid < 2**63 or not runtime.accounts.requeue_feedback_triage(fid):
        raise HTTPException(404, "의견을 찾을 수 없습니다")
    feedback_triage.wake.set()
    return Response(status_code=202)


@router.get("/api/admin/feedback/{fid}/images/{n}")
def admin_feedback_image(fid: int, n: int, _: dict = Depends(admin_user)):
    image = runtime.accounts.get_feedback_image(fid, n) if 0 < fid < 2**63 and 1 <= n <= 3 else None
    if image is None:
        raise HTTPException(404, "첨부 이미지를 찾을 수 없습니다")
    data, mime, ext = image
    return Response(data, media_type=mime, headers={
        "Content-Disposition": f'inline; filename="image-{n}.{ext}"',
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
        "Cache-Control": "no-store",
    })


@router.patch("/api/admin/feedback/{fid}", status_code=204)
def admin_patch_feedback(fid: int, body: FeedbackPatch, _: dict = Depends(admin_user)):
    if not 0 < fid < 2**63 or not runtime.accounts.update_feedback(fid, body.status):
        raise HTTPException(404, "의견을 찾을 수 없습니다")
    return Response(status_code=204)
