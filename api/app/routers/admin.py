from __future__ import annotations

import json
import re
import shutil
from typing import Literal

from app.admin_dashboard import AdminDashboard
from app.core import config as settings
from app.core import state as runtime
from app.core.access import share_path
from app.core.config import ALLOWED, APP_EXT, APP_VERSION, DS_INTERNAL_URL, USERNAME_RE
from app.core.security import admin_user
from app.core.state import feedback_triage, fix_pipeline, rooms
from app.core.storage import ws_dir, ws_usage
from app.feedback_triage import Verdict
from app.fix_pipeline import FixState
from app.schemas.admin import AdminCreate, AdminUserPatch, Settings
from app.schemas.auth import me_out
from app.schemas.telemetry import FeedbackKind, FeedbackPatch, FeedbackStatus
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

feedback_router = APIRouter()


@feedback_router.get("/api/admin/feedback")
def admin_feedback(status: FeedbackStatus | None = None, kind: FeedbackKind | None = None,
                   ai_verdict: Verdict | None = None, fix_state: FixState | None = None,
                   limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0, le=2**63 - 1),
                   _: dict = Depends(admin_user)):
    return fix_pipeline.feedback_list(status, kind, limit, offset, ai_verdict=ai_verdict, fix_state=fix_state)


@feedback_router.get("/api/admin/feedback/{fid}")
def admin_feedback_detail(fid: int, _: dict = Depends(admin_user)):
    if 0 < fid < 2**63:
        items = runtime.accounts.list_feedback(None, None, 1, 0, fid=fid)["items"]
        if items:
            return fix_pipeline.add_summaries({"items": items})["items"][0]
    raise HTTPException(404, "의견을 찾을 수 없습니다")


@feedback_router.post("/api/admin/feedback/{fid}/triage", status_code=202)
async def admin_triage_feedback(fid: int, _: dict = Depends(admin_user)):
    if not 0 < fid < 2**63 or not runtime.accounts.requeue_feedback_triage(fid):
        raise HTTPException(404, "의견을 찾을 수 없습니다")
    feedback_triage.wake.set()
    return Response(status_code=202)


@feedback_router.get("/api/admin/feedback/{fid}/images/{n}")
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


@feedback_router.patch("/api/admin/feedback/{fid}", status_code=204)
def admin_patch_feedback(fid: int, body: FeedbackPatch, _: dict = Depends(admin_user)):
    if not 0 < fid < 2**63 or not runtime.accounts.update_feedback(fid, body.status):
        raise HTTPException(404, "의견을 찾을 수 없습니다")
    return Response(status_code=204)


router = APIRouter()


# ---------------------------------------------------------------- 관리자
dashboard = AdminDashboard(runtime.accounts, settings.DATA_DIR, APP_EXT, ALLOWED, DS_INTERNAL_URL,
                           APP_VERSION)


@router.get("/api/admin/overview")
async def admin_overview(_: dict = Depends(admin_user)):
    # 실시간 방은 WebSocket과 같은 이벤트 루프에서 집계한다.
    live = rooms.active_counts()
    return await run_in_threadpool(dashboard.overview, live)


@router.get("/api/admin/documents")
def admin_documents(_: dict = Depends(admin_user)):
    documents, _ = dashboard.document_data()
    return documents


@router.get("/api/admin/errors")
def admin_errors(days: Literal["1", "7", "30"] = "7", tests: Literal["0", "1"] = "0",
                 _: dict = Depends(admin_user)):
    return dashboard.errors(int(days), tests == "1")


@router.get("/api/admin/status")
def admin_status(_: dict = Depends(admin_user)):
    return dashboard.status()


@router.get("/api/admin/users")
def admin_users(_: dict = Depends(admin_user)):
    out = []
    for u in runtime.accounts.users():
        used, count = ws_usage(u["ws"])
        out.append({**me_out(u), "disabled": bool(u["disabled"]), "created": u["created"],
                    "lastLogin": u["last_login"], "used": used, "files": count,
                    "google": u["google_sub"] is not None})
    return {"users": out, **admin_settings_values()}


@router.post("/api/admin/users")
def admin_create_user(body: AdminCreate, _: dict = Depends(admin_user)):
    username = body.username.strip().lower()
    if not USERNAME_RE.match(username):
        raise HTTPException(400, "아이디는 영문 소문자·숫자·밑줄 3~20자입니다")
    if len(body.password) < 8:
        raise HTTPException(400, "비밀번호는 8자 이상이어야 합니다")
    name = re.sub(r"[\x00-\x1f<>]", "", body.name.strip())[:30] or username
    if runtime.accounts.by_username(username):
        raise HTTPException(409, "이미 있는 아이디입니다")
    u = runtime.accounts.create_user(username, body.password, name, is_admin=body.isAdmin)
    ws_dir(u["ws"]).mkdir(parents=True, exist_ok=True)
    return me_out(u)


@router.patch("/api/admin/users/{uid}")
def admin_patch_user(uid: int, body: AdminUserPatch, me_: dict = Depends(admin_user)):
    u = runtime.accounts.user(uid)
    if not u:
        raise HTTPException(404, "없는 사용자")
    if uid == me_["id"] and (body.disabled or body.isAdmin is False):
        raise HTTPException(400, "자기 자신은 중지하거나 관리자 권한을 뺄 수 없습니다")
    if body.password is not None:
        if u["google_sub"] is not None:
            raise HTTPException(400, "Google 계정에는 비밀번호를 설정할 수 없습니다")
        if len(body.password) < 8:
            raise HTTPException(400, "비밀번호는 8자 이상")
        runtime.accounts.set_password(uid, body.password)
    fields = {}
    if body.disabled is not None:
        fields["disabled"] = int(body.disabled)
    if body.isAdmin is not None:
        fields["is_admin"] = int(body.isAdmin)
    runtime.accounts.update_user(uid, **fields)
    return {"ok": True}


@router.delete("/api/admin/users/{uid}")
def admin_delete_user(uid: int, me_: dict = Depends(admin_user)):
    u = runtime.accounts.user(uid)
    if not u:
        raise HTTPException(404, "없는 사용자")
    if uid == me_["id"]:
        raise HTTPException(400, "자기 자신은 삭제할 수 없습니다")
    for m in ws_dir(u["ws"]).glob("*/meta.json"):
        try:
            sh = json.loads(m.read_text()).get("share")
            if sh:
                share_path(sh["token"]).unlink(missing_ok=True)
        except Exception:
            pass
    runtime.accounts.revoke_owner(u["ws"])
    runtime.accounts.delete_user(uid)
    shutil.rmtree(ws_dir(u["ws"]), ignore_errors=True)
    return {"ok": True}


def admin_settings_values():
    return {"signup": runtime.accounts.setting("signup", "open") == "open",
            "auto_error_fix": runtime.accounts.setting("auto_error_fix", "on") == "on"}


@router.put("/api/admin/settings")
def admin_settings(body: Settings, _: dict = Depends(admin_user)):
    with fix_pipeline.transaction():
        if body.signup is not None:
            runtime.accounts.set_setting("signup", "open" if body.signup else "closed")
        if body.auto_error_fix is not None:
            runtime.accounts.set_setting("auto_error_fix", "on" if body.auto_error_fix else "off")
        return admin_settings_values()
