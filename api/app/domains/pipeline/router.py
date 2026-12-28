import hmac
import os
import time

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from starlette.concurrency import run_in_threadpool

from .schemas import FixRequest, JobId, RunnerUpdate
from .service import ACTIVE, FixPipeline


def runner_auth(authorization: str = Header(default="")):
    token = os.getenv("PIPELINE_TOKEN", "")
    if not token:
        raise HTTPException(503, "수정 러너 토큰이 설정되지 않았습니다")
    scheme, _, supplied = authorization.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(supplied.encode(), token.encode()):
        raise HTTPException(401, "수정 러너 인증에 실패했습니다", headers={"WWW-Authenticate": "Bearer"})


def routes(pipeline: FixPipeline, admin_user, wake_triage=None):
    router = APIRouter()
    internal = APIRouter(prefix="/internal/pipeline", dependencies=[Depends(runner_auth)])

    @router.post("/api/admin/feedback/{fid}/fix", status_code=202)
    def create(fid: JobId, body: FixRequest, user: dict = Depends(admin_user)):
        return pipeline.enqueue(fid, body, user["id"])

    @router.get("/api/admin/fix-jobs")
    def list_jobs(feedback_id: int | None = Query(None, gt=0, lt=2**63),
                  include_all: bool = False, _=Depends(admin_user)):
        return pipeline.list_jobs(feedback_id, include_all)

    @router.delete("/api/admin/fix-jobs/{jid}", status_code=204)
    def delete_job(jid: JobId, _=Depends(admin_user)):
        pipeline.delete_job(jid)
        return Response(status_code=204)

    @router.delete("/api/admin/feedback/{fid}", status_code=204)
    def delete_feedback(fid: int, _=Depends(admin_user)):
        pipeline.delete_feedback(fid)
        return Response(status_code=204)

    @router.post("/api/admin/fix-jobs/{jid}/deploy")
    def approve(jid: JobId, user: dict = Depends(admin_user)):
        with pipeline.transaction():
            return pipeline.transition(pipeline.job(jid), "deploy_approved",
                                   approved_by=user["id"], approved_at=int(time.time()))

    @router.post("/api/admin/fix-jobs/{jid}/reject")
    def reject(jid: JobId, _=Depends(admin_user)):
        with pipeline.transaction():
            job = pipeline.job(jid)
            if job["pr_number"] and pipeline.accounts._one(
                f"SELECT 1 FROM fix_jobs WHERE retry_of=? AND pr_number=? AND status IN ({ACTIVE})",
                (jid, job["pr_number"]),
            ):
                raise HTTPException(409, "같은 PR의 자동 재시도가 진행 중입니다")
            return pipeline.transition(job, "rejected")

    @internal.post("/claim")
    def claim():
        return pipeline.claim()

    @internal.post("/reap")
    def reap():
        return pipeline.reap()

    @internal.post("/jobs/{jid}")
    def update(jid: JobId, body: RunnerUpdate):
        return pipeline.runner_update(jid, body)

    @internal.post("/jobs/{jid}/retry")
    def retry(jid: JobId, body: RunnerUpdate):
        if body.status != "failed":
            raise HTTPException(422, "실패한 작업만 자동 재시도할 수 있습니다")
        return pipeline.runner_update(jid, body, retry=True)

    @internal.get("/error-candidates")
    async def detect_errors():
        created = await run_in_threadpool(pipeline.detect_errors)
        if created and wake_triage:
            wake_triage()
        return created

    @internal.post("/recover")
    def recover(startup: bool = False):
        return pipeline.recover(startup)

    router.include_router(internal)
    return router
