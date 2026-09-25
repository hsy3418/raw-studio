"""Explicit purge and retained master accounting."""

import shutil

import pytest
from test_api import make_client, upload
from test_recently_removed import hashes, removal_request, remove


def test_purge_keeps_deleted_receipt_and_does_not_touch_active_copy(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    second = upload(client).json()
    second_hashes = hashes(tmp_path / second["id"])
    url = f"/api/removed-images/{request['removal_id']}"
    response = client.delete(url)
    assert response.status_code == 204, response.text
    assert not (tmp_path / ".trash" / request["removal_id"] / "record").exists()
    client = make_client(tmp_path)
    assert client.get(url).json()["state"] == "deleted"
    assert client.delete(url).status_code == 204
    assert client.post(url + "/restore").status_code == 409
    assert remove(client, image, request).json()["state"] == "deleted"
    assert hashes(tmp_path / second["id"]) == second_hashes


@pytest.mark.parametrize("boundary", ["intent", "partial", "after_delete", "sync", "receipt"])
def test_purge_failures_never_offer_partial_restore(tmp_path, monkeypatch, boundary):
    from raw_studio import trash as module

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    parent = tmp_path / ".trash" / request["removal_id"]
    payload = parent / "record"
    url = f"/api/removed-images/{request['removal_id']}"
    real_delete = shutil.rmtree
    real_write = client.app.state.trash._write
    real_sync = module.sync_directory
    deleted = False

    def delete(path):
        nonlocal deleted
        if boundary == "partial":
            (path / "metadata.json").unlink()
            raise OSError("partial purge")
        real_delete(path)
        deleted = True
        if boundary == "after_delete":
            raise OSError("post-delete failure")

    def write(manifest):
        if boundary == "intent" or (deleted and boundary == "receipt"):
            raise OSError("manifest failure")
        return real_write(manifest)

    def sync(path):
        if deleted and boundary == "sync" and path == parent:
            raise OSError("directory sync failed")
        return real_sync(path)

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "rmtree", delete)
        patch.setattr(module, "sync_directory", sync)
        patch.setattr(client.app.state.trash, "_write", write)
        response = client.delete(url)
        assert response.status_code >= 400, response.text
        status = client.get(url).json()
        assert status["state"] in {"delete_failed", "recovery_required"}
        assert client.post(url + "/restore").status_code == 409
        if boundary == "partial":
            assert status["entry"]["managed_bytes"] == sum(
                p.stat().st_size for p in payload.iterdir()
            )
    client = make_client(tmp_path)
    state = client.get(url).json()["state"]
    if boundary == "intent":
        assert state == "removed"
    elif boundary == "partial":
        assert state == "delete_failed"
        assert client.post(url + "/restore").status_code == 409
    else:
        assert state == "deleted"
    assert client.delete(url).status_code == 204


@pytest.mark.parametrize("manager_name", ["hdr_jobs", "focus_jobs", "noise_jobs"])
def test_retained_master_cannot_bypass_shared_stack_quota(tmp_path, monkeypatch, manager_name):
    from fastapi import HTTPException
    from raw_studio import hdr_jobs
    from raw_studio.models import FocusRequest, HDRRequest, NoiseRequest
    from test_hdr_api import bracket

    client = make_client(tmp_path)
    source_request = bracket(client)
    retained = upload(client).json()
    master = tmp_path / retained["id"] / "master.tif"
    master.write_bytes(b"quota retained master" * 100)
    size = master.stat().st_size
    request = removal_request(retained)
    assert remove(client, retained, request).status_code == 200
    # Budget would allow this tiny new master only if trash were wrongly ignored.
    monkeypatch.setattr(hdr_jobs, "MAX_HDR_LIBRARY_BYTES", 96 * 48 * 12 + size - 1)
    if manager_name == "hdr_jobs":
        job_request = HDRRequest(**source_request)
    else:
        klass = FocusRequest if manager_name == "focus_jobs" else NoiseRequest
        job_request = klass(
            image_ids=source_request["image_ids"],
            reference_id=source_request["reference_id"],
            align=False,
        )
    manager = getattr(client.app.state, manager_name)
    with pytest.raises(HTTPException) as caught:
        manager.start(job_request)
    assert caught.value.status_code == 413
    from raw_studio.storage import master_library_bytes

    assert master_library_bytes(tmp_path) == size
    assert client.delete(f"/api/removed-images/{request['removal_id']}").status_code == 204
    assert master_library_bytes(tmp_path) == 0
