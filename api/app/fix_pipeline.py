"""공유 SQLite의 의견 수정 작업과 관리자·호스트 러너 경로."""

import hashlib
import hmac
import json
import os
import re
import time
from contextlib import contextmanager
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from starlette.concurrency import run_in_threadpool

from .error_logs import error_candidates
from .error_reporting import scrub

TRANSITIONS = {
    "queued": {"fixing"},
    "fixing": {"testing", "failed", "needs_info"},
    "testing": {"review", "failed"},
    "review": {"deploy_approved", "rejected"},
    "deploy_approved": {"deploying"},
    "deploying": {"watching", "failed"},
    "watching": {"deployed", "rolled_back", "failed"},
    "failed": {"rejected"},
    "needs_info": {"rejected"},
    "rejected": set(),
    "deployed": set(),
    "rolled_back": set(),
}
ACTIVE = "'queued','fixing','testing','review','deploy_approved','deploying','watching'"
AUTO_INSTRUCTION = "자동 감지된 서버 오류의 원인을 찾아 고치고 재발 방지 테스트를 추가하세요. 증상만 숨기지 말 것."
FixState = Literal["active", "review", "finished", "none"]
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
    status: Literal["testing", "review", "watching", "deployed", "failed", "needs_info", "rolled_back", "rejected"]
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
                    created_by INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    approved_by INTEGER,
                    approved_at INTEGER,
                    deployed_sha TEXT,
                    deployed_at INTEGER,
                    rejected_claimed_at INTEGER,
                    rejected_cleaned_at INTEGER
                );
                CREATE TABLE IF NOT EXISTS auto_error_signatures (
                    signature TEXT PRIMARY KEY,
                    first_seen INTEGER NOT NULL,
                    last_seen INTEGER NOT NULL,
                    feedback_id INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS auto_error_fix_budget (
                    job_id INTEGER PRIMARY KEY,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS fix_jobs_feedback ON fix_jobs(feedback_id, id);
                CREATE UNIQUE INDEX IF NOT EXISTS fix_jobs_one_active
                    ON fix_jobs(feedback_id) WHERE status IN ({ACTIVE});
                CREATE UNIQUE INDEX IF NOT EXISTS fix_jobs_one_running
                    ON fix_jobs((1)) WHERE status IN ({BUSY});
            """)
        # 두 API가 동시에 시작해도 공유 DB에 각 열을 한 번만 추가한다.
        with self.transaction():
            columns = {row["name"]: row for row in self.accounts._q("PRAGMA table_info(fix_jobs)")}
            # 기존 설치의 NOT NULL 열에는 예약된 0을 쓰고 API에서는 시스템을 null로 표시한다.
            self.system_requester = 0 if columns["created_by"]["notnull"] else None
            for name, sql_type in (
                ("failed_at_status", "TEXT"), ("stage_started_at", "INTEGER"),
                ("retry_of", "INTEGER"), ("auto_retry_at", "INTEGER"),
            ):
                if name not in columns:
                    self.db.execute(f"ALTER TABLE fix_jobs ADD COLUMN {name} {sql_type}")
            self.db.execute("CREATE UNIQUE INDEX IF NOT EXISTS fix_jobs_retry ON fix_jobs(retry_of)")

    @contextmanager
    def transaction(self, *, read_only=False):
        with self.accounts.mu:
            self.db.execute("BEGIN" if read_only else "BEGIN IMMEDIATE")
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
        return self.public_job(row)

    @staticmethod
    def public_job(row):
        return {**dict(row), "created_by": row["created_by"] or None}

    def list_jobs(self, feedback_id=None, include_all=False):
        where, args = ("WHERE feedback_id=?", (feedback_id,)) if feedback_id is not None else ("", ())
        limit = "" if include_all else "LIMIT 100"
        rows = self.accounts._q(f"SELECT * FROM fix_jobs {where} ORDER BY id DESC {limit}", args)
        return [self.public_job(row) for row in rows]

    def feedback_list(self, *args, **kwargs):
        with self.transaction(read_only=True):
            return self.add_summaries(self.accounts.list_feedback(*args, **kwargs))

    def add_summaries(self, result):
        counts = self.accounts._one(
            f"""SELECT COUNT(CASE WHEN status IN ({ACTIVE}) AND status <> 'review' THEN 1 END),
                       COUNT(CASE WHEN status='review' THEN 1 END),
                       COUNT(CASE WHEN status='rejected' AND rejected_cleaned_at IS NULL THEN 1 END)
                FROM fix_jobs"""
        )
        result["fix_counts"] = {"active": counts[0], "review": counts[1]}
        result["active_fix_jobs"] = any(counts)
        items = {item["id"]: item for item in result["items"]}
        if items:
            placeholders = ",".join("?" for _ in items)
            for item in items.values():
                item["fix_jobs"] = []
            for row in self.accounts._q(
                f"SELECT * FROM fix_jobs WHERE feedback_id IN ({placeholders}) ORDER BY id DESC", tuple(items)
            ):
                items[row["feedback_id"]]["fix_jobs"].append(self.public_job(row))
            for item in items.values():
                item["fix_job"] = next(iter(item["fix_jobs"]), None)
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
            if job["status"] not in {"deployed", "rejected", "rolled_back", "failed", "needs_info"}:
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
        if status in {"failed", "rolled_back", "needs_info"}:
            fields["failed_at_status"] = job["status"]
        else:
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
                   WHERE (status IN ('queued','deploy_approved') AND COALESCE(auto_retry_at,0) <= ?
                          AND (status='deploy_approved' OR COALESCE(created_by,0) <> 0
                               OR NOT EXISTS (SELECT 1 FROM fix_jobs WHERE status='review')))
                      OR (status='rejected' AND rejected_cleaned_at IS NULL
                          AND (rejected_claimed_at IS NULL OR rejected_claimed_at < ?))
                   ORDER BY CASE WHEN status='rejected' THEN 0 WHEN status='deploy_approved' THEN 1
                                 WHEN COALESCE(created_by,0) <> 0 THEN 2 ELSE 3 END, id
                   LIMIT 1""", (int(time.time()), int(time.time()) - 900)
            )
            if row is None:
                return None
            job = self.public_job(row)
            if job["status"] != "rejected":
                status = "fixing" if job["status"] == "queued" else "deploying"
                job = self.transition(job, status)
            else:
                self.write(job["id"], rejected_claimed_at=int(time.time()))
            feedback = self.accounts._one(
                "SELECT kind,message,ai_summary,source,errors_json FROM feedback WHERE id=?", (job["feedback_id"],))
            return {**job, "feedback": dict(feedback) if feedback else None}

    def runner_update(self, jid, body, retry=False):
        with self.transaction():
            job = self.apply_runner_update(jid, body)
            if not retry:
                return job
            scheduled = self.schedule_retry(jid)
            return {"job": self.job(jid), "retry": scheduled}

    def apply_runner_update(self, jid, body):
        fields = body.model_dump(exclude_none=True, exclude={"status"})
        secrets = tuple(os.getenv(key) for key in ("PIPELINE_TOKEN", "ALERT_SMTP_PASSWORD", "ADMIN_PASSWORD", "JWT_SECRET"))
        for key in ("log_tail", "error", "test_summary"):
            if key in fields:
                fields[key] = scrub(fields[key][-16000:], 80000, secrets)[-4000:]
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
            "needs_info": {"error"},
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

    def schedule_retry(self, jid):
        job = self.job(jid)
        if job["status"] != "failed" or job["retry_of"] is not None:
            raise HTTPException(409, "자동 재시도할 수 없는 작업입니다")
        if job["auto_retry_at"] is not None:
            row = self.accounts._one("SELECT * FROM fix_jobs WHERE retry_of=?", (jid,))
            return self.public_job(row) if row else None
        deploy = job["failed_at_status"] in {"deploying", "watching"}
        if deploy:
            if not all(job[key] for key in ("approved_at", "tested_sha", "pr_number", "pr_url")):
                raise HTTPException(409, "검증된 커밋과 배포 승인 기록이 필요합니다")
        elif job["failed_at_status"] not in {"fixing", "testing"}:
            raise HTTPException(409, "자동 재시도할 수 없는 단계입니다")
        fid = job["feedback_id"]
        if self.has_active(fid):
            raise HTTPException(409, "이미 진행 중인 수정 작업이 있습니다")
        now = int(time.time())
        when = now + 600
        fields = {key: job[key] for key in (
            "branch", "tested_sha", "test_summary", "pr_number", "pr_url", "approved_by", "approved_at",
        )} if deploy else {}
        fields.update(feedback_id=fid, status="deploy_approved" if deploy else "queued",
                      instruction=job["instruction"], retry_of=jid, auto_retry_at=when,
                      created_by=job["created_by"] or self.system_requester,
                      created_at=now, updated_at=now, stage_started_at=now)
        retry_id = self.insert_job(fields)
        self.write(jid, auto_retry_at=when)
        return self.job(retry_id)

    def insert_job(self, fields):
        columns = ", ".join(fields)
        placeholders = ", ".join("?" for _ in fields)
        return self.db.execute(
            f"INSERT INTO fix_jobs ({columns}) VALUES ({placeholders})", tuple(fields.values())
        ).lastrowid

    def detect_errors(self):
        candidates = error_candidates(self.accounts.feedback_dir.parent / "logs")
        if not candidates:
            return []
        now = int(time.time())
        created = []
        private = tuple(os.getenv(key) for key in (
            "PIPELINE_TOKEN", "ALERT_SMTP_PASSWORD", "ADMIN_PASSWORD", "JWT_SECRET", "SIGN_SECRET",
        ))
        with self.transaction():
            self.db.execute("DELETE FROM auto_error_fix_budget WHERE created_at<=?", (now - 86400,))
            budget = 3 - self.accounts._one("SELECT COUNT(*) FROM auto_error_fix_budget")[0]
            enabled = self.accounts.setting("auto_error_fix", "on") == "on"
            for key, group in candidates:
                source, kind, message, top, route = key
                signature = hashlib.sha256(json.dumps(key, ensure_ascii=False).encode()).hexdigest()
                seen = self.accounts._one(
                    "SELECT last_seen FROM auto_error_signatures WHERE signature=?", (signature,)
                )
                first, last = int(group.first.timestamp()), int(group.last.timestamp())
                if seen and seen["last_seen"] > now - 7 * 86400:
                    self.db.execute("UPDATE auto_error_signatures SET last_seen=MAX(last_seen,?) WHERE signature=?",
                                    (last, signature))
                    continue
                location = scrub(" · ".join(filter(None, (top, route.lstrip("/")))), 300, private) or "위치 미상"
                summary = (f"자동 감지 오류: {scrub(message, 500, private)} · {location} · "
                           f"최근 24시간 {group.count}회, 세션 {len(group.sessions)}개")
                stack = scrub(group.sample_stack, 1500, private)
                # 시스템 작업에는 서버가 생성한 구조화된 예외 위치만 넘긴다.
                diagnostic = []
                if source == "server":
                    frames = [line for line in group.sample_stack.splitlines()
                              if re.fullmatch(r"[\w.-]+\.py:\d+ in [\w<>]+", line)]
                    exception = group.exception if re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", group.exception) else "서버 오류"
                    diagnostic.append({"kind": kind, "message": scrub(
                        "\n".join([exception, route.lstrip("/"), *frames[-10:]]), 1500, private
                    )})
                fid = self.db.execute(
                    """INSERT INTO feedback(created_at,kind,message,page,errors_json,ai_status,source)
                       VALUES (?,'bug',?,?,?,'pending','auto-error')""",
                    (now, summary + ("\n\n" + stack if stack else ""),
                     scrub(sorted(group.pages)[0], 40, private) if group.pages else scrub(route.lstrip("/"), 120, private) or "서버",
                     json.dumps(diagnostic, ensure_ascii=False)),
                ).lastrowid
                self.db.execute(
                    """INSERT INTO auto_error_signatures(signature,first_seen,last_seen,feedback_id) VALUES (?,?,?,?)
                       ON CONFLICT(signature) DO UPDATE SET last_seen=excluded.last_seen,
                           feedback_id=excluded.feedback_id""",
                    (signature, first, last, fid),
                )
                jid = None
                if source == "server" and enabled and budget > 0:
                    jid = self.insert_job(dict(
                        feedback_id=fid, status="queued", instruction=AUTO_INSTRUCTION,
                        created_by=self.system_requester, created_at=now, updated_at=now, stage_started_at=now,
                    ))
                    self.db.execute("INSERT INTO auto_error_fix_budget VALUES (?,?)", (jid, now))
                    budget -= 1
                created.append({"feedback_id": fid, "job_id": jid, "source": source})
        return created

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

    def reap(self):
        # 단일 러너가 작업 실행을 마치거나 재시작한 뒤, 선점 직전에만 호출한다.
        # 이때는 러너가 아무 작업도 하지 않으므로 끝나지 않은 거절 정리 선점도 풀어 다시 가져가게 한다.
        with self.transaction():
            self.db.execute(
                "UPDATE fix_jobs SET rejected_claimed_at=NULL WHERE status='rejected' AND rejected_cleaned_at IS NULL"
            )
            rows = self.accounts._q(
                f"""SELECT * FROM fix_jobs WHERE status IN ({BUSY})
                    AND COALESCE(stage_started_at, updated_at) < ?""",
                (int(time.time()) - 120,),
            )
            reaped = []
            for row in rows:
                job = self.transition(dict(row), "failed", error="러너가 작업 중 중단되었습니다.")
                if job["retry_of"] is None:
                    self.schedule_retry(job["id"])
                reaped.append(self.job(job["id"]))
            return reaped

    def routes(self, admin_user, wake_triage=None):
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
                job = self.job(jid)
                if job["pr_number"] and self.accounts._one(
                    f"SELECT 1 FROM fix_jobs WHERE retry_of=? AND pr_number=? AND status IN ({ACTIVE})",
                    (jid, job["pr_number"]),
                ):
                    raise HTTPException(409, "같은 PR의 자동 재시도가 진행 중입니다")
                return self.transition(job, "rejected")

        @internal.post("/claim")
        def claim():
            return self.claim()

        @internal.post("/reap")
        def reap():
            return self.reap()

        @internal.post("/jobs/{jid}")
        def update(jid: JobId, body: RunnerUpdate):
            return self.runner_update(jid, body)

        @internal.post("/jobs/{jid}/retry")
        def retry(jid: JobId, body: RunnerUpdate):
            if body.status != "failed":
                raise HTTPException(422, "실패한 작업만 자동 재시도할 수 있습니다")
            return self.runner_update(jid, body, retry=True)

        @internal.get("/error-candidates")
        async def detect_errors():
            created = await run_in_threadpool(self.detect_errors)
            if created and wake_triage:
                wake_triage()
            return created

        @internal.post("/recover")
        def recover(startup: bool = False):
            return self.recover(startup)

        router.include_router(internal)
        return router
