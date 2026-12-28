"""실행 중인 러너와 경합하지 않도록 상태 변경은 임시 SQLite에서만 검증한다."""

from concurrent.futures import ThreadPoolExecutor
import os

from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
import httpx
import pytest

from app.domains.auth.service import Accounts
from app.domains.pipeline.router import routes
from app.domains.pipeline.schemas import FixRequest
from app.domains.pipeline.service import FixPipeline

JOBS = "/api/admin/fix-jobs"
RUNNER = "/internal/pipeline"
ADMIN = {"Authorization": "test-admin"}
SHA = "a" * 40


@pytest.fixture(scope="session", autouse=True)
def cleanup_users():
    # 이 파일에서는 운영 테스트 계정을 만들지 않는다.
    yield


@pytest.fixture
def setup(tmp_path, monkeypatch):
    token = os.getenv("PIPELINE_TOKEN") or "temporary-test-token"
    monkeypatch.setenv("PIPELINE_TOKEN", token)
    accounts = Accounts(tmp_path / "app.db")
    pipeline = FixPipeline(accounts)
    app = FastAPI()

    def admin_user(authorization: str = Header(default="")):
        if not authorization:
            raise HTTPException(401)
        if authorization != ADMIN["Authorization"]:
            raise HTTPException(403)
        return {"id": 1}

    app.include_router(routes(pipeline, admin_user))
    for fid, verdict in [(1, "appropriate"), (2, "unclear")]:
        accounts.db.execute(
            """INSERT INTO feedback(id,kind,message,created_at,ai_verdict,page,errors_json)
               VALUES (?,'bug','테스트 의견',1,?,'home','[]')""",
            (fid, verdict),
        )
    with TestClient(app) as client:
        yield client, {"Authorization": "Bearer " + token}, pipeline
    accounts.db.close()


def test_auth_and_validation(setup, monkeypatch):
    client, runner, _ = setup
    path = "/api/admin/feedback/2/fix"
    assert client.get(JOBS).status_code == 401
    assert client.post(path, json={"instruction": "수정"}, headers={"Authorization": "user"}).status_code == 403
    assert client.post(path, json={"instruction": " "}, headers=ADMIN).status_code == 422
    assert client.post(path, json={"instruction": "가" * 1001}, headers=ADMIN).status_code == 422
    assert client.post(path, json={"instruction": "수정"}, headers=ADMIN).status_code == 409
    assert client.post(RUNNER + "/claim").status_code == 401
    assert client.post(RUNNER + "/claim", headers={"Authorization": "Bearer wrong"}).status_code == 401
    monkeypatch.delenv("PIPELINE_TOKEN")
    assert client.post(RUNNER + "/claim", headers=runner).status_code == 503


def test_claim_transitions_and_summary(setup):
    client, runner, pipeline = setup

    def enqueue(fid, force=False):
        return client.post(f"/api/admin/feedback/{fid}/fix", headers=ADMIN,
                           json={"instruction": "수정", "force": force})

    first = enqueue(1)
    assert first.status_code == 202, first.text
    jid = first.json()["id"]
    assert enqueue(1).status_code == 409
    assert enqueue(2, force=True).status_code == 202
    assert client.get(JOBS, headers=ADMIN, params={"feedback_id": 1}).json()[0]["id"] == jid
    assert client.post(f"{JOBS}/{jid}/deploy", headers=ADMIN).status_code == 409
    other_color = FixPipeline(Accounts(pipeline.accounts.feedback_dir.parent / "app.db"))
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(lambda p: p.claim(), (pipeline, other_color)))
    finally:
        other_color.db.close()
    claimed, = [item for item in claims if item is not None]
    assert claimed["id"] == jid and claimed["status"] == "fixing"
    assert claimed["feedback"]["message"] == "테스트 의견"

    def update(status, **fields):
        return client.post(f"{RUNNER}/jobs/{jid}", headers=runner, json={"status": status, **fields})

    assert client.post(RUNNER + "/claim", headers=runner).json() is None
    assert update("review").status_code == 409
    assert update("testing").status_code == 422
    branch = f"ai-fix/fb-1-job-{jid}"
    assert update("testing", branch=branch, tested_sha=SHA).status_code == 200
    assert update("review", pr_url="https://github.com/a/b/pull/1", pr_number=1, test_summary="통과",
                  log_tail="x " * 2500 + " test@example.com").status_code == 200
    result = pipeline.add_summaries(pipeline.accounts.list_feedback(None, None, 10, 0))
    job = next(item["fix_job"] for item in result["items"] if item["id"] == 1)
    assert job["status"] == "review" and len(job["log_tail"]) <= 4000
    assert "test@example.com" not in job["log_tail"]
    assert enqueue(1).status_code == 409
    assert client.post(f"{JOBS}/{jid}/deploy", headers=ADMIN).json()["approved_by"] == 1
    assert client.post(RUNNER + "/claim", headers=runner).json()["status"] == "deploying"
    assert update("deployed").status_code == 409
    assert update("watching", deployed_sha=SHA).status_code == 200
    assert update("deployed").json()["deployed_at"]
    assert update("deployed").status_code == 200
    assert enqueue(1).status_code == 202


def test_recover_and_reject(setup):
    client, runner, pipeline = setup
    jid = client.post("/api/admin/feedback/1/fix", headers=ADMIN, json={"instruction": "수정"}).json()["id"]
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == jid
    pipeline.db.execute("UPDATE fix_jobs SET updated_at=1 WHERE id=?", (jid,))
    recovered, = client.post(RUNNER + "/recover?startup=true", headers=runner).json()
    assert recovered["id"] == jid and recovered["status"] == "failed"
    assert client.post(f"{JOBS}/{jid}/reject", headers=ADMIN).json()["status"] == "rejected"
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == jid
    assert client.post(RUNNER + "/claim", headers=runner).json() is None
    assert client.post(f"{RUNNER}/jobs/{jid}", headers=runner, json={"status": "rejected"}).status_code == 200
    assert client.post(RUNNER + "/claim", headers=runner).json() is None


@pytest.mark.parametrize("env,default", [
    ("WEB_URL", "https://www.myoffice.p-e.kr"),
    ("API_URL", "https://api.myoffice.p-e.kr"),
])
def test_public_pipeline_is_hidden(env, default):
    if os.getenv("BASE_URL"):
        pytest.skip("공개 라우터 확인은 운영 주소를 대상으로 별도 실행")
    base = os.getenv(env, default).rstrip("/")
    assert httpx.post(base + RUNNER + "/claim", timeout=10).status_code == 404


def test_loopback_runner_auth():
    token = os.getenv("PIPELINE_TOKEN", "").strip("'\042")
    if not token:
        pytest.skip("호스트 PIPELINE_TOKEN 미설정")
    url = "http://127.0.0.1:18091"
    assert httpx.get(url + "/api/health", timeout=10).status_code == 404
    assert httpx.post(url + RUNNER + "/claim", timeout=10).status_code == 401
    result = httpx.post(url + RUNNER + "/jobs/" + str(2**63 - 1), timeout=10,
                        json={"status": "failed"}, headers={"Authorization": "Bearer " + token})
    assert result.status_code == 404


@pytest.mark.skipif(not os.getenv("PIPELINE_TOKEN"), reason="PIPELINE_TOKEN 미설정")
@pytest.mark.parametrize("terminal", ["failed", "failed_with_pr", "rejected", "deployed", "rolled_back"])
def test_delete_fix_job(setup, terminal):
    client, runner, pipeline = setup
    jid = client.post("/api/admin/feedback/1/fix", headers=ADMIN,
                      json={"instruction": "수정"}).json()["id"]
    path = f"{JOBS}/{jid}"

    def claim():
        assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == jid

    def update(status, **fields):
        response = client.post(f"{RUNNER}/jobs/{jid}", headers=runner, json={"status": status, **fields})
        assert response.status_code == 200, response.text
        return response.json()

    assert client.delete(path).status_code == 401
    assert client.delete(path, headers={"Authorization": "user"}).status_code == 403
    assert client.delete(path, headers=ADMIN).status_code == 409  # 수정 대기
    claim()
    assert client.delete(path, headers=ADMIN).status_code == 409  # 수정 중
    if terminal == "failed":
        assert update("failed", error="수정 실패")["failed_at_status"] == "fixing"
    else:
        update("testing", branch=f"ai-fix/fb-1-job-{jid}", tested_sha=SHA)
        assert client.delete(path, headers=ADMIN).status_code == 409
        pr = {"pr_url": "https://github.com/a/b/pull/1", "pr_number": 1}
        if terminal == "failed_with_pr":
            assert update("failed", **pr)["failed_at_status"] == "testing"
            response = client.delete(path, headers=ADMIN)
            assert response.status_code == 409
            assert response.json()["detail"] == "먼저 거절해서 PR을 닫으세요"
        else:
            update("review", test_summary="AI 수정 1회", **pr)
            assert client.delete(path, headers=ADMIN).status_code == 409
        if terminal in {"failed_with_pr", "rejected"}:
            assert client.post(path + "/reject", headers=ADMIN).json()["status"] == "rejected"
            # 러너가 PR 을 닫기 전에는 삭제할 수 없다.
            response = client.delete(path, headers=ADMIN)
            assert response.status_code == 409
            assert response.json()["detail"] == "거절 정리(PR 닫기)가 끝난 뒤 삭제하세요"
            claim()
            update("rejected")
        else:
            assert client.post(path + "/deploy", headers=ADMIN).status_code == 200
            assert client.delete(path, headers=ADMIN).status_code == 409
            claim()
            assert client.delete(path, headers=ADMIN).status_code == 409
            update("watching", deployed_sha=SHA)
            assert client.delete(path, headers=ADMIN).status_code == 409
            result = update(terminal)
            if terminal == "rolled_back":
                assert result["failed_at_status"] == "watching"

    assert client.delete(path, headers=ADMIN).status_code == 204
    assert client.delete(path, headers=ADMIN).status_code == 404
    assert client.get(JOBS, headers=ADMIN).json() == []
    assert pipeline.accounts.list_feedback(None, None, 1, 0, fid=1)["total"] == 1
    assert client.delete("/api/admin/feedback/1", headers=ADMIN).status_code == 204


@pytest.mark.skipif(not os.getenv("PIPELINE_TOKEN"), reason="PIPELINE_TOKEN 미설정")
def test_delete_feedback_with_fix_jobs(setup):
    client, runner, _ = setup
    feedback = "/api/admin/feedback/1"

    def enqueue(path=feedback, force=False):
        response = client.post(path + "/fix", headers=ADMIN, json={"instruction": "수정", "force": force})
        assert response.status_code == 202, response.text
        return response.json()["id"]

    def fail(jid):
        assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == jid
        assert client.post(f"{RUNNER}/jobs/{jid}", headers=runner,
                           json={"status": "failed", "error": "수정 실패"}).status_code == 200

    first = enqueue()
    fail(first)
    second = enqueue()
    assert client.delete(feedback, headers=ADMIN).status_code == 409
    jobs = client.get(JOBS, headers=ADMIN, params={"feedback_id": 1}).json()
    assert [job["id"] for job in jobs] == [second, first]
    fail(second)

    other = enqueue("/api/admin/feedback/2", force=True)
    assert client.delete(feedback, headers=ADMIN).status_code == 204
    assert client.delete(feedback, headers=ADMIN).status_code == 404
    assert client.post(feedback + "/fix", headers=ADMIN, json={"instruction": "수정"}).status_code == 404
    assert [job["id"] for job in client.get(JOBS, headers=ADMIN).json()] == [other]


@pytest.mark.parametrize("stage", ["fixing", "deploying", "watching"])
def test_auto_retry_once(setup, monkeypatch, stage):
    client, runner, pipeline = setup
    now = 1800000000
    monkeypatch.setattr("app.domains.pipeline.service.time.time", lambda: now)
    original = client.post("/api/admin/feedback/1/fix", headers=ADMIN, json={"instruction": "수정"}).json()
    jid = original["id"]
    path = f"{RUNNER}/jobs/{jid}"
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == jid
    pr = {"pr_url": "https://github.com/a/b/pull/1", "pr_number": 1}
    if stage != "fixing":
        assert client.post(path, headers=runner, json={
            "status": "testing", "branch": f"ai-fix/fb-1-job-{jid}", "tested_sha": SHA,
        }).is_success
        assert client.post(path, headers=runner, json={"status": "review", "test_summary": "통과", **pr}).is_success
        assert client.post(f"{JOBS}/{jid}/deploy", headers=ADMIN).is_success
        assert client.post(RUNNER + "/claim", headers=runner).json()["status"] == "deploying"
        if stage == "watching":
            assert client.post(path, headers=runner, json={"status": "watching", "deployed_sha": SHA}).is_success
    failed = {"status": "failed", "error": "일시적 오류"}
    result = client.post(path + "/retry", headers=runner, json=failed)
    assert result.is_success, result.text
    retry = result.json()["retry"]
    assert result.json()["job"]["status"] == "failed"
    assert retry["retry_of"] == jid
    assert retry["auto_retry_at"] == now + 600
    assert retry["status"] == ("queued" if stage == "fixing" else "deploy_approved")
    if stage != "fixing":
        assert retry["tested_sha"] == SHA and retry["approved_by"] == 1
        assert all(retry[key] == value for key, value in pr.items())
        assert client.post(f"{JOBS}/{jid}/reject", headers=ADMIN).status_code == 409
    assert client.post(path + "/retry", headers=runner, json=failed).json()["retry"] == retry
    assert client.post(RUNNER + "/claim", headers=runner).json() is None
    now += 600
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == retry["id"]
    retry_path = f"{RUNNER}/jobs/{retry['id']}"
    assert client.post(retry_path + "/retry", headers=runner, json=failed).status_code == 409
    assert client.post(retry_path, headers=runner, json=failed).is_success
    assert len(pipeline.list_jobs(1)) == 2


def test_needs_info_allows_new_approval_and_deletion(setup):
    client, runner, pipeline = setup
    feedback = "/api/admin/feedback/1/fix"
    jid = client.post(feedback, headers=ADMIN, json={"instruction": "테마 수정"}).json()["id"]
    path = f"{RUNNER}/jobs/{jid}"
    reason = {"status": "needs_info", "error": "수정할 화면과 동작을 지정해 주세요."}
    assert client.post(path, headers=runner, json=reason).status_code == 409
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == jid
    assert client.post(path, headers=runner, json={"status": "needs_info"}).status_code == 422
    result = client.post(path, headers=runner, json=reason)
    assert result.is_success, result.text
    assert result.json()["status"] == "needs_info" and result.json()["error"] == reason["error"]
    assert result.json()["auto_retry_at"] is None
    assert not pipeline.has_active(1)
    assert pipeline.feedback_list(None, None, 1, 0, fix_state="finished")["total"] == 1
    assert client.post(RUNNER + "/claim", headers=runner).json() is None
    next_job = client.post(feedback, headers=ADMIN, json={"instruction": "편집기 다크 테마의 버튼 대비를 높여 주세요."})
    assert next_job.status_code == 202 and next_job.json()["id"] != jid
    assert client.delete(f"{JOBS}/{jid}", headers=ADMIN).status_code == 204


@pytest.mark.parametrize("stage", ["fixing", "testing", "deploying", "watching"])
def test_reap_stale_busy_job_and_retry_once(setup, monkeypatch, stage):
    client, runner, pipeline = setup
    now = 1800000000
    monkeypatch.setattr("app.domains.pipeline.service.time.time", lambda: now)
    reap = RUNNER + "/reap"
    assert client.post(reap).status_code == 401
    original = pipeline.enqueue(1, FixRequest(instruction="수정"), 1)
    waiting = pipeline.enqueue(2, FixRequest(instruction="수정", force=True), 1)
    jid = original["id"]
    path = f"{RUNNER}/jobs/{jid}"
    now += 121
    assert client.post(RUNNER + "/claim", headers=runner).json()["stage_started_at"] == now
    deploy = stage in {"deploying", "watching"}
    pr = {"pr_url": "https://github.com/a/b/pull/1", "pr_number": 1}
    if stage != "fixing":
        assert client.post(path, headers=runner, json={
            "status": "testing", "branch": f"ai-fix/fb-1-job-{jid}", "tested_sha": SHA,
        }).is_success
    if deploy:
        assert client.post(path, headers=runner, json={"status": "review", "test_summary": "통과", **pr}).is_success
        assert client.post(f"{JOBS}/{jid}/deploy", headers=ADMIN).is_success
        assert client.post(RUNNER + "/claim", headers=runner).json()["status"] == "deploying"
        if stage == "watching":
            assert client.post(path, headers=runner, json={"status": "watching", "deployed_sha": SHA}).is_success

    now += 120
    assert client.post(reap, headers=runner).json() == []
    now += 1
    failed, = client.post(reap, headers=runner).json()
    assert failed["id"] == jid and failed["status"] == "failed"
    assert failed["failed_at_status"] == stage
    assert failed["error"] == "러너가 작업 중 중단되었습니다."
    assert pipeline.job(waiting["id"])["status"] == "queued"
    retry, original = pipeline.list_jobs(1)
    assert retry["retry_of"] == jid
    assert retry["auto_retry_at"] == original["auto_retry_at"] == now + 600
    assert retry["status"] == ("deploy_approved" if deploy else "queued")
    if deploy:
        assert retry["tested_sha"] == SHA and retry["approved_by"] == 1
        assert all(retry[key] == value for key, value in pr.items())
    assert client.post(reap, headers=runner).json() == []
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == waiting["id"]
    assert client.post(f"{RUNNER}/jobs/{waiting['id']}", headers=runner, json={"status": "failed"}).is_success
    now += 600
    assert client.post(RUNNER + "/claim", headers=runner).json()["id"] == retry["id"]
    now += 121
    failed_retry, = client.post(reap, headers=runner).json()
    assert failed_retry["status"] == "failed" and failed_retry["id"] == retry["id"]
    assert len(pipeline.list_jobs(1)) == 2


def write_errors(pipeline, source, records):
    import json
    from datetime import datetime, timezone

    directory = pipeline.accounts.feedback_dir.parent / "logs"
    directory.mkdir(exist_ok=True)
    now = datetime.now(timezone.utc)
    with (directory / f"{source}-errors-{now.date()}.jsonl").open("a", encoding="utf-8") as stream:
        for record in records:
            stream.write(json.dumps({"ts": now.isoformat(), **record}, ensure_ascii=False) + "\n")


def server_errors(pipeline, message, count=2, **fields):
    record = {"kind": "server", "message": message, "traceback": "files.py:25 in load",
              "route": "/api/files/{fid}", "exception": "RuntimeError", "status": 500, **fields}
    write_errors(pipeline, "server", [record] * count)


def client_errors(pipeline, message, sessions=("a", "b", "b"), uid=1, **fields):
    write_errors(pipeline, "client", [
        {"kind": "js", "message": message, "sessionId": session, "uid": uid if index == 0 else None,
         "page": "edit", "filename": "editor.js", "line": 2, **fields}
        for index, session in enumerate(sessions)
    ])


def test_error_candidates_thresholds_exclusions_and_dedupe(setup):
    client, runner, pipeline = setup
    path = RUNNER + "/error-candidates"
    assert client.get(path).status_code == 401
    server_errors(pipeline, "서버 오류 test@example.com")
    server_errors(pipeline, "서버 한 번", count=1)
    server_errors(pipeline, "스택 없음", traceback="")
    server_errors(pipeline, "오래된 서버 오류", ts="2020-01-01T00:00:00Z")
    server_errors(pipeline, "서버 API_TEST_ERROR")
    server_errors(pipeline, "서버 4xx", status=403)
    client_errors(pipeline, "클라이언트 오류")
    client_errors(pipeline, "클라이언트 두 번", sessions=("a", "b"))
    client_errors(pipeline, "한 세션", sessions=("a", "a", "a"))
    client_errors(pipeline, "인증 없음", uid=None)
    client_errors(pipeline, "클라이언트 E2E_TEST_ERROR")
    client_errors(pipeline, "요청 실패", status=0)
    client_errors(pipeline, "클라이언트 4xx", status=404)
    for message in ("AbortError", "NetworkError", "네트워크 연결을 확인하세요", "Request timeout"):
        client_errors(pipeline, message)
    candidates = {candidate["source"]: candidate for candidate in client.get(path, headers=runner).json()}
    assert set(candidates) == {"client", "server"}
    assert candidates["client"]["job_id"] is None
    assert candidates["server"]["job_id"]
    feedback = pipeline.feedback_list(None, None, 20, 0)
    auto = [item for item in feedback["items"] if item["source"] == "auto-error"]
    assert len(auto) == 2
    assert all(item["ai_status"] == "pending" and item["user_id"] is None for item in auto)
    assert all("test@example.com" not in item["message"] for item in auto)
    assert any("최근 24시간 3회, 세션 2개" in item["message"] for item in auto)
    assert client.get(path, headers=runner).json() == []
    jid = candidates["server"]["job_id"]
    assert pipeline.list_jobs()[0]["created_by"] is None
    assert client.post(f"{JOBS}/{jid}/deploy", headers=ADMIN).status_code == 409
    pipeline.db.execute("UPDATE auto_error_signatures SET last_seen=0")
    assert len(client.get(path, headers=runner).json()) == 2


def test_auto_error_toggle_and_daily_cap(setup):
    client, runner, pipeline = setup
    path = RUNNER + "/error-candidates"
    pipeline.accounts.set_setting("auto_error_fix", "off")
    server_errors(pipeline, "자동 수정 끔")
    disabled, = client.get(path, headers=runner).json()
    assert disabled["job_id"] is None
    pipeline.accounts.set_setting("auto_error_fix", "on")

    original = pipeline.enqueue(1, FixRequest(instruction="수정"), 1)
    assert pipeline.claim()["id"] == original["id"]
    for index in range(4):
        server_errors(pipeline, f"오류 {index}")
    batch = client.get(path, headers=runner).json()
    assert len(batch) == 4
    assert sum(item["job_id"] is not None for item in batch) == 3
    assert pipeline.claim() is None
    assert all(job["status"] == "queued" for job in pipeline.list_jobs() if job["created_by"] is None)
    server_errors(pipeline, "같은 날 새 오류")
    capped, = client.get(path, headers=runner).json()
    assert capped["job_id"] is None
    pipeline.db.execute("UPDATE auto_error_fix_budget SET created_at=0")
    server_errors(pipeline, "다음 날 새 오류")
    later, = client.get(path, headers=runner).json()
    assert later["job_id"] is not None


def test_fix_state_counts_and_history(setup):
    client, runner, pipeline = setup
    first = client.post("/api/admin/feedback/1/fix", headers=ADMIN, json={"instruction": "수정"}).json()["id"]
    pipeline.claim()
    client.post(f"{RUNNER}/jobs/{first}", headers=runner, json={"status": "failed"})
    assert pipeline.feedback_list(None, None, 1, 0, fix_state="finished")["total"] == 1
    assert pipeline.feedback_list(None, None, 1, 0, fix_state="none")["items"][0]["id"] == 2
    second = client.post("/api/admin/feedback/1/fix", headers=ADMIN, json={"instruction": "재수정"}).json()["id"]
    result = pipeline.feedback_list(None, None, 1, 0, fix_state="active")
    assert result["fix_counts"] == {"active": 1, "review": 0}
    assert [job["id"] for job in result["items"][0]["fix_jobs"]] == [second, first]
    assert pipeline.feedback_list(None, None, 1, 1, fix_state="active")["items"] == []
    pipeline.claim()
    path = f"{RUNNER}/jobs/{second}"
    client.post(path, headers=runner, json={
        "status": "testing", "branch": f"ai-fix/fb-1-job-{second}", "tested_sha": SHA,
    })
    client.post(path, headers=runner, json={
        "status": "review", "pr_url": "https://github.com/a/b/pull/1", "pr_number": 1, "test_summary": "통과",
    })
    assert pipeline.feedback_list(None, None, 1, 0, fix_state="active")["total"] == 0
    review = pipeline.feedback_list(None, None, 1, 0, fix_state="review")
    assert review["fix_counts"] == {"active": 0, "review": 1} and review["active_fix_jobs"]
    assert review["items"][0]["id"] == 1
