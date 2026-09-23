"""Guarded Catalog deletion; synthetic rendered fixtures only."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest
from test_api import image_bytes, make_client, upload
from test_folders import register


@pytest.mark.parametrize("guard", [None, ""])
def test_unlinked_delete_accepts_empty_guard_and_legacy_omission(tmp_path, guard):
    client = make_client(tmp_path)
    image = upload(client).json()
    response = client.delete(f'/api/images/{image["id"]}', params={} if guard is None else {"expected_generation": guard})
    assert response.status_code == 204
    assert not (tmp_path / image["id"]).exists()
    assert client.get(f'/api/images/{image["id"]}').status_code == 404


def test_linked_generation_guard_preserves_original_and_new_generation(tmp_path):
    root = tmp_path / "originals"
    root.mkdir()
    original = root / "photo.png"
    content = image_bytes()
    original.write_bytes(content)
    storage = tmp_path / "managed"
    client = make_client(storage)
    folder = register(client, root)
    url = f'/api/folders/{folder["id"]}/open'
    image = client.post(url, json={"path": "photo.png"}).json()
    image_url = f'/api/images/{image["id"]}'
    assert client.delete(image_url, params={"expected_generation": ""}).status_code == 409
    assert client.delete(image_url, params={"expected_generation": image["source"]["generation"]}).status_code == 204
    assert original.read_bytes() == content
    new = client.post(url, json={"path": "photo.png"}).json()
    assert new["id"] == image["id"] and new["source"]["generation"] != image["source"]["generation"]
    assert client.delete(image_url, params={"expected_generation": image["source"]["generation"]}).status_code == 409
    assert client.get(image_url).json() == new
    assert original.read_bytes() == content
    # Legacy omission remains supported for linked records, too.
    assert client.delete(image_url).status_code == 204
    assert original.read_bytes() == content


def test_generation_is_read_after_acquiring_image_lock(tmp_path, monkeypatch):
    from raw_studio import app as module
    from raw_studio.storage import load_record, save_record

    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    lock = module.image_lock
    arrived = Event()
    release = Event()

    @contextmanager
    def paused_lock(path):
        arrived.set()
        assert release.wait(5)
        with lock(path):
            yield

    monkeypatch.setattr(module, "image_lock", paused_lock)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(client.delete, f'/api/images/{image["id"]}', params={"expected_generation": ""})
        try:
            assert arrived.wait(5)
            with lock(folder):
                record = load_record(folder)
                record["source"] = {"kind": "linked", "folder_id": "disk", "relative_path": "photo.png", "generation": "new"}
                save_record(folder, record)
        finally:
            release.set()
        response = pending.result(timeout=5)
    assert response.status_code == 409
    assert load_record(folder)["source"]["generation"] == "new"


@pytest.mark.parametrize("failure", ["partial", "sync"])
def test_failed_cleanup_is_not_reported_as_success(tmp_path, monkeypatch, failure):
    from raw_studio import app as module

    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]

    if failure == "partial":
        original_remove = module.shutil.rmtree

        def broken_remove(path, *args, **kwargs):
            if path != folder:
                return original_remove(path, *args, **kwargs)
            (path / "metadata.json").unlink()
            raise OSError("Partial cleanup")
        monkeypatch.setattr(module.shutil, "rmtree", broken_remove)
    else:
        def broken_sync(path):
            raise OSError("Durability unknown")
        monkeypatch.setattr(module, "sync_directory", broken_sync)
    response = client.delete(f'/api/images/{image["id"]}', params={"expected_generation": ""})
    assert response.status_code == 500
    assert folder.exists() == (failure == "partial")


def test_unlinked_delete_rejects_a_stale_linked_generation(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    before = {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()}
    response = client.delete(f'/api/images/{image["id"]}', params={"expected_generation": "old"})
    assert response.status_code == 409
    assert {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()} == before
    assert client.get(f'/api/images/{image["id"]}').status_code == 200
