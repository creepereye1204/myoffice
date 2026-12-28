"""Local ASGI checks with Google Drive HTTP calls mocked."""
import asyncio
import importlib
from pathlib import Path

import httpx
import pytest


TOKEN = {"access_token": "mock-drive-token"}
IMPORT = {**TOKEN, "drive_file_id": "picked-id"}


@pytest.fixture
def cleanup_users():
    yield


@pytest.fixture
def drive_app(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "api"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "offline-jwt")
    monkeypatch.setenv("SIGN_SECRET", "offline-sign")
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    main = importlib.import_module("app.main")
    from app.domains.auth.service import Accounts
    from app.core import config
    from app import container as state
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "JWT_SECRET", "offline-test-jwt-key-for-google-drive")
    accounts = Accounts(tmp_path / "drive-test.db")
    monkeypatch.setattr(state, "accounts", accounts)
    user = accounts.create_user("drive_owner", "test-password", "Owner")
    token = accounts.new_session(user["id"])
    def request(path, *, method="GET", headers=None, **kwargs):
        async def send():
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="https://office.example",
                                         headers={"Authorization": f"Bearer {token}"}) as client:
                return await client.request(method, path, headers=headers, **kwargs)
        return asyncio.run(send())

    monkeypatch.setattr(config, "GOOGLE_CLIENT_ID", "browser-client")
    monkeypatch.setattr(config, "GOOGLE_PICKER_API_KEY", "browser-key")
    monkeypatch.setattr(config, "GOOGLE_APP_ID", "123")
    yield main, request, user["ws"]
    accounts.db.close()


def test_drive_config(drive_app, monkeypatch):
    from app.core import config
    main, send, _ = drive_app
    monkeypatch.setattr(config, "GOOGLE_ENABLED", False)
    assert send("/api/auth/config").json() == {
        "signup": True, "google": False,
        "drive": {"clientId": "browser-client", "apiKey": "browser-key", "appId": "123"},
    }
    for host in ("localhost", "127.0.0.1", "[::1]"):
        assert send(f"http://{host}/api/auth/config").json()["drive"] is None
    for key in ("GOOGLE_CLIENT_ID", "GOOGLE_PICKER_API_KEY", "GOOGLE_APP_ID"):
        with monkeypatch.context() as patch:
            patch.setattr(config, key, "")
            assert send("/api/auth/config").json()["drive"] is None


@pytest.mark.parametrize(("name", "native", "ext"), [
    ("테스트.hwpx", None, "hwpx"),
    ("테스트", "document", "docx"),
    ("테스트", "spreadsheet", "xlsx"),
    ("테스트", "presentation", "pptx"),
])
def test_drive_import(drive_app, monkeypatch, name, native, ext):
    from app.core import config
    from app.core import storage
    from app.domains.drive import service as google_drive
    main, send, ws = drive_app
    drive = google_drive
    mime = f"application/vnd.google-apps.{native}" if native else drive.MIME_TYPES[ext]
    path = f"{drive.FILES}/picked-id"

    async def request(method, url, token, *, params, **kwargs):
        assert method == "GET" and token == TOKEN["access_token"]
        if "fields" in params:
            assert url == path and params["fields"] == "id,name,mimeType,size"
            return httpx.Response(200, json={"id": "picked-id", "name": name, "mimeType": mime})
        assert kwargs["limit"] == config.MAX_FILE_BYTES
        if native:
            assert url == path + "/export" and params == {"mimeType": drive.MIME_TYPES[ext]}
        else:
            assert url == path and params["alt"] == "media"
        return httpx.Response(200, content=b"imported content")

    monkeypatch.setattr(drive, "request", request)
    result = send("/api/files/drive/import", method="POST", json=IMPORT)
    assert result.status_code == 200, result.text
    file = result.json()
    assert file["name"] == f"테스트.{ext}"
    assert storage.read_meta(ws, file["id"]).get("drive_file_id") == (None if native else "picked-id")
    assert send(f"/api/files/{file['id']}/content").content == b"imported content"


@pytest.mark.parametrize(("name", "size", "quota", "count", "status", "download"), [
    ("test.exe", 1, 100, 1, 400, False),
    ("test.hwp", 11, 100, 1, 413, False),
    ("test.hwp", 10, 100, 1, 413, True),  # Actual bytes exceed metadata.
    ("test.hwp", 10, 9, 1, 413, True),    # Actual bytes fit file limit but exceed workspace limit.
    ("test.hwp", 10, 100, 0, 413, True),  # File count quota.
])
def test_drive_import_rejected(drive_app, monkeypatch, name, size, quota, count, status, download):
    from app.core import config
    from app.core import storage
    from app.domains.drive import service as google_drive
    main, send, ws = drive_app
    monkeypatch.setattr(config, "MAX_FILE_BYTES", 10)
    monkeypatch.setattr(config, "MAX_WS_BYTES", quota)
    monkeypatch.setattr(config, "MAX_FILES", count)
    calls = []

    async def request(method, url, token, *, params, **kwargs):
        calls.append(params)
        if "fields" in params:
            return httpx.Response(200, json={"name": name, "mimeType": "application/x-hwp", "size": str(size)})
        return httpx.Response(200, content=b"x" * (11 if quota == 100 and count else 10))

    monkeypatch.setattr(google_drive, "request", request)
    assert send("/api/files/drive/import", method="POST", json=IMPORT).status_code == status
    assert len(calls) == 1 + download
    assert storage.ws_usage(ws) == (0, 0)
    assert send("/api/files").json() == []


def test_drive_save_create_update_fallback(drive_app, monkeypatch):
    from app.core import storage
    from app.domains.drive import service as google_drive
    fallback = 404
    main, send, ws = drive_app
    fid = storage.create_file(ws, "문서", "docx", b"stored bytes")["id"]
    url = f"/api/files/{fid}/drive/save"
    calls = []
    steps = iter([("POST", 200, "first-id"), ("PATCH", 200, "first-id"),
                  ("PATCH", fallback, None), ("POST", 200, "replacement-id")])

    async def request(method, path, token, *, params, content_type, content):
        expected, status, drive_id = next(steps)
        assert method == expected and token == TOKEN["access_token"]
        assert params["fields"] == "id,webViewLink"
        if method == "PATCH":
            assert path == "/upload/drive/v3/files/first-id"
            assert params["uploadType"] == "media" and content == b"stored bytes"
            assert content_type == google_drive.MIME_TYPES["docx"]
        else:
            assert path == "/upload/drive/v3/files"
            assert params["uploadType"] == "multipart" and content_type.startswith("multipart/related; boundary=")
            assert '"name": "문서.docx"'.encode() in content
            assert google_drive.MIME_TYPES["docx"].encode() in content
            assert b"\r\n\r\nstored bytes\r\n" in content
        calls.append(method)
        return httpx.Response(status, json={"id": drive_id, "webViewLink": f"https://drive.google.com/open?id={drive_id}"})

    monkeypatch.setattr(google_drive, "request", request)
    stale = storage.read_meta(ws, fid)
    for drive_id in ("first-id", "first-id", "replacement-id"):
        response = send(url, method="POST", json=TOKEN)
        assert response.status_code == 200, response.text
        assert response.json() == {
            "drive_file_id": drive_id, "webViewLink": f"https://drive.google.com/open?id={drive_id}",
        }
        assert storage.read_meta(ws, fid)["drive_file_id"] == drive_id
    stale["name"] = "renamed.docx"
    storage.write_meta(ws, stale)
    assert storage.read_meta(ws, fid)["drive_file_id"] == "replacement-id"
    assert calls == ["POST", "PATCH", "PATCH", "POST"]


def test_drive_save_403_does_not_create_copy(drive_app, monkeypatch):
    from app.core import storage
    from app.domains.drive import service as google_drive
    main, send, ws = drive_app
    fid = storage.create_file(ws, "문서", "docx", b"x", drive_file_id="linked-id")["id"]
    calls = []

    async def request(method, *args, **kwargs):
        calls.append(method)
        return httpx.Response(403, json={"error": "rateLimitExceeded"})

    monkeypatch.setattr(google_drive, "request", request)
    assert send(f"/api/files/{fid}/drive/save", method="POST", json=TOKEN).status_code == 403
    assert calls == ["PATCH"]
    assert storage.read_meta(ws, fid)["drive_file_id"] == "linked-id"


def test_drive_save_permissions(drive_app, monkeypatch):
    from app import container as state
    from app.core import storage
    from app.domains.drive import service as google_drive
    main, send, ws = drive_app
    fid = storage.create_file(ws, "test", "hwp", b"content", drive_file_id="owner-id")["id"]
    user = state.accounts.create_user("drive_guest", "test-password", "Guest")
    auth = {"Authorization": f"Bearer {state.accounts.new_session(user['id'])}"}
    calls = []

    async def request(method, *args, **kwargs):
        calls.append(method)
        return httpx.Response(200, json={"id": "shared-id"})

    monkeypatch.setattr(google_drive, "request", request)
    state.accounts.grant(fid, ws, user["id"], "view")
    assert send(f"/api/files/{fid}/drive/save", headers=auth, method="POST", json=TOKEN).status_code == 403
    assert not calls
    state.accounts.grant(fid, ws, user["id"], "edit")
    assert send(f"/api/files/{fid}/drive/save", headers=auth, method="POST", json=TOKEN).status_code == 200
    # An editor saves a new copy to their own Drive; the owner's link stays.
    assert calls == ["POST"]
    assert storage.read_meta(ws, fid)["drive_file_id"] == "owner-id"


@pytest.mark.parametrize(("google_status", "status"), [(400, 400), (401, 403), (403, 403), (404, 403), (429, 502), (500, 502)])
def test_drive_error_mapping(drive_app, monkeypatch, google_status, status):
    from app.domains.drive import service as google_drive
    main, send, _ = drive_app

    async def request(*args, **kwargs):
        return httpx.Response(google_status, json={"error": TOKEN["access_token"]})

    monkeypatch.setattr(google_drive, "request", request)
    response = send("/api/files/drive/import", method="POST", json=IMPORT)
    assert response.status_code == status
    assert TOKEN["access_token"] not in response.text


def test_drive_validation_does_not_echo_token(drive_app):
    _, send, _ = drive_app
    response = send("/api/files/drive/import", method="POST", json={"access_token": [TOKEN["access_token"]]})
    assert response.status_code == 400
    assert TOKEN["access_token"] not in response.text


def test_drive_download_enforces_stream_limit(drive_app, monkeypatch):
    from app.core import config
    from app.core import storage
    main, send, ws = drive_app
    monkeypatch.setattr(config, "MAX_FILE_BYTES", 10)
    real_client = httpx.AsyncClient

    def google(request):
        assert request.url.host == "www.googleapis.com"
        assert request.headers["Authorization"] == f"Bearer {TOKEN['access_token']}"
        assert TOKEN["access_token"] not in str(request.url)
        if "fields" in request.url.params:
            return httpx.Response(200, json={"name": "test.hwp", "mimeType": "application/x-hwp"})
        return httpx.Response(200, content=b"x" * 11)

    def client(*args, **kwargs):
        if "transport" not in kwargs:
            kwargs["transport"] = httpx.MockTransport(google)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client)
    assert send("/api/files/drive/import", method="POST", json=IMPORT).status_code == 413
    assert storage.ws_usage(ws) == (0, 0)


def test_force_save_accepts_callback_before_command_response(drive_app, monkeypatch):
    from app.core import storage
    from app.domains.office import service as onlyoffice
    main, send, ws = drive_app
    meta = storage.create_file(ws, "test", "docx", b"before")
    fid = meta["id"]
    key = f"{fid}_{meta['version']}"
    monkeypatch.setitem(onlyoffice.active_docs, key, 1)

    async def command(client, url, *, json):
        assert json["c"] == "forcesave" and json["key"] == key
        storage.write_meta(ws, storage.store_bytes(ws, meta, b"after"))
        return httpx.Response(200, json={"error": 0})

    monkeypatch.setattr(httpx.AsyncClient, "post", command)
    response = send(f"/api/files/{fid}/save", method="POST")
    assert response.status_code == 200 and response.json()["saved"]
    assert send(f"/api/files/{fid}/content").content == b"after"
