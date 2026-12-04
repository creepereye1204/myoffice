"""실행 중인 러너와 경합하지 않도록 상태 변경은 임시 SQLite에서만 검증한다."""

from concurrent.futures import ThreadPoolExecutor
import os

from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
import httpx
import pytest

from app.accounts import Accounts
from app.fix_pipeline import FixPipeline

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

    app.include_router(pipeline.routes(admin_user))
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
