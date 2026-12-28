"""Offline ASGI coverage for saving PDF page edits."""
import asyncio
from importlib import import_module
from pathlib import Path

import httpx
import pytest


@pytest.fixture
def cleanup_users():
    yield


@pytest.fixture
def pdf_app(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "api"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "offline-pdf-jwt")
    monkeypatch.setenv("SIGN_SECRET", "offline-pdf-sign")
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    main = import_module("app.main")
    from app.domains.auth.service import Accounts
    from app.core import config
    from app import container as state
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    accounts = Accounts(tmp_path / "pdf-test.db")
    monkeypatch.setattr(state, "accounts", accounts)

    auth = {}
    for role in ("owner", "edit", "view"):
        user = accounts.create_user(f"pdf_{role}", "test-password", role)
        auth[role] = {"Authorization": f"Bearer {accounts.new_session(user['id'])}"}

    def request(method, path, *, role="owner", **kwargs):
        async def send():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),
                                         base_url="https://office.example", headers=auth[role]) as client:
                return await client.request(method, path, **kwargs)
        return asyncio.run(send())

    yield main, request
    accounts.db.close()


def test_pdf_put_permissions_validation_and_limits(pdf_app, monkeypatch):
    from app.core import config
    main, request = pdf_app
    original = b"%PDF-1.4\n%%EOF\n"
    edited = b"%PDF-1.7\n%%EOF\n"
    uploaded = request("POST", "/api/files/upload", files={"file": ("pages.pdf", original)})
    assert uploaded.status_code == 200, uploaded.text
    file = f"/api/files/{uploaded.json()['id']}"
    content = f"{file}/content"

    for role in ("edit", "view"):
        grant = request("POST", f"{file}/grants", json={"username": f"pdf_{role}", "role": role})
        assert grant.is_success, grant.text

    assert request("GET", content, role="view").content == original
    assert request("PUT", content, role="view", content=edited).status_code == 403
    for role in ("owner", "edit"):
        assert request("PUT", content, role=role, content=b"not a PDF").status_code == 400

    for limit in ("MAX_FILE_BYTES", "MAX_WS_BYTES"):
        with monkeypatch.context() as patch:
            patch.setattr(config, limit, len(edited) - 1)
            assert request("PUT", content, content=edited).status_code == 413
    assert request("GET", content).headers["X-File-Version"] == "1"

    for role, data, version in (("owner", edited, 2), ("edit", original, 3)):
        headers = {"X-Base-Version": str(version - 1)}
        saved = request("PUT", content, role=role, headers=headers, content=data)
        assert saved.status_code == 200, saved.text
        assert saved.json()["version"] == version
        assert request("GET", content).content == data
        assert request("PUT", content, role=role, headers=headers, content=edited).status_code == 409
