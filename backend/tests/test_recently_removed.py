"""Recoverable managed-record storage: real temporary disk, no source rewriting."""

import hashlib
from uuid import uuid4

import pytest
from test_api import make_client, upload


def removal_request(image, removal_id=None):
    return {
        "removal_id": removal_id or str(uuid4()),
        "expected_generation": (image.get("source") or {}).get("generation", ""),
        "expected_record_token": image.get("record_token")
        or (image.get("source") or {}).get("generation")
        or image["id"],
    }


def remove(client, image, request=None):
    return client.post(f"/api/images/{image['id']}/remove", json=request or removal_request(image))


def hashes(folder):
    return {
        str(p.relative_to(folder)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in folder.rglob("*")
        if p.is_file()
    }


def test_remove_retains_complete_managed_record_and_idempotent_receipt(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    before = hashes(folder)
    request = removal_request(image)
    response = remove(client, image, request)
    assert response.status_code == 200, response.text
    status = response.json()
    assert status["state"] == "removed"
    assert status["image_id"] == image["id"]
    assert status["removal_id"] == request["removal_id"]
    payload = tmp_path / ".trash" / request["removal_id"] / "record"
    assert hashes(payload) == before
    assert not folder.exists()
    assert client.get("/api/images").json() == []
    assert remove(client, image, request).json() == status
    listing = client.get("/api/removed-images")
    assert listing.headers["cache-control"] == "no-store"
    assert listing.json()["items"] == [status["entry"]]
    assert listing.json()["total"] == 1
    assert listing.json()["managed_bytes"] == sum(
        p.stat().st_size for p in payload.rglob("*") if p.is_file()
    )
    assert client.get(f"/api/removed-images/{request['removal_id']}").json() == status


@pytest.mark.parametrize("kind", ["original", "hdr", "focus", "noise"])
def test_restore_preserves_record_and_bytes_with_fresh_token(tmp_path, kind):
    from raw_studio.storage import load_record, save_record

    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    image["kind"] = kind
    image["adjustments"]["exposure"] = 1.25
    image["review"] = {"rating": 4, "flag": "picked"}
    image["provenance"] = {"source_ids": [str(uuid4())], "mode": kind}
    save_record(folder, image)
    if kind != "original":
        import numpy as np
        import tifffile

        tifffile.imwrite(
            folder / "master.tif", np.ones((8, 12, 3), dtype="float32"), photometric="rgb"
        )
    before = hashes(folder)
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    response = client.post(f"/api/removed-images/{request['removal_id']}/restore")
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "restored"
    restored = load_record(folder, hydrate_adjustments=False)
    assert restored.pop("record_token") != request["expected_record_token"]
    assert restored == image
    after = hashes(folder)
    assert {k: v for k, v in before.items() if k != "metadata.json"} == {
        k: v for k, v in after.items() if k != "metadata.json"
    }
    assert client.get("/api/removed-images").json()["total"] == 0
    assert remove(client, image, request).json()["state"] == "restored"
    assert folder.is_dir()


@pytest.mark.parametrize("occupied", ["directory", "symlink"])
def test_restore_never_overwrites_destination(tmp_path, occupied):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    folder = tmp_path / image["id"]
    if occupied == "directory":
        folder.mkdir()
    else:
        folder.symlink_to(tmp_path / "nonexistent")
    response = client.post(f"/api/removed-images/{request['removal_id']}/restore")
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "destination_exists"
    assert folder.is_symlink() if occupied == "symlink" else folder.is_dir()
    assert (tmp_path / ".trash" / request["removal_id"] / "record" / "original").is_file()


def test_restart_recovers_retained_record_and_terminal_receipt(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    client = make_client(tmp_path)
    status_url = f"/api/removed-images/{request['removal_id']}"
    assert client.get(status_url).json()["state"] == "removed"
    assert client.post(status_url + "/restore").status_code == 200
    client = make_client(tmp_path)
    assert remove(client, image, request).json()["state"] == "restored"
    assert (tmp_path / image["id"]).is_dir()


@pytest.mark.parametrize("operation", ["remove", "restore"])
@pytest.mark.parametrize(
    "boundary",
    ["before_rename", "after_rename", "source_sync", "destination_sync", "final_receipt"],
)
def test_move_failure_reconciles_from_real_namespace_on_restart(
    tmp_path, monkeypatch, operation, boundary
):
    from raw_studio import trash as module

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    folder = tmp_path / image["id"]
    parent = tmp_path / ".trash" / request["removal_id"]
    payload = parent / "record"
    original_hash = hashes(folder)["original"]
    url = f"/api/removed-images/{request['removal_id']}"
    if operation == "restore":
        assert remove(client, image, request).status_code == 200
    real_rename = module.rename_noreplace
    real_sync = module.sync_directory
    real_write = client.app.state.trash._write
    moved = False

    def rename(source, destination):
        nonlocal moved
        if boundary == "before_rename":
            raise OSError("before rename")
        real_rename(source, destination)
        moved = True
        if boundary == "after_rename":
            raise OSError("after rename")

    def sync(path):
        target = (
            (tmp_path if operation == "remove" else parent)
            if boundary == "source_sync"
            else (parent if operation == "remove" else tmp_path)
        )
        if moved and boundary in {"source_sync", "destination_sync"} and path == target:
            raise OSError("directory durability unknown")
        return real_sync(path)

    def write(manifest):
        if moved and boundary == "final_receipt":
            raise OSError("receipt failed")
        return real_write(manifest)

    with monkeypatch.context() as patch:
        patch.setattr(module, "rename_noreplace", rename)
        patch.setattr(module, "sync_directory", sync)
        patch.setattr(client.app.state.trash, "_write", write)
        response = (
            remove(client, image, request)
            if operation == "remove"
            else client.post(url + "/restore")
        )
        assert response.status_code >= 400, response.text
        observed = client.get(url).json()
        assert observed["state"] in {"pending", "recovery_required"}
        assert payload.exists() != folder.exists()
    client = make_client(tmp_path)
    state = client.get(url).json()["state"]
    expected = (
        ("failed" if boundary == "before_rename" else "removed")
        if operation == "remove"
        else ("removed" if boundary == "before_rename" else "restored")
    )
    assert state == expected
    assert hashes(payload if payload.exists() else folder)["original"] == original_hash
    if state == "failed":
        assert remove(client, image, request).status_code >= 400


def test_clean_start_and_unknown_lookup_are_lazy_and_ambiguous(tmp_path):
    storage = tmp_path / "absent"
    client = make_client(storage)
    assert not storage.exists()
    assert client.get("/api/removed-images").json() == {
        "items": [], "total": 0, "managed_bytes": 0,
        "receipt_count": 0, "receipt_limit": 1024, "accounting_complete": True,
    }
    response = client.get(f"/api/removed-images/{uuid4()}")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "operation_unknown"
    assert "may still arrive" in response.json()["detail"]["message"]
    assert not storage.exists()
