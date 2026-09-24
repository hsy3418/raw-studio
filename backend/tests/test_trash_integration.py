"""Real processing round trips plus deterministic lock/publication races."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Event

import pytest
from test_api import make_client, upload
from test_recently_removed import hashes, removal_request, remove


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
def test_actual_derived_job_roundtrip_keeps_master_provenance_and_sources(tmp_path, kind):
    import importlib

    module = importlib.import_module(f"test_{kind}_api")
    client = make_client(tmp_path)
    request = module.bracket(client)
    originals = {i: hashes(tmp_path / i) for i in request["image_ids"]}
    response = client.post(f"/api/{kind}/jobs", json=request)
    assert response.status_code == 202, response.text
    job = module.wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    image = client.get(f"/api/images/{job['result_id']}").json()
    folder = tmp_path / image["id"]
    before = hashes(folder)
    removal = removal_request(image)
    assert remove(client, image, removal).status_code == 200
    client = make_client(tmp_path)
    assert client.post(f"/api/removed-images/{removal['removal_id']}/restore").status_code == 200
    restored = client.get(f"/api/images/{image['id']}").json()
    restored.pop("record_token")
    assert restored == image
    assert hashes(folder)["master.tif"] == before["master.tif"]
    assert hashes(folder)["preview.npy"] == before["preview.npy"]
    for i, original in originals.items():
        assert hashes(tmp_path / i) == original


def test_actual_canon_upload_roundtrip_keeps_original_bytes(tmp_path):
    fixture = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    assert fixture.is_file(), "Tracked Canon fixture required"
    import hashlib

    before = hashlib.sha256(fixture.read_bytes()).hexdigest()
    client = make_client(tmp_path)
    response = upload(client, fixture.read_bytes(), fixture.name)
    assert response.status_code == 201, response.text
    image = response.json()
    assert image["is_raw"]
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    assert client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code == 200
    assert hashes(tmp_path / image["id"])["original"] == before
    assert hashlib.sha256(fixture.read_bytes()).hexdigest() == before


@pytest.mark.parametrize("manager_name", ["hdr_jobs", "focus_jobs", "noise_jobs", "export_jobs"])
@pytest.mark.parametrize("check", ["before", "after"])
def test_all_job_guards_block_removal_before_and_after_heavy_lock(
    tmp_path, monkeypatch, manager_name, check
):
    client = make_client(tmp_path)
    image = upload(client).json()
    manager = getattr(client.app.state, manager_name)
    calls = []

    def uses_source(image_id):
        calls.append(image_id)
        return check == "before" or len(calls) > 1

    monkeypatch.setattr(manager, "uses_source", uses_source)
    response = remove(client, image)
    assert response.status_code == 409
    assert len(calls) == (1 if check == "before" else 2)
    assert (tmp_path / image["id"]).is_dir()
    assert not (tmp_path / ".trash").exists()


@pytest.mark.parametrize("endpoint", ["review", "adjustments", "apply-edits"])
def test_guard_is_compared_under_image_lock(tmp_path, monkeypatch, endpoint):
    from raw_studio import app as module
    from raw_studio.storage import load_record, save_record
    from test_record_tokens import mutate

    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    real_lock = module.image_lock
    arrived, release = Event(), Event()

    @contextmanager
    def paused_lock(path):
        arrived.set()
        assert release.wait(5)
        with real_lock(path):
            yield

    with monkeypatch.context() as patch:
        patch.setattr(module, "image_lock", paused_lock)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(mutate, client, image, endpoint, image["id"])
            try:
                assert arrived.wait(5)
                with real_lock(folder):
                    record = load_record(folder)
                    record["record_token"] = "replacement"
                    save_record(folder, record)
            finally:
                release.set()
            assert future.result(timeout=5).status_code == 409


def test_paused_thumbnail_cannot_publish_old_incarnation(tmp_path, monkeypatch):
    from raw_studio import thumbnails

    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    arrived, release = Event(), Event()
    seen = []

    def render(path, record):
        seen.append(record.get("record_token"))
        if len(seen) == 1:
            arrived.set()
            assert release.wait(5)
            return b"old incarnation"
        return b"restored incarnation"

    monkeypatch.setattr(thumbnails, "render_thumbnail", render)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(thumbnails.get_thumbnail, folder)
        try:
            assert arrived.wait(5)
            request = removal_request(image)
            assert remove(client, image, request).status_code == 200
            assert (
                client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code
                == 200
            )
        finally:
            release.set()
        assert future.result(timeout=5) == b"restored incarnation"
    assert seen[0] is None and seen[1]
    assert (folder / "thumbnail.cache").read_bytes().endswith(b"restored incarnation")


def test_status_and_listing_remain_responsive_during_payload_sync(tmp_path, monkeypatch):
    from raw_studio import trash

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    arrived, release = Event(), Event()
    real_sync = trash.sync_tree

    def paused(path):
        arrived.set()
        assert release.wait(5)
        real_sync(path)

    monkeypatch.setattr(trash, "sync_tree", paused)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(remove, client, image, request)
        try:
            assert arrived.wait(5)
            assert (
                client.get(f"/api/removed-images/{request['removal_id']}").json()["state"]
                == "pending"
            )
            assert client.get("/api/removed-images").json()["items"][0]["state"] == "pending"
        finally:
            release.set()
        assert future.result(timeout=5).status_code == 200


def test_remove_closes_source_mapping_before_rename(tmp_path, monkeypatch):
    from raw_studio import trash

    client = make_client(tmp_path)
    image = upload(client).json()
    cache = client.app.state.source_cache
    pixels = cache.load(image["id"], tmp_path / image["id"] / "original", False)
    mapping = pixels._mmap
    assert not mapping.closed
    real_rename = trash.rename_noreplace

    def rename(source, destination):
        assert mapping.closed
        return real_rename(source, destination)

    monkeypatch.setattr(trash, "rename_noreplace", rename)
    assert remove(client, image).status_code == 200
    assert mapping.closed
