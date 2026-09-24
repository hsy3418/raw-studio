"""Failure, ownership and source-independent retention regressions."""

import json
from uuid import uuid4

import pytest
from test_api import image_bytes, make_client, upload
from test_recently_removed import hashes, removal_request, remove


@pytest.mark.parametrize("boundary", ["intent_before", "intent_after", "tree_sync"])
def test_pre_move_failure_retains_receipt_and_reports_recovery(tmp_path, monkeypatch, boundary):
    from raw_studio import trash

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    original = hashes(tmp_path / image["id"])
    real_write = client.app.state.trash._write

    def fail(manifest):
        if boundary == "intent_after":
            real_write(manifest)
        raise OSError("injected durability failure")

    with monkeypatch.context() as patch:
        if boundary == "tree_sync":
            patch.setattr(trash, "sync_tree", lambda path: fail({}))
        else:
            patch.setattr(client.app.state.trash, "_write", fail)
        response = remove(client, image, request)
        assert response.status_code == 500
        assert response.json()["detail"]["code"] == "recovery_required"
        status = client.get(f"/api/removed-images/{request['removal_id']}").json()
        assert status["state"] == "recovery_required"
        assert hashes(tmp_path / image["id"]) == original
        assert remove(client, image, request).status_code == 409
    restarted = make_client(tmp_path)
    status = restarted.get(f"/api/removed-images/{request['removal_id']}").json()
    assert status["state"] == ("recovery_required" if boundary == "intent_before" else "failed")


def test_sparse_metadata_roundtrip_changes_only_record_token(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    image["adjustments"] = {"exposure": 1}
    image.pop("review")
    path = tmp_path / image["id"] / "metadata.json"
    path.write_text(json.dumps(image))
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    assert client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code == 200
    restored = json.loads(path.read_text())
    restored.pop("record_token")
    assert restored == image


@pytest.mark.parametrize("linked_state", ["offline", "changed"])
def test_linked_restore_is_metadata_only_preserving_source_identity(
    tmp_path, monkeypatch, linked_state
):
    from raw_studio import app as app_module
    from raw_studio import sources
    from test_folders import register

    root = tmp_path / "originals"
    root.mkdir()
    original = root / "photo.png"
    original.write_bytes(image_bytes())
    client = make_client(tmp_path / "managed")
    registered = register(client, root)
    image = client.post(f"/api/folders/{registered['id']}/open", json={"path": "photo.png"}).json()
    if linked_state == "offline":
        root.rename(tmp_path / "offline")
        original = tmp_path / "offline" / "photo.png"
    else:
        original.write_bytes(image_bytes(color=(180, 30, 20)))
    before = original.read_bytes()
    request = removal_request(image)

    def forbidden(*args, **kwargs):
        raise AssertionError("Trash must not access external source context")

    with monkeypatch.context() as patch:
        patch.setattr(app_module, "source_context", forbidden)
        patch.setattr(sources, "source_context", forbidden)
        assert remove(client, image, request).status_code == 200
        assert (
            client.get("/api/removed-images").json()["items"][0]["image"]["source"]
            == image["source"]
        )
        assert (
            client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code == 200
        )
    restored = client.get(f"/api/images/{image['id']}").json()
    assert restored["source"] == image["source"]
    assert restored["record_token"] != image["source"]["generation"]
    assert original.read_bytes() == before
    assert client.post(f"/api/images/{image['id']}/preview", json={}).status_code >= 400


def test_receipt_capacity_rejects_never_evicts_even_deleted(tmp_path, monkeypatch):
    from raw_studio import trash

    monkeypatch.setattr(trash, "MAX_RECEIPTS", 1)
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    assert client.delete(f"/api/removed-images/{request['removal_id']}").status_code == 204
    second = upload(client).json()
    response = remove(client, second)
    assert response.status_code == 507
    assert response.json()["detail"]["code"] == "receipt_capacity"
    assert (tmp_path / second["id"]).is_dir()
    assert client.get(f"/api/removed-images/{request['removal_id']}").json()["state"] == "deleted"


@pytest.mark.parametrize("field", ["removal_id", "expected_generation", "expected_record_token"])
def test_remove_requires_all_frozen_identity_fields(tmp_path, field):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    del request[field]
    assert remove(client, image, request).status_code == 422
    assert (tmp_path / image["id"]).is_dir()


@pytest.mark.parametrize("location", ["active", "metadata", "trash_root", "payload"])
def test_symlink_namespaces_never_touch_external_payload(tmp_path, location):
    client = make_client(tmp_path / "managed")
    image = upload(client).json()
    storage = tmp_path / "managed"
    folder = storage / image["id"]
    external = tmp_path / "external"
    external.mkdir()
    (external / "sentinel").write_bytes(b"not app owned")
    request = removal_request(image)
    if location == "active":
        folder.rename(external / "original-folder")
        folder.symlink_to(external, target_is_directory=True)
    elif location == "metadata":
        (folder / "metadata.json").rename(external / "metadata.json")
        (folder / "metadata.json").symlink_to(external / "metadata.json")
    elif location == "trash_root":
        (storage / ".trash").symlink_to(external, target_is_directory=True)
    else:
        assert remove(client, image, request).status_code == 200
        payload = storage / ".trash" / request["removal_id"] / "record"
        payload.rename(external / "original-folder")
        payload.symlink_to(external, target_is_directory=True)
    before = hashes(external)
    response = (
        client.delete(f"/api/removed-images/{request['removal_id']}")
        if location == "payload"
        else remove(client, image, request)
    )
    assert response.status_code >= 400
    assert hashes(external) == before


def test_replaced_payload_directory_is_not_owned_for_purge(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    payload = tmp_path / ".trash" / request["removal_id"] / "record"
    payload.rename(tmp_path / "retained-original")
    payload.mkdir()
    (payload / "sentinel").write_bytes(b"unknown replacement")
    response = client.delete(f"/api/removed-images/{request['removal_id']}")
    assert response.status_code >= 400
    assert (payload / "sentinel").read_bytes() == b"unknown replacement"


@pytest.mark.parametrize(
    "damage",
    [
        "invalid_json",
        "wrong_image",
        "malformed_image",
        "wrong_request",
        "wrong_inode",
        "terminal_with_payload",
        "oversized",
    ],
)
def test_invalid_manifest_stays_visible_and_never_mutates_payload(tmp_path, damage):
    from raw_studio.trash import MAX_MANIFEST_BYTES

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    parent = tmp_path / ".trash" / request["removal_id"]
    before = hashes(parent / "record")
    path = parent / "manifest.json"
    manifest = json.loads(path.read_text())
    if damage == "invalid_json":
        path.write_text("{")
    elif damage == "oversized":
        path.write_bytes(b" " * (MAX_MANIFEST_BYTES + 1))
    else:
        if damage == "wrong_image":
            manifest["image_id"] = str(uuid4())
        elif damage == "malformed_image":
            manifest["image"] = []
        elif damage == "wrong_request":
            manifest["request"]["removal_id"] = str(uuid4())
        elif damage == "wrong_inode":
            manifest["directory_identity"][1] += 1
        else:
            manifest["state"] = "deleted"
        path.write_text(json.dumps(manifest))
    client = make_client(tmp_path)
    listing = client.get("/api/removed-images").json()
    assert listing["total"] == 1
    assert listing["items"][0]["state"] == "recovery_required"
    assert client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code == 409
    assert client.delete(f"/api/removed-images/{request['removal_id']}").status_code == 409
    assert hashes(parent / "record") == before


def test_trash_errors_are_no_store_even_validation_and_security(tmp_path):
    client = make_client(tmp_path)
    for response in [
        client.get("/api/removed-images?limit=201"),
        client.get("/api/removed-images/not-a-uuid"),
        client.delete(
            f"/api/removed-images/{uuid4()}", headers={"Origin": "https://invalid.example"}
        ),
    ]:
        assert response.status_code >= 400
        assert response.headers.get("cache-control") == "no-store"


def test_receipt_metadata_admission_has_conservative_aggregate_bound():
    from raw_studio.trash import MAX_MANIFEST_BYTES, MAX_RECEIPTS

    assert MAX_RECEIPTS * MAX_MANIFEST_BYTES <= 128 * 1024**2


def test_missing_restore_metadata_stays_visible_as_recovery_required(tmp_path):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    payload = tmp_path / ".trash" / request["removal_id"] / "record"
    (payload / "metadata.json").unlink()
    url = f"/api/removed-images/{request['removal_id']}"
    response = client.post(url + "/restore")
    assert response.status_code >= 400
    assert client.get(url).json()["state"] == "recovery_required"
    assert not (tmp_path / image["id"]).exists()
    assert (payload / "original").exists()
