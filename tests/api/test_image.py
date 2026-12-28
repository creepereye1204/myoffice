"""Local ASGI coverage for image storage and conversion."""
import asyncio
import importlib
import io
from pathlib import Path

import httpx
import pytest
from PIL import Image


@pytest.fixture
def cleanup_users():
    yield


@pytest.fixture
def image_app(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "api"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("JWT_SECRET", "offline-image-jwt")
    monkeypatch.setenv("SIGN_SECRET", "offline-image-sign")
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    main = importlib.import_module("app.main")
    from app.domains.auth.service import Accounts
    from app.core import config
    from app import container as state
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    accounts = Accounts(tmp_path / "image-test.db")
    monkeypatch.setattr(state, "accounts", accounts)
    user = accounts.create_user("image_owner", "test-password", "Owner")
    token = accounts.new_session(user["id"])

    def request(method, path, *, authenticated=True, **kwargs):
        async def send():
            headers = {"Authorization": f"Bearer {token}"} if authenticated else {}
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="https://office.example",
                                         headers=headers) as client:
                return await client.request(method, path, **kwargs)
        return asyncio.run(send())

    yield main, request
    accounts.db.close()


def image_bytes(fmt="PNG"):
    buf = io.BytesIO()
    with Image.new("RGB", (16, 8), "red") as image:
        image.save(buf, format=fmt)
    return buf.getvalue()


def new_image(request):
    response = request("POST", "/api/files/new", json={"type": "image"})
    assert response.status_code == 200, response.text
    file = response.json()
    assert file["type"] == "image"
    return file, f"/api/files/{file['id']}"


def test_new_image(image_app):
    _, request = image_app
    file, path = new_image(request)
    assert file["name"] == "이미지.png" and file["editable"]
    response = request("GET", path + "/content")
    assert response.headers["Content-Type"] == "image/png"
    assert response.headers["X-File-Version"] == "1"
    with Image.open(io.BytesIO(response.content)) as image:
        assert (image.format, image.size, image.getpixel((0, 0))) == ("PNG", (1280, 720), (255, 255, 255))
    assert request("GET", path + "/onlyoffice").status_code == 400


@pytest.mark.parametrize(("name", "fmt", "status"), [
    ("fake.png", None, 400),
    ("wrong.png", "JPEG", 400),
    ("valid.jpeg", "JPEG", 200),
    ("valid.webp", "WEBP", 200),
    ("valid.gif", "GIF", 200),
    ("valid.bmp", "BMP", 200),
])
def test_image_upload(image_app, name, fmt, status):
    _, request = image_app
    data = image_bytes(fmt) if fmt else b"<html>fake</html>"
    response = request("POST", "/api/files/upload", files={"file": (name, data)})
    assert response.status_code == status, response.text
    if status == 200:
        assert response.json()["type"] == "image"


@pytest.mark.parametrize("version", [1, 2])
def test_psd_header_upload_and_put(image_app, version):
    _, request = image_app
    data = b"8BPS" + version.to_bytes(2, "big") + bytes(20)
    uploaded = request("POST", "/api/files/upload", files={"file": ("layers.psd", data)})
    assert uploaded.status_code == 200, uploaded.text
    assert uploaded.json()["type"] == "image"
    content = f"/api/files/{uploaded.json()['id']}/content"
    assert request("GET", content).headers["Content-Type"] == "image/vnd.adobe.photoshop"
    assert request("PUT", content, content=data).status_code == 200
    assert request("PUT", content, content=b"8BPS").status_code == 400
    assert request("GET", content).content == data


@pytest.mark.parametrize("data", [b"fake PSD", b"8BPS", b"8BPS\x00\x03" + bytes(20)])
def test_psd_rejects_invalid_header(image_app, data):
    _, request = image_app
    response = request("POST", "/api/files/upload", files={"file": ("fake.psd", data)})
    assert response.status_code == 400


def test_gif_multiframe_put(image_app):
    _, request = image_app
    uploaded = request("POST", "/api/files/upload", files={"file": ("animation.gif", image_bytes("GIF"))})
    assert uploaded.status_code == 200, uploaded.text
    content = f"/api/files/{uploaded.json()['id']}/content"
    buf = io.BytesIO()
    with Image.new("RGB", (16, 8), "red") as first, Image.new("RGB", (16, 8), "blue") as second:
        first.save(buf, format="GIF", save_all=True, append_images=[second], duration=[80, 150], loop=0)
    saved = request("PUT", content, content=buf.getvalue())
    assert saved.status_code == 200, saved.text
    assert saved.json()["version"] == 2
    assert request("PUT", content, content=image_bytes()).status_code == 400
    result = request("GET", content)
    assert result.headers["Content-Type"] == "image/gif"
    assert result.content == buf.getvalue()
    with Image.open(io.BytesIO(result.content)) as gif:
        assert gif.n_frames == 2
        assert gif.info["duration"] == 80
        gif.seek(1)
        assert gif.info["duration"] == 150


def test_svg_response_is_sandboxed(image_app):
    _, request = image_app
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    response = request("POST", "/api/files/upload", files={"file": ("sample.svg", svg)})
    assert response.status_code == 200, response.text
    path = f"/api/files/{response.json()['id']}"
    content = request("GET", path + "/content")
    assert content.content == svg
    assert content.headers["Content-Type"] == "image/svg+xml"
    assert "sandbox" in content.headers["Content-Security-Policy"].split("; ")
    assert content.headers["X-Content-Type-Options"] == "nosniff"
    link = request("GET", path + "/download-link").json()["url"]
    downloaded = request("GET", link, authenticated=False)
    assert downloaded.headers["Content-Disposition"].startswith("attachment;")
    assert "sandbox" in downloaded.headers["Content-Security-Policy"]
    assert request("PUT", path + "/content", content=svg).status_code == 400
    assert request("POST", path + "/convert", json={"to": "png"}).status_code == 400


def test_image_put_limits_roles_and_last_save(image_app, monkeypatch):
    from app.core import config
    main, request = image_app
    _, path = new_image(request)
    content = path + "/content"
    data = image_bytes()
    view = request("POST", path + "/share", json={"mode": "view"}).json()["token"]
    assert request("PUT", content, content=data, authenticated=False, headers={"X-Share": view}).status_code == 403
    assert request("PUT", content, content=b"bad").status_code == 400

    for limit in ("MAX_FILE_BYTES", "MAX_WS_BYTES"):
        with monkeypatch.context() as patch:
            patch.setattr(config, limit, len(data) - 1)
            assert request("PUT", content, content=data).status_code == 413
    assert request("GET", content).headers["X-File-Version"] == "1"

    edit = request("POST", path + "/share", json={"mode": "edit"}).json()["token"]
    headers = {"X-Share": edit, "X-Base-Version": "1"}
    for version in (2, 3):
        saved = request("PUT", content, content=data, authenticated=False, headers=headers)
        assert saved.status_code == 200, saved.text
        assert saved.json()["version"] == version
    assert request("GET", content).content == data


@pytest.mark.parametrize(("to", "fmt", "mime"), [
    ("jpg", "JPEG", "image/jpeg"), ("webp", "WEBP", "image/webp"),
])
def test_image_convert_and_export(image_app, to, fmt, mime):
    _, request = image_app
    original, path = new_image(request)
    result = request("POST", path + "/convert", json={"to": to})
    assert result.status_code == 200, result.text
    copy = result.json()
    assert copy["id"] != original["id"]
    assert copy["name"] == f"이미지.{to}"
    copy_path = f"/api/files/{copy['id']}"
    for response in (request("GET", copy_path + "/content"),
                     request("POST", path + "/export", json={"to": to})):
        assert response.status_code == 200, response.text
        assert response.headers["Content-Type"] == mime
        with Image.open(io.BytesIO(response.content)) as image:
            assert (image.format, image.size) == (fmt, (1280, 720))
    result = request("POST", copy_path + "/convert", json={"to": "png"})
    assert result.status_code == 200 and result.json()["name"] == "이미지.png"
    assert request("GET", path).json()["version"] == 1
    assert request("POST", path + "/export", json={"to": "pdf"}).status_code == 400


@pytest.mark.parametrize("svg", [
    b"hello",
    b"<html></html>",
    b'<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>',
])
def test_svg_upload_rejects_non_svg_and_dtd(image_app, svg):
    _, request = image_app
    response = request("POST", "/api/files/upload", files={"file": ("bad.svg", svg)})
    assert response.status_code == 400


def test_stale_document_preview(image_app, tmp_path, monkeypatch):
    _, request = image_app
    from app.core.storage import read_meta, write_meta
    from app.domains.office import preview

    # 수명 주기를 실행하지 않는 테스트에서는 생성 예약만 확인한다.
    scheduled = []
    monkeypatch.setattr(preview.worker, "schedule", lambda ws, fid, **kw: scheduled.append(fid))
    data = (Path(__file__).parents[1] / "fixtures" / "sample.hwp").read_bytes()
    f = request("POST", "/api/files/upload", files={"file": ("sample.hwp", data)}).json()
    fid = f["id"]
    folder = next((tmp_path / "ws").glob(f"*/{fid}"))
    ws = folder.parent.name
    meta = read_meta(ws, fid)
    meta["preview"] = {"version": 0, "w": 16, "h": 8}
    write_meta(ws, meta)
    (folder / "preview.webp").write_bytes(image_bytes("WEBP"))
    path = f"/api/files/{fid}/preview"
    assert request("GET", path).status_code == 404
    assert scheduled == [fid]

    preview._save(ws, meta, image_bytes())
    assert request("GET", path).status_code == 200
    assert request("PUT", f"/api/files/{fid}/content", content=data).status_code == 200
    preview._save(ws, meta, image_bytes())
    assert request("GET", path).status_code == 404
    assert read_meta(ws, fid)["version"] == 2
