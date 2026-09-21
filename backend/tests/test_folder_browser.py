import os

import pytest
from fastapi.testclient import TestClient
from raw_studio.app import create_app
from test_api import make_client


def chooser(tmp_path):
    root = tmp_path / "Home"
    root.mkdir()
    place = {"id": "test", "name": "Home", "path": str(root)}
    client = TestClient(
        create_app(tmp_path / "managed", places_factory=lambda: [place]),
        base_url="http://127.0.0.1:8000",
    )
    return client, root, place


def test_directory_only_pagination_does_not_register(tmp_path):
    client, root, place = chooser(tmp_path)
    for name in ["Zulu", "Alpha", "Beta", ".hidden"]:
        (root / name).mkdir()
    (root / "image.png").write_bytes(b"do not read")
    (root / "link").symlink_to(root / "Alpha", target_is_directory=True)
    os.mkfifo(root / "pipe")
    response = client.post(
        "/api/folder-browser/entries",
        json={
            "place_id": "test",
            "directory": "",
            "offset": 1,
            "limit": 1,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json() == {
        "place": place,
        "directory": "",
        "entries": [{"name": "Beta", "directory": "Beta"}],
        "total": 3,
        "truncated": False,
        "skipped_unsupported_names": 0,
    }
    assert client.get("/api/folders").json() == []
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize("directory", ["../", "/tmp", "a/../b", "a//b", "a\\b", "link"])
def test_chooser_confines_directory(tmp_path, directory):
    client, root, _ = chooser(tmp_path)
    (root / "link").symlink_to(tmp_path, target_is_directory=True)
    response = client.post(
        "/api/folder-browser/entries",
        json={
            "place_id": "test",
            "directory": directory,
        },
    )
    assert response.status_code == 400


@pytest.mark.parametrize(
    "payload,status",
    [
        ({"place_id": "arbitrary", "directory": ""}, 404),
        ({"place_id": "test", "directory": "", "limit": 101}, 422),
        ({"place_id": "test", "directory": "", "offset": -1}, 422),
        ({"place_id": "test", "directory": "", "path": "/"}, 422),
    ],
)
def test_chooser_request_validation(tmp_path, payload, status):
    client, _, _ = chooser(tmp_path)
    assert client.post("/api/folder-browser/entries", json=payload).status_code == status


def test_chooser_registers_only_selected_directory_and_dedupes(tmp_path):
    client, root, _ = chooser(tmp_path)
    (root / "Trip").mkdir()
    payload = {"place_id": "test", "directory": "Trip"}
    response = client.post("/api/folder-browser/register", json=payload)
    assert response.status_code == 201, response.text
    registered = response.json()
    assert registered["path"] == str(root / "Trip")
    assert registered["status"] == "online"
    assert client.post("/api/folder-browser/register", json=payload).json() == registered
    assert client.post("/api/folders", json={"path": str(root / "Trip")}).json() == registered
    assert client.get("/api/images").json() == []


def test_register_rejects_child_swapped_after_descriptor_open(tmp_path, monkeypatch):
    from raw_studio.folders import FolderRegistry

    client, root, _ = chooser(tmp_path)
    child = root / "Trip"
    child.mkdir()
    outside = tmp_path / "Outside"
    outside.mkdir()
    real = FolderRegistry.roots
    swapped = False

    def swap(registry):
        nonlocal swapped
        if not swapped:
            swapped = True
            child.rename(root / "Moved")
            child.symlink_to(outside, target_is_directory=True)
        return real(registry)

    monkeypatch.setattr(FolderRegistry, "roots", swap)
    response = client.post(
        "/api/folder-browser/register",
        json={
            "place_id": "test",
            "directory": "Trip",
        },
    )
    assert response.status_code in {400, 409}, response.text
    assert client.get("/api/folders").json() == []


@pytest.mark.parametrize("native_name", [b"bad-\xff", b"a\\b"])
def test_chooser_discloses_unsupported_native_directory_names(tmp_path, native_name):
    import errno

    client, root, _ = chooser(tmp_path)
    try:
        os.mkdir(os.fsencode(root) + b"/" + native_name)
    except OSError as exc:
        if native_name == b"bad-\xff" and exc.errno == errno.EILSEQ:
            pytest.skip("Filesystem rejects invalid UTF-8 names")
        raise
    response = client.post(
        "/api/folder-browser/entries", json={"place_id": "test", "directory": ""}
    )
    assert response.status_code == 200
    assert response.json()["skipped_unsupported_names"] == 1
    assert response.json()["entries"] == []


def test_chooser_budget_is_before_filtering(tmp_path):
    client, root, _ = chooser(tmp_path)
    for n in range(5002):
        (root / f"{n:05}").mkdir()
    response = client.post(
        "/api/folder-browser/entries", json={"place_id": "test", "directory": ""}
    )
    assert response.status_code == 200
    assert response.json()["total"] == 5000 and response.json()["truncated"]
    assert len(response.json()["entries"]) == 48


def test_register_publication_swap_rolls_back(tmp_path, monkeypatch):
    from raw_studio import folders

    client, root, _ = chooser(tmp_path)
    child = root / "Trip"
    child.mkdir()
    outside = tmp_path / "Outside"
    outside.mkdir()
    original = folders.atomic_json

    def swap(path, value):
        original(path, value)
        if value:
            child.rename(root / "Moved")
            child.symlink_to(outside, target_is_directory=True)

    monkeypatch.setattr(folders, "atomic_json", swap)
    response = client.post(
        "/api/folder-browser/register",
        json={
            "place_id": "test",
            "directory": "Trip",
        },
    )
    assert response.status_code == 400
    assert client.get("/api/folders").json() == []


def test_chooser_registration_respects_root_budget(tmp_path, monkeypatch):
    from raw_studio.folders import FolderRegistry

    client, _, _ = chooser(tmp_path)
    monkeypatch.setattr(
        FolderRegistry,
        "roots",
        lambda _: [{"id": str(n), "path": f"/unrelated/{n}", "name": str(n)} for n in range(128)],
    )
    response = client.post(
        "/api/folder-browser/register", json={"place_id": "test", "directory": ""}
    )
    assert response.status_code == 413


@pytest.mark.parametrize("endpoint", ["entries", "register"])
def test_chooser_rejects_foreign_origin_and_host(tmp_path, endpoint):
    client, _, _ = chooser(tmp_path)
    for headers in [{"Origin": "https://evil.example"}, {"Host": "evil.example"}]:
        response = client.post(
            "/api/folder-browser/" + endpoint,
            headers=headers,
            json={"place_id": "test", "directory": ""},
        )
        assert response.status_code in {400, 403}
    assert client.get("/api/folders").json() == []


def test_places_are_available_trusted_server_locations(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    (tmp_path / "Pictures").mkdir()
    client = make_client(tmp_path / "managed")
    response = client.get("/api/folder-browser/places")
    assert response.status_code == 200
    places = response.json()["places"]
    assert {"id": "home", "name": "Home", "path": str(tmp_path)} in places
    assert {"id": "pictures", "name": "Pictures", "path": str(tmp_path / "Pictures")} in places
    assert client.get("/api/folders").json() == []
    assert client.get("/api/images").json() == []
