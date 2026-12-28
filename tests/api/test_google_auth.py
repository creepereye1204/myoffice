"""Google 로그인 공개 경로와 ID 토큰 클레임 검증."""
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest


@pytest.fixture
def cleanup_users():
    # 공개 경로만 확인하므로 관리자 로그인과 테스트 계정이 필요 없다.
    yield


def test_google_config_and_start(http):
    response = http.get("/api/auth/config")
    assert response.status_code == 200
    enabled = response.json()["google"]
    assert isinstance(enabled, bool)
    response = http.get("/api/auth/google/start", params={"next": "/files"}, follow_redirects=False)
    if not enabled:
        assert response.status_code == 404
        return
    assert response.status_code == 302
    url = urlsplit(response.headers["location"])
    assert (url.scheme, url.netloc, url.path) == ("https", "accounts.google.com", "/o/oauth2/v2/auth")
    query = parse_qs(url.query)
    assert query["response_type"] == ["code"]
    assert query["scope"] == ["openid email profile"]
    assert query["prompt"] == ["select_account"]
    assert query["code_challenge_method"] == ["S256"]
    assert all(len(query[key][0]) == 43 for key in ("state", "nonce", "code_challenge"))
    assert "__Host-rhwp-google=" in response.headers["set-cookie"]


def test_google_unknown_state(http):
    response = http.get("/api/auth/google/callback", params={"state": "bogus"}, follow_redirects=False)
    assert response.status_code == 302
    url = urlsplit(response.headers["location"])
    assert url.path == "/login" and parse_qs(url.fragment) == {"google_error": ["state"]}


def test_google_bogus_exchange(http):
    response = http.post("/api/auth/google/exchange", json={"code": "bogus"})
    assert response.status_code in (400, 401)


def test_google_id_token_claims(monkeypatch):
    source = Path(__file__).resolve().parents[2] / "api"
    monkeypatch.syspath_prepend(str(source))
    auth = pytest.importorskip("app.domains.auth.oidc")
    now = 1_700_000_000
    claims = {
        "iss": "https://accounts.google.com", "aud": "client", "nonce": "nonce",
        "exp": now + 60, "email_verified": True, "sub": "google-user",
    }
    auth.validate_id_token_claims(claims, "client", "nonce", now)
    auth.validate_id_token_claims({**claims, "iss": "accounts.google.com"}, "client", "nonce", now)
    for bad in (
        {"iss": "https://example.com"}, {"aud": ["client"]}, {"azp": "other"},
        {"nonce": "other"}, {"exp": now - 30}, {"exp": float("inf")},
        {"email_verified": "true"}, {"sub": ""}, {"sub": None},
    ):
        with pytest.raises(ValueError):
            auth.validate_id_token_claims({**claims, **bad}, "client", "nonce", now)
    for key in claims:
        with pytest.raises(ValueError):
            auth.validate_id_token_claims({k: v for k, v in claims.items() if k != key}, "client", "nonce", now)
