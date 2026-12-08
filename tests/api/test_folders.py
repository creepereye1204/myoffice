"""작업 공간 폴더와 바탕화면 배치."""
import pytest

from conftest import hdr, make, new_user


def create(http, headers, name="자료", parent=None):
    response = http.post("/api/folders", headers=headers, json={"name": name, "parent": parent})
    assert response.status_code == 200, response.text
    return response.json()


def test_folder_crud_and_move_contents_up(http, H):
    root = create(http, H)
    child = create(http, H, "하위", root["id"])
    path = f"/api/folders/{root['id']}"
    result = http.patch(path, headers=H, json={"name": "문서"})
    assert result.json()["name"] == "문서"
    file = make(http, H, "image")
    file_path = f"/api/files/{file['id']}"
    assert http.get("/api/files", headers=H).json()[0]["folder"] is None
    assert http.patch(f"{file_path}/folder", headers=H, json={"folder": root["id"]}).status_code == 200
    assert http.get("/api/files", headers=H).json()[0]["folder"] == root["id"]
    assert http.delete(path, headers=H).status_code == 409
    assert http.delete(path, headers=H, params={"move_to_parent": 1}).status_code == 200
    assert http.get("/api/files", headers=H).json()[0]["folder"] is None
    assert http.get("/api/folders", headers=H).json() == [{**child, "parent": None}]
    assert http.delete(f"/api/folders/{child['id']}", headers=H).status_code == 200
    assert http.get("/api/folders", headers=H).json() == []


def test_folder_validation(http, H):
    root = create(http, H, "Reports")
    child = create(http, H, "reports", root["id"])
    path = f"/api/folders/{root['id']}"
    for parent in (root["id"], child["id"]):
        assert http.patch(path, headers=H, json={"parent": parent}).status_code == 400
    for name in (" ", "가" * 61, "a/b", "a\\b"):
        assert http.post("/api/folders", headers=H, json={"name": name}).status_code == 400
    assert http.post("/api/folders", headers=H, json={"name": "reports"}).status_code == 409
    assert http.patch(f"/api/folders/{child['id']}", headers=H, json={"parent": None}).status_code == 409
    parent = child["id"]
    for depth in range(3, 9):
        parent = create(http, H, str(depth), parent)["id"]
    assert http.post("/api/folders", headers=H, json={"name": "9", "parent": parent}).status_code == 400


def test_delete_with_name_conflict_leaves_contents(http, H):
    root = create(http, H)
    child = create(http, H, "보관", root["id"])
    create(http, H, "보관")
    file = make(http, H, "image")
    assert http.patch(f"/api/files/{file['id']}/folder", headers=H, json={"folder": root["id"]}).status_code == 200
    assert http.delete(f"/api/folders/{root['id']}?move_to_parent=1", headers=H).status_code == 409
    assert child in http.get("/api/folders", headers=H).json()
    assert http.get("/api/files", headers=H).json()[0]["folder"] == root["id"]


@pytest.mark.parametrize("role", ["view", "edit"])
def test_shared_files_cannot_be_moved(http, admin, H, role):
    visitor = new_user(http, admin)
    visitor_headers = hdr(visitor)
    folder = create(http, H)
    file = make(http, H, "image")
    path = f"/api/files/{file['id']}"
    move = {"folder": folder["id"]}
    assert http.patch(f"{path}/folder", headers=H, json=move).status_code == 200
    assert http.get("/api/folders", headers=visitor_headers).json() == []
    assert http.patch(f"/api/folders/{folder['id']}", headers=visitor_headers, json={"name": "변경"}).status_code == 404
    assert http.patch(f"{path}/folder", headers=visitor_headers, json=move).status_code == 404
    grant = {"username": visitor["_username"], "role": role}
    assert http.post(f"{path}/grants", headers=H, json=grant).status_code == 200
    assert http.patch(f"{path}/folder", headers=visitor_headers, json={"folder": None}).status_code == 403
    assert http.patch(f"{path}/position", headers=visitor_headers, json={"x": 0, "y": 0}).status_code == 403
    shared = http.get("/api/shared-with-me", headers=visitor_headers).json()[0]
    assert "folder" not in shared and "pos" not in shared


def test_position_validation_and_rename_preserve_placement(http, H):
    folder = create(http, H)
    file = make(http, H, "image")
    file_path = f"/api/files/{file['id']}"
    assert http.patch(f"{file_path}/folder", headers=H, json={"folder": "missing"}).status_code == 404
    for item in (file_path, f"/api/folders/{folder['id']}"):
        path = f"{item}/position"
        for position in ({"x": -1, "y": 0}, {"x": 0, "y": 10001}, {"x": 1.5, "y": 2},
                         {"x": True, "y": 0}, {"x": "0", "y": 0}, {"x": 0}):
            assert http.patch(path, headers=H, json=position).status_code == 422
        position = {"x": 0, "y": 10000}
        assert http.patch(path, headers=H, json=position).json()["pos"] == position
    assert http.patch(file_path, headers=H, json={"name": "편집"}).status_code == 200
    assert http.get("/api/files", headers=H).json()[0]["pos"] == position
    assert http.get("/api/folders", headers=H).json()[0]["pos"] == position
    assert http.patch(f"{file_path}/folder", headers=H, json={"folder": folder["id"]}).json()["pos"] is None
