"""공유 SQLite의 의견 수정 작업과 관리자·호스트 러너 경로."""

import hmac
import os
import time
from contextlib import contextmanager
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .error_reporting import scrub

TRANSITIONS = {
    "queued": {"fixing"},
    "fixing": {"testing", "failed"},
    "testing": {"review", "failed"},
    "review": {"deploy_approved", "rejected"},
    "deploy_approved": {"deploying"},
    "deploying": {"watching", "failed"},
    "watching": {"deployed", "rolled_back", "failed"},
    "failed": {"rejected"},
    "rejected": set(),
    "deployed": set(),
    "rolled_back": set(),
}
ACTIVE = "'queued','fixing','testing','review','deploy_approved','deploying','watching'"
BUSY = "'fixing','testing','deploying','watching'"
JobId = Annotated[int, Path(gt=0, lt=2**63)]
SHA = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{40}$")]
PRUrl = Annotated[str, StringConstraints(pattern=r"^https://github\.com/[\w.-]+/[\w.-]+/pull/[1-9][0-9]*$", max_length=500)]


class FixRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    instruction: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
    force: bool = Field(default=False, strict=True)


class RunnerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["testing", "review", "watching", "deployed", "failed", "rolled_back", "rejected"]
    branch: Annotated[str, StringConstraints(pattern=r"^ai-fix/fb-[0-9]+-job-[0-9]+$")] | None = None
    pr_url: PRUrl | None = None
    pr_number: int | None = Field(default=None, gt=0, lt=2**63)
    tested_sha: SHA | None = None
    test_summary: str | None = Field(default=None, max_length=4000)
    log_tail: str | None = None
    error: str | None = Field(default=None, max_length=4000)
    deployed_sha: SHA | None = None


def runner_auth(authorization: str = Header(default="")):
    token = os.getenv("PIPELINE_TOKEN", "")
    if not token:
        raise HTTPException(503, "수정 러너 토큰이 설정되지 않았습니다")
    scheme, _, supplied = authorization.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(supplied.encode(), token.encode()):
        raise HTTPException(401, "수정 러너 인증에 실패했습니다", headers={"WWW-Authenticate": "Bearer"})


class FixPipeline:
    def __init__(self, accounts):
        self.accounts = accounts
        self.db = accounts.db
        with accounts.mu:
            self.db.executescript(f"""
                CREATE TABLE IF NOT EXISTS fix_jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    feedback_id INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    instruction TEXT NOT NULL,
                    branch TEXT,
                    pr_url TEXT,
                    pr_number INTEGER,
                    tested_sha TEXT,
                    test_summary TEXT,
                    log_tail TEXT,
                    error TEXT,
                    created_by INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    approved_by INTEGER,
                    approved_at INTEGER,
                    deployed_sha TEXT,
                    deployed_at INTEGER,
                    rejected_claimed_at INTEGER,
                    rejected_cleaned_at INTEGER
                );
                CREATE INDEX IF NOT EXISTS fix_jobs_feedback ON fix_jobs(feedback_id, id);
                CREATE UNIQUE INDEX IF NOT EXISTS fix_jobs_one_active
                    ON fix_jobs(feedback_id) WHERE status IN ({ACTIVE});
                CREATE UNIQUE INDEX IF NOT EXISTS fix_jobs_one_running
                    ON fix_jobs((1)) WHERE status IN ({BUSY});
            """)
        # 두 API가 동시에 시작해도 공유 DB에 각 열을 한 번만 추가한다.
        with self.transaction():
            columns = {row["name"] for row in self.accounts._q("PRAGMA table_info(fix_jobs)")}
            if "failed_at_status" not in columns:
                self.db.execute("ALTER TABLE fix_jobs ADD COLUMN failed_at_status TEXT")
            if "stage_started_at" not in columns:
                self.db.execute("ALTER TABLE fix_jobs ADD COLUMN stage_started_at INTEGER")

    @contextmanager
    def transaction(self):
        with self.accounts.mu:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                yield
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise

    def job(self, jid):
        row = self.accounts._one("SELECT * FROM fix_jobs WHERE id=?", (jid,))
        if row is None:
            raise HTTPException(404, "수정 작업을 찾을 수 없습니다")
        return dict(row)

    def list_jobs(self, feedback_id=None, include_all=False):
        where, args = ("WHERE feedback_id=?", (feedback_id,)) if feedback_id is not None else ("", ())
        limit = "" if include_all else "LIMIT 100"
        rows = self.accounts._q(f"SELECT * FROM fix_jobs {where} ORDER BY id DESC {limit}", args)
        return [dict(row) for row in rows]

    def add_summaries(self, result):
        result["active_fix_jobs"] = self.accounts._one(
            f"""SELECT 1 FROM fix_jobs WHERE status IN ({ACTIVE})
                OR (status='rejected' AND rejected_cleaned_at IS NULL) LIMIT 1"""
        ) is not None
        items = result["items"]
        if items:
            placeholders = ",".join("?" for _ in items)
            rows = self.accounts._q(
                f"""SELECT id, feedback_id, status, pr_url, pr_number, tested_sha, approved_at, deployed_sha,
                           test_summary, log_tail, error, created_at, updated_at, failed_at_status, stage_started_at
                    FROM fix_jobs WHERE id IN (
                        SELECT MAX(id) FROM fix_jobs WHERE feedback_id IN ({placeholders})
                        GROUP BY feedback_id
                    )""",
                tuple(item["id"] for item in items),
            )
            latest = {row["feedback_id"]: dict(row) for row in rows}
            for item in items:
                item["fix_job"] = latest.get(item["id"])
        return result

    def has_active(self, fid):
        return self.accounts._one(
            f"SELECT 1 FROM fix_jobs WHERE feedback_id=? AND status IN ({ACTIVE})", (fid,)
        ) is not None

    def delete_job(self, jid):
        with self.transaction():
            job = self.job(jid)
            if job["status"] == "failed" and job["pr_number"] is not None:
                raise HTTPException(409, "먼저 거절해서 PR을 닫으세요")
            # 러너가 PR 을 닫고 브랜치를 정리하기 전에 지우면 정리가 누락된다.
            if job["status"] == "rejected" and not job.get("rejected_cleaned_at"):
                raise HTTPException(409, "거절 정리(PR 닫기)가 끝난 뒤 삭제하세요")
            if job["status"] not in {"deployed", "rejected", "rolled_back", "failed"}:
                raise HTTPException(409, "진행 중인 수정 작업은 삭제할 수 없습니다")
            self.db.execute("DELETE FROM fix_jobs WHERE id=?", (jid,))

    def delete_feedback(self, fid):
        with self.transaction():
            if not 0 < fid < 2**63:
                raise HTTPException(404, "의견을 찾을 수 없습니다")
            if self.has_active(fid):
                raise HTTPException(409, "진행 중인 수정 작업이 있는 의견은 삭제할 수 없습니다")
            if not self.accounts.delete_feedback(fid):
                raise HTTPException(404, "의견을 찾을 수 없습니다")
            self.db.execute("DELETE FROM fix_jobs WHERE feedback_id=?", (fid,))

    def enqueue(self, fid, request, uid):
        with self.transaction():
            feedback = self.accounts._one("SELECT ai_verdict FROM feedback WHERE id=?", (fid,))
            if feedback is None:
                raise HTTPException(404, "의견을 찾을 수 없습니다")
            if self.has_active(fid):
                raise HTTPException(409, "이미 진행 중인 수정 작업이 있습니다")
            if feedback["ai_verdict"] != "appropriate" and not request.force:
                raise HTTPException(409, "AI 검토 판정을 확인한 뒤 강제 승인을 선택하세요")
            now = int(time.time())
            jid = self.db.execute(
                """INSERT INTO fix_jobs(feedback_id,status,instruction,created_by,created_at,updated_at,stage_started_at)
                   VALUES (?,'queued',?,?,?,?,?)""",
                (fid, request.instruction, uid, now, now, now),
            ).lastrowid
            return self.job(jid)

    def transition(self, job, status, **fields):
        if status not in TRANSITIONS[job["status"]]:
            raise HTTPException(409, "현재 단계에서 요청한 상태로 바꿀 수 없습니다")
        if status in {"failed", "rolled_back"}:
            fields["failed_at_status"] = job["status"]
        elif status != "fixing":
            fields["stage_started_at"] = int(time.time())
        self.write(job["id"], status=status, **fields)
        return self.job(job["id"])

    def write(self, jid, **fields):
        fields["updated_at"] = int(time.time())
        assignments = ", ".join(f"{key}=?" for key in fields)
        self.db.execute(f"UPDATE fix_jobs SET {assignments} WHERE id=?", (*fields.values(), jid))

    def claim(self):
        with self.transaction():
            if self.accounts._one(f"SELECT 1 FROM fix_jobs WHERE status IN ({BUSY})"):
                return None
            row = self.accounts._one(
                """SELECT * FROM fix_jobs
                   WHERE status IN ('queued','deploy_approved')
                      OR (status='rejected' AND rejected_cleaned_at IS NULL
                          AND (rejected_claimed_at IS NULL OR rejected_claimed_at < ?))
                   ORDER BY CASE status WHEN 'rejected' THEN 0 WHEN 'deploy_approved' THEN 1 ELSE 2 END, id
                   LIMIT 1""", (int(time.time()) - 900,)
            )
            if row is None:
                return None
            job = dict(row)
            if job["status"] != "rejected":
                status = "fixing" if job["status"] == "queued" else "deploying"
                job = self.transition(job, status)
            else:
                self.write(job["id"], rejected_claimed_at=int(time.time()))
            feedback = self.accounts._one(
                "SELECT kind,message,ai_summary FROM feedback WHERE id=?", (job["feedback_id"],))
            return {**job, "feedback": dict(feedback) if feedback else None}

    def runner_update(self, jid, body):
        fields = body.model_dump(exclude_none=True, exclude={"status"})
        secrets = tuple(os.getenv(key) for key in ("PIPELINE_TOKEN", "ALERT_SMTP_PASSWORD", "ADMIN_PASSWORD", "JWT_SECRET"))
        for key in ("log_tail", "error", "test_summary"):
            if key in fields:
                fields[key] = scrub(fields[key][-16000:], 80000, secrets)[-4000:]
        with self.transaction():
            job = self.job(jid)
            if job["status"] == body.status == "rejected":
                if set(fields) - {"log_tail", "error"}:
                    raise HTTPException(422, "거절 정리에는 로그와 오류만 기록할 수 있습니다")
                if "error" not in fields:
                    fields.update(rejected_cleaned_at=int(time.time()), error=None)
                self.write(jid, **fields)
                return self.job(jid)
            required = {
                "testing": {"branch", "tested_sha"},
                "review": {"pr_url", "pr_number", "test_summary"},
                "watching": {"deployed_sha"},
            }
            allowed = {
                **required,
                # 테스트 실패 후 AI 가 다시 고치면 최종 커밋이 바뀌므로 리뷰 단계에서 tested_sha 를 갱신한다.
                "review": {"pr_url", "pr_number", "test_summary", "tested_sha"},
                "failed": {"pr_url", "pr_number", "test_summary", "error"},
                "rolled_back": {"error"},
            }
            if job["status"] == body.status and all(
                job[key] == value for key, value in fields.items() if key != "log_tail"
            ):
                return job
            if body.status not in TRANSITIONS[job["status"]] or body.status == "rejected":
                raise HTTPException(409, "현재 단계에서 요청한 상태로 바꿀 수 없습니다")
            if set(fields) - (allowed.get(body.status, set()) | {"log_tail"}) or (
                required.get(body.status, set()) - fields.keys()
            ):
                raise HTTPException(422, "수정 작업의 단계별 기록 항목을 확인하세요")
            if "branch" in fields and fields["branch"] != f"ai-fix/fb-{job['feedback_id']}-job-{jid}":
                raise HTTPException(422, "수정 작업의 브랜치 이름이 일치하지 않습니다")
            if "pr_url" in fields or "pr_number" in fields:
                if not {"pr_url", "pr_number"} <= fields.keys() or not fields["pr_url"].endswith(
                    f"/{fields['pr_number']}"
                ):
                    raise HTTPException(422, "PR 주소와 번호가 일치하지 않습니다")
            if body.status == "deployed":
                fields["deployed_at"] = int(time.time())
            return self.transition(job, body.status, **fields)

    def recover(self, startup):
        with self.transaction():
            if startup:
                self.db.execute(
                    "UPDATE fix_jobs SET rejected_claimed_at=NULL WHERE status='rejected' AND rejected_cleaned_at IS NULL"
                )
            rows = self.accounts._q(
                """SELECT * FROM fix_jobs WHERE
                   (status IN ('fixing','testing') AND updated_at < ?)
                   OR (? AND status IN ('deploying','watching'))""",
                (int(time.time()) - 3600, startup),
            )
            return [
                self.transition(dict(row), "failed", error=f"러너 중단으로 {row['status']} 단계가 종료되었습니다.")
                for row in rows
            ]

    def routes(self, admin_user):
        router = APIRouter()
        internal = APIRouter(prefix="/internal/pipeline", dependencies=[Depends(runner_auth)])

        @router.post("/api/admin/feedback/{fid}/fix", status_code=202)
        def create(fid: JobId, body: FixRequest, user: dict = Depends(admin_user)):
            return self.enqueue(fid, body, user["id"])

        @router.get("/api/admin/fix-jobs")
        def list_jobs(feedback_id: int | None = Query(None, gt=0, lt=2**63),
                      include_all: bool = False, _=Depends(admin_user)):
            return self.list_jobs(feedback_id, include_all)

        @router.delete("/api/admin/fix-jobs/{jid}", status_code=204)
        def delete_job(jid: JobId, _=Depends(admin_user)):
            self.delete_job(jid)
            return Response(status_code=204)

        @router.delete("/api/admin/feedback/{fid}", status_code=204)
        def delete_feedback(fid: int, _=Depends(admin_user)):
            self.delete_feedback(fid)
            return Response(status_code=204)

        @router.post("/api/admin/fix-jobs/{jid}/deploy")
        def approve(jid: JobId, user: dict = Depends(admin_user)):
            with self.transaction():
                return self.transition(self.job(jid), "deploy_approved",
                                       approved_by=user["id"], approved_at=int(time.time()))

        @router.post("/api/admin/fix-jobs/{jid}/reject")
        def reject(jid: JobId, _=Depends(admin_user)):
            with self.transaction():
                return self.transition(self.job(jid), "rejected")

        @internal.post("/claim")
        def claim():
            return self.claim()

        @internal.post("/jobs/{jid}")
        def update(jid: JobId, body: RunnerUpdate):
            return self.runner_update(jid, body)

        @internal.post("/recover")
        def recover(startup: bool = False):
            return self.recover(startup)

        router.include_router(internal)
        return router
