"""Filesystem contract checks: all fixtures except the named CR2 are synthetic."""

import asyncio
import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import pytest
from test_api import image_bytes, make_client
from test_folders import register


@pytest.mark.parametrize(
    "relative",
    [
        "/etc/passwd",
        "../outside.png",
        "a/../outside.png",
        "./ok.png",
        "a//ok.png",
        "a\\ok.png",
        "ok.png/",
        "\x00.png",
    ],
)
@pytest.mark.parametrize("endpoint", ["thumbnail", "open"])
def test_relative_source_paths_are_strict(tmp_path, relative, endpoint):
    root = tmp_path / "Drive"
    root.mkdir()
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}/{endpoint}"
    response = (
        client.get(url, params={"path": relative})
        if endpoint == "thumbnail"
        else client.post(url, json={"path": relative})
    )
    assert response.status_code == 400, response.text
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize(
    "case,status",
    [
        ("symlink", 400),
        ("parent_symlink", 400),
        ("fifo", 400),
        ("directory", 400),
        ("extension", 415),
        ("large", 413),
        ("corrupt", 400),
        ("missing", 409),
    ],
)
def test_unsafe_or_unsupported_sources_never_publish(tmp_path, case, status):
    root = tmp_path / "Drive"
    root.mkdir()
    outside = tmp_path / "outside.png"
    outside.write_bytes(image_bytes())
    target = root / "photo.png"
    relative = "photo.png"
    if case == "symlink":
        target.symlink_to(outside)
    elif case == "parent_symlink":
        (root / "escape").symlink_to(tmp_path, target_is_directory=True)
        relative = "escape/outside.png"
    elif case == "fifo":
        os.mkfifo(target)
    elif case == "directory":
        target.mkdir()
    elif case == "extension":
        relative = "photo.txt"
        (root / relative).write_bytes(image_bytes())
    elif case == "large":
        with target.open("wb") as stream:
            stream.truncate(64 * 1024 * 1024 + 1)
    elif case == "corrupt":
        target.write_bytes(b"not an image")
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    response = client.post(f"/api/folders/{folder['id']}/open", json={"path": relative})
    assert response.status_code == status, response.text
    assert client.get("/api/images").json() == []
    assert not list((tmp_path / "managed").glob("*/preview.npy"))
    assert outside.read_bytes() == image_bytes()


def test_directory_and_cache_caps(tmp_path):
    root = tmp_path / "Drive"
    root.mkdir()
    for index in range(5001):
        (root / f"{index:04}.png").touch()
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}/entries"
    response = client.get(url, params={"limit": 200}).json()
    assert len(response["entries"]) == 200
    assert response["total"] == 5000 and response["truncated"] is True
    for index in range(129):
        name = f"dir-{index}"
        (root / name).mkdir()
        assert client.get(url, params={"directory": name}).status_code == 200
    assert len(list((tmp_path / "managed" / ".folders" / "listings").glob("*.json"))) == 128
    assert client.get("/api/images").json() == []


def test_concurrent_lazy_requests_publish_one_record_and_decode_once(tmp_path, monkeypatch):
    from raw_studio import folders

    root = tmp_path / "Drive"
    root.mkdir()
    (root / "photo.png").write_bytes(image_bytes())
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    calls = []
    real = folders.decode

    def counted(*args, **kwargs):
        calls.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(folders, "decode", counted)

    async def run():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://127.0.0.1:8000"
        ) as requests:
            url = f"/api/folders/{folder['id']}"
            return await asyncio.gather(
                *[
                    requests.post(url + "/open", json={"path": "photo.png"})
                    if index % 2
                    else requests.get(url + "/thumbnail", params={"path": "photo.png"})
                    for index in range(12)
                ]
            )

    responses = asyncio.run(run())
    assert all(r.status_code == 200 for r in responses)
    assert len(calls) == 1
    records = client.get("/api/images").json()
    assert len(records) == 1
    assert {r.json()["id"] for r in responses[1::2]} == {records[0]["id"]}
    assert not list((tmp_path / "managed" / ".folders" / "indexing").iterdir())


def test_concurrent_registration_preserves_roots_and_deduplicates(tmp_path):
    root = tmp_path / "Drive"
    root.mkdir()
    client = make_client(tmp_path / "managed")
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: register(client, root), range(16)))
    assert len({r["id"] for r in results}) == 1
    assert client.get("/api/folders").json() == [results[0]]


def test_failed_index_is_not_visible_and_retries_cleanly(tmp_path, monkeypatch):
    from raw_studio import folders

    root = tmp_path / "Drive"
    root.mkdir()
    (root / "photo.png").write_bytes(image_bytes())
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}/open"
    real = folders.save_record

    def fail(*args):
        assert client.get("/api/images").json() == []
        raise OSError("synthetic disk failure")

    monkeypatch.setattr(folders, "save_record", fail)
    assert client.post(url, json={"path": "photo.png"}).status_code == 500
    assert client.get("/api/images").json() == []
    assert not list((tmp_path / "managed" / ".folders" / "indexing").iterdir())
    monkeypatch.setattr(folders, "save_record", real)
    assert client.post(url, json={"path": "photo.png"}).status_code == 200


def test_permissions_offline_preserve_cached_listing(tmp_path, monkeypatch):
    root = tmp_path / "Drive"
    root.mkdir()
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}/entries"
    assert client.get(url).status_code == 200
    real = os.open

    def deny(path, *args, **kwargs):
        if path == "Drive":
            raise PermissionError(13, "simulated missing volume permission")
        return real(path, *args, **kwargs)

    monkeypatch.setattr(os, "open", deny)
    assert client.get(url).json()["folder"]["status"] == "offline"
    assert client.get("/api/folders").json()[0]["status"] == "offline"


def test_restart_removes_only_abandoned_index_stages(tmp_path):
    stage = tmp_path / "managed" / ".folders" / "indexing" / str(uuid4())
    stage.mkdir(parents=True)
    (stage / "preview.npy").write_bytes(b"partial")
    unrelated = stage.parent / "leave-me"
    unrelated.mkdir()
    client = make_client(tmp_path / "managed")
    assert not stage.exists()
    assert unrelated.exists()
    assert client.get("/api/images").json() == []


def test_malformed_unknown_ids_and_query_limits(tmp_path):
    client = make_client(tmp_path / "managed")
    assert client.get("/api/folders/not-a-uuid/entries").status_code == 422
    assert client.get(f"/api/folders/{uuid4()}/entries").status_code == 404
    folder = register(client, tmp_path)
    url = f"/api/folders/{folder['id']}/entries"
    for params in [{"offset": -1}, {"limit": 0}, {"limit": 201}]:
        assert client.get(url, params=params).status_code == 422
