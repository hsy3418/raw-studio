"""Review regressions: real namespace safety and bounded recovery."""

import copy
import errno
import json
import os
from pathlib import Path
from uuid import uuid4

import pytest
from raw_studio import trash
from test_api import make_client, upload
from test_recently_removed import removal_request, remove


@pytest.mark.parametrize("name", ["metadata.tmp", "metadata.json"])
def test_restore_never_truncates_external_hardlink(tmp_path, name):
    storage = tmp_path / "managed"
    client = make_client(storage)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    payload = storage / ".trash" / request["removal_id"] / "record"
    external = tmp_path / "outside-sentinel"
    if name == "metadata.json":
        os.link(payload / name, external)
    else:
        external.write_bytes(b"external bytes must never be truncated")
        os.link(external, payload / name)
    before = external.read_bytes()
    response = client.post(f"/api/removed-images/{request['removal_id']}/restore")
    assert external.read_bytes() == before
    assert response.status_code == 200, response.text
    if name == "metadata.tmp":
        assert (storage / image["id"] / name).read_bytes() == before


@pytest.mark.parametrize("operation", ["read", "manifest", "restore_metadata"])
@pytest.mark.parametrize("partial", [False, True])
def test_fdopen_constructor_failure_closes_raw_fd(tmp_path, monkeypatch, operation, partial):
    store = trash.TrashStore(tmp_path)
    removal_id = str(uuid4())
    parent = store.root / removal_id
    parent.mkdir(parents=True)
    path = parent / "manifest.json"
    path.write_text("{}")
    opened = []
    wrappers = []
    real_fdopen = os.fdopen

    def fail(fd, *args, **kwargs):
        opened.append(fd)
        if partial:
            # Retain the partially constructed wrapper: cleanup must not rely
            # on its destructor or permit it to close a later reused fd.
            wrappers.append(real_fdopen(fd, *args, **kwargs))
        raise OSError("constructor failed")

    with monkeypatch.context() as patch:
        patch.setattr(os, "fdopen", fail)
        with pytest.raises(OSError, match="constructor failed"):
            if operation == "read":
                trash.read_json(path)
            elif operation == "manifest":
                store._write({"removal_id": removal_id})
            else:
                trash.write_json(parent / "metadata.json", {})
    try:
        assert len(opened) == 1
        with pytest.raises(OSError) as error:
            os.fstat(opened[0])
        assert error.value.errno == errno.EBADF
        assert list(parent.iterdir()) == [path]
    finally:
        for wrapper in wrappers:
            try:
                wrapper.close()
            except OSError:
                pass
        try:
            os.close(opened[0])
        except OSError:
            pass


@pytest.mark.parametrize("valid_names", [True, False])
def test_recovery_overflow_bounds_directory_and_json_reads(tmp_path, monkeypatch, valid_names):
    from fastapi import HTTPException
    from raw_studio.trash_models import RemoveRequest

    monkeypatch.setattr(trash, "MAX_RECEIPTS", 3)
    root = tmp_path / ".trash"
    root.mkdir()
    for index in range(12):
        parent = root / (str(uuid4()) if valid_names else f"unknown-{index}")
        parent.mkdir()
        (parent / "manifest.json").write_text("{}")
    before = {p.name: (p / "manifest.json").read_bytes() for p in root.iterdir()}
    scans, reads = [], []
    real_scan, real_read = os.scandir, trash.read_json

    class CountedScan:
        def __enter__(self):
            self.iterator = real_scan(root)
            return self

        def __exit__(self, *args):
            self.iterator.close()

        def __iter__(self):
            return self

        def __next__(self):
            entry = next(self.iterator)
            scans.append(entry.name)
            return entry

    def scan(path):
        return CountedScan() if os.fspath(path) == str(root) else real_scan(path)

    def read(path):
        reads.append(path)
        return real_read(path)

    store = trash.TrashStore(tmp_path)
    with monkeypatch.context() as patch:
        patch.setattr(os, "scandir", scan)
        patch.setattr(trash, "read_json", read)
        store.recover()
    assert len(scans) == 4
    assert len(reads) <= 3
    assert len(store.records) <= 3
    request = RemoveRequest.model_validate(removal_request({"id": str(uuid4())}))
    for action in [
        store.list,
        lambda: store.remove(str(uuid4()), request, lambda: pytest.fail("pre-admission")),
        lambda: store.restore(str(uuid4()), lambda: pytest.fail("overflow move")),
        lambda: store.purge(str(uuid4())),
    ]:
        with pytest.raises(HTTPException) as error:
            action()
        assert error.value.status_code == 503
        assert error.value.detail["code"] == "recovery_overflow"
    assert {p.name: (p / "manifest.json").read_bytes() for p in root.iterdir()} == before


def test_listing_copies_only_requested_page(tmp_path, monkeypatch):
    store = trash.TrashStore(tmp_path)
    for index in range(8):
        rid = str(uuid4())
        store.records[rid] = {
            "removal_id": rid, "image_id": str(uuid4()), "state": "removed",
            "image": {"id": str(uuid4())}, "removed_at": str(index), "managed_bytes": 1,
        }
    real_copy = copy.deepcopy
    copied_images = []

    def counted(value, *args, **kwargs):
        if isinstance(value, dict) and "image" in value:
            copied_images.append(value["image"])
        return real_copy(value, *args, **kwargs)

    monkeypatch.setattr(copy, "deepcopy", counted)
    page = store.list(offset=3, limit=2)
    assert len(copied_images) == 2
    assert len(page["items"]) == 2
    page["items"][0]["image"]["id"] = "caller-mutated"
    assert all(m["image"]["id"] != "caller-mutated" for m in store.records.values())


@pytest.mark.parametrize("depth", [100, 2000, 20000])
def test_deep_manifest_startup_is_diagnostic_not_recursive_crash(tmp_path, depth):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    path = tmp_path / ".trash" / request["removal_id"] / "manifest.json"
    text = path.read_text()
    nested = '[' * depth + '0' + ']' * depth
    damaged = text[:-1] + ', "deep": ' + nested + '}'
    assert len(damaged) < trash.MAX_MANIFEST_BYTES
    path.write_text(damaged)
    restarted = make_client(tmp_path)
    status = restarted.get(f"/api/removed-images/{request['removal_id']}")
    assert status.status_code == 200
    assert status.json()["state"] == "recovery_required"
    assert path.read_text() == damaged
    assert (path.parent / "record" / "original").is_file()


def test_unknown_size_is_nullable_and_aggregate_incomplete(tmp_path):
    from raw_studio.trash_models import RemovedListing

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    parent = tmp_path / ".trash" / request["removal_id"]
    (parent / "manifest.json").write_text("{")
    restarted = make_client(tmp_path)
    listing = restarted.get("/api/removed-images").json()
    assert listing["items"][0]["managed_bytes"] is None
    assert listing["managed_bytes"] == 0  # Sum of known bytes only, not a total claim.
    assert listing["accounting_complete"] is False
    assert listing["receipt_count"] == 1
    assert listing["receipt_limit"] == 1024
    RemovedListing.model_validate(listing)


@pytest.mark.parametrize("terminal", ["restore", "purge"])
def test_terminal_receipts_consume_lifetime_budget(tmp_path, monkeypatch, terminal):
    monkeypatch.setattr(trash, "MAX_RECEIPTS", 1)
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    url = f"/api/removed-images/{request['removal_id']}"
    if terminal == "restore":
        assert client.post(url + "/restore").status_code == 200
    else:
        assert client.delete(url).status_code == 204
    client = make_client(tmp_path)
    listing = client.get("/api/removed-images").json()
    assert listing == {
        "items": [], "total": 0, "managed_bytes": 0,
        "receipt_count": 1, "receipt_limit": 1, "accounting_complete": True,
    }
    next_image = upload(client).json()
    before = set((tmp_path / ".trash").iterdir())
    rejected = remove(client, next_image)
    assert rejected.status_code == 507
    assert rejected.json()["detail"]["code"] == "receipt_capacity"
    assert (tmp_path / next_image["id"]).is_dir()
    assert set((tmp_path / ".trash").iterdir()) == before


@pytest.mark.parametrize("operation", ["remove", "restore", "purge"])
@pytest.mark.parametrize("moved", [False, True])
def test_explicit_live_reconcile_repairs_only_bookkeeping(tmp_path, monkeypatch, operation, moved):
    from raw_studio.app import HEAVY_LOCK
    from raw_studio.storage import image_lock

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    store = client.app.state.trash
    url = f"/api/removed-images/{request['removal_id']}"
    if operation != "remove":
        assert remove(client, image, request).status_code == 200
    original_move = trash.rename_noreplace
    original_delete = trash.shutil.rmtree

    def fail_move(*args):
        if moved:
            original_move(*args)
        raise OSError("transient move acknowledgement failure")

    def fail_delete(*args):
        if moved:
            original_delete(*args)
        raise OSError("transient delete acknowledgement failure")

    with monkeypatch.context() as patch:
        if operation == "purge":
            patch.setattr(trash.shutil, "rmtree", fail_delete)
        else:
            patch.setattr(trash, "rename_noreplace", fail_move)
        response = (
            remove(client, image, request) if operation == "remove" else
            client.post(url + "/restore") if operation == "restore" else client.delete(url)
        )
    assert response.status_code == 500
    before = {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    pending = client.get(url).json()
    assert {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()} == before
    real_reconcile = store._reconcile
    checked_locks = []

    def check_locks(manifest):
        assert HEAVY_LOCK.locked()
        assert store.mutation_lock.locked()
        assert image_lock(tmp_path / image["id"]).locked()
        checked_locks.append(True)
        return real_reconcile(manifest)

    def forbidden(*args, **kwargs):
        pytest.fail("Reconciliation must never move or delete a payload")

    with monkeypatch.context() as patch:
        patch.setattr(store, "_reconcile", check_locks)
        patch.setattr(trash, "rename_noreplace", forbidden)
        patch.setattr(trash.shutil, "rmtree", forbidden)
        repaired = client.post(url + "/reconcile")
    assert repaired.status_code == 200, repaired.text
    assert repaired.headers["cache-control"] == "no-store"
    assert checked_locks == [True]
    expected = {
        "remove": "removed" if moved else "failed",
        "restore": "restored" if moved else "removed",
        "purge": "deleted" if moved else "delete_failed",
    }[operation]
    assert repaired.json()["state"] == expected
    assert client.get(url).json() == repaired.json()
    assert pending["state"] in {"recovery_required", "delete_failed"}
    payload = tmp_path / ".trash" / request["removal_id"] / "record"
    assert payload.exists() == (expected in {"removed", "delete_failed"})
    for name, data in before.items():
        if not name.endswith("manifest.json"):
            assert Path(name).read_bytes() == data


def test_unknown_ownership_reconcile_has_operator_guidance_without_writes(tmp_path):
    rid = str(uuid4())
    parent = tmp_path / ".trash" / rid
    parent.mkdir(parents=True)
    path = parent / "manifest.json"
    path.write_text("{")
    client = make_client(tmp_path)
    response = client.post(f"/api/removed-images/{rid}/reconcile")
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "recovery_required"
    assert "operator" in response.json()["detail"]["message"].lower()
    assert path.read_text() == "{"
    assert client.get(f"/api/removed-images/{rid}").json()["state"] == "recovery_required"


@pytest.mark.parametrize("field,value", [
    ("image_id", 123), ("version", True), ("removed_at", []),
    ("managed_bytes", -1), ("managed_bytes", "0"), ("intent", []),
    ("intent", "restore"), ("state", "pending"),
])
def test_corrupt_manifest_fields_fail_closed_with_operator_guidance(tmp_path, field, value):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    parent = tmp_path / ".trash" / request["removal_id"]
    path = parent / "manifest.json"
    manifest = json.loads(path.read_text())
    manifest[field] = value
    path.write_text(json.dumps(manifest))
    before = {str(p): p.read_bytes() for p in parent.rglob("*") if p.is_file()}
    client = make_client(tmp_path)
    listing = client.get("/api/removed-images").json()
    assert listing["items"][0]["state"] == "recovery_required"
    assert listing["items"][0]["managed_bytes"] is None
    response = client.post(f"/api/removed-images/{request['removal_id']}/reconcile")
    assert response.status_code == 409
    assert "operator" in response.json()["detail"]["message"].lower()
    assert {str(p): p.read_bytes() for p in parent.rglob("*") if p.is_file()} == before


def test_reconcile_retries_startup_final_receipt_sync_failure(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    real_sync = trash.sync_directory
    parent = tmp_path / ".trash" / request["removal_id"]

    def fail(path):
        if path == parent:
            raise OSError("temporary parent fsync failure")
        real_sync(path)

    with monkeypatch.context() as patch:
        patch.setattr(trash, "sync_directory", fail)
        client = make_client(tmp_path)
    url = f"/api/removed-images/{request['removal_id']}"
    assert client.get(url).json()["state"] == "recovery_required"
    result = client.post(url + "/reconcile")
    assert result.status_code == 200
    assert result.json()["state"] == "removed"
    assert client.get(url).json()["state"] == "removed"


def test_nonobject_restore_metadata_is_diagnostic_on_restart(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    real_move = trash.rename_noreplace

    def fail(*args):
        real_move(*args)
        raise OSError("postrename failure")

    url = f"/api/removed-images/{request['removal_id']}"
    with monkeypatch.context() as patch:
        patch.setattr(trash, "rename_noreplace", fail)
        assert client.post(url + "/restore").status_code == 500
    metadata = tmp_path / image["id"] / "metadata.json"
    metadata.write_text("[]")
    client = make_client(tmp_path)
    assert client.get(url).json()["state"] == "recovery_required"
    result = client.post(url + "/reconcile")
    assert result.status_code == 409
    assert "operator" in result.json()["detail"]["message"].lower()
    assert metadata.read_text() == "[]"


@pytest.mark.parametrize("value", ["NaN", "1e9999"])
def test_nonfinite_manifest_is_diagnostic_not_response_crash(tmp_path, value):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    path = tmp_path / ".trash" / request["removal_id"] / "manifest.json"
    manifest = json.loads(path.read_text())
    manifest["image"]["bad"] = "REPLACE_WITH_NONFINITE"
    path.write_text(json.dumps(manifest).replace('"REPLACE_WITH_NONFINITE"', value))
    client = make_client(tmp_path)
    response = client.get("/api/removed-images")
    assert response.status_code == 200
    assert response.json()["items"][0]["state"] == "recovery_required"
    assert response.json()["accounting_complete"] is False


def test_overflow_api_never_returns_partial_listing_or_admits_remove(tmp_path, monkeypatch):
    root = tmp_path / ".trash"
    for _ in range(2):
        parent = root / str(uuid4())
        parent.mkdir(parents=True)
        (parent / "manifest.json").write_text("{}")
    monkeypatch.setattr(trash, "MAX_RECEIPTS", 1)
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    for response in [
        client.get("/api/removed-images"), remove(client, image, request),
        client.get(f"/api/removed-images/{request['removal_id']}"),
        client.post(f"/api/removed-images/{request['removal_id']}/reconcile"),
    ]:
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "recovery_overflow"
        assert response.headers["cache-control"] == "no-store"
    assert not (root / request["removal_id"]).exists()
    assert (tmp_path / image["id"]).is_dir()
    assert len(list(root.iterdir())) == 2


def test_reconcile_restores_byte_accounting_after_transient_startup_failure(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    real_move = trash.rename_noreplace

    def after_move(*args):
        real_move(*args)
        raise OSError("lost move acknowledgement")

    with monkeypatch.context() as patch:
        patch.setattr(trash, "rename_noreplace", after_move)
        assert remove(client, image, request).status_code == 500
    parent = tmp_path / ".trash" / request["removal_id"]
    real_sync = trash.sync_directory

    def fail_sync(path):
        if path == parent:
            raise OSError("temporarily unavailable")
        real_sync(path)

    with monkeypatch.context() as patch:
        patch.setattr(trash, "sync_directory", fail_sync)
        client = make_client(tmp_path)
    assert client.get("/api/removed-images").json()["accounting_complete"] is False
    response = client.post(f"/api/removed-images/{request['removal_id']}/reconcile")
    assert response.status_code == 200
    assert response.json()["state"] == "removed"
    expected_bytes = sum(p.stat().st_size for p in (parent / "record").rglob("*") if p.is_file())
    assert response.json()["entry"]["managed_bytes"] == expected_bytes
    assert client.get("/api/removed-images").json()["accounting_complete"] is True


def test_live_reconcile_waits_for_initial_trash_root_sync(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    root = tmp_path / ".trash"
    parent = root / request["removal_id"]
    source = tmp_path / image["id"]
    before = {p.name: p.read_bytes() for p in source.iterdir() if p.is_file()}
    url = f"/api/removed-images/{request['removal_id']}"
    real_sync = trash.sync_directory

    def fail_root_sync(path):
        if Path(path) == root:
            raise OSError("initial operation directory is not durable")
        real_sync(path)

    with monkeypatch.context() as patch:
        patch.setattr(trash, "sync_directory", fail_root_sync)
        response = remove(client, image, request)
        assert response.status_code == 500
        assert response.json()["detail"]["code"] == "recovery_required"
        assert parent.is_dir()
        assert not (parent / "manifest.json").exists()
        assert not (parent / "record").exists()
        # Keep the fault active through repeated live reconciliation attempts.
        for _ in range(2):
            reconciled = client.post(url + "/reconcile")
            assert reconciled.status_code == 409, reconciled.text
            assert reconciled.json()["detail"]["code"] == "recovery_required"
            assert client.get(url).json()["state"] == "recovery_required"
            assert not (parent / "manifest.json").exists()

    reconciled = client.post(url + "/reconcile")
    assert reconciled.status_code == 200, reconciled.text
    assert reconciled.json()["state"] == "failed"
    assert client.get(url).json() == reconciled.json()
    assert json.loads((parent / "manifest.json").read_text())["state"] == "failed"
    assert {p.name: p.read_bytes() for p in source.iterdir() if p.is_file()} == before
    assert not (parent / "record").exists()


@pytest.mark.parametrize("failure", ["rename", "destination_exists", "metadata_sync"])
def test_failed_restore_does_not_claim_stale_retained_bytes(tmp_path, monkeypatch, failure):
    client = make_client(tmp_path)
    image = upload(client).json()
    source = tmp_path / image["id"]
    metadata = source / "metadata.json"
    # Legacy records gain a token on restore, changing retained metadata size.
    record = json.loads(metadata.read_text())
    record.pop("record_token", None)
    metadata.write_text(json.dumps(record))
    request = removal_request(record)
    removed = remove(client, record, request)
    assert removed.status_code == 200, removed.text
    previous_bytes = removed.json()["entry"]["managed_bytes"]
    payload = tmp_path / ".trash" / request["removal_id"] / "record"
    url = f"/api/removed-images/{request['removal_id']}"
    original = (payload / "original").read_bytes()
    real_move = trash.rename_noreplace
    real_sync = trash.sync_directory

    def fail_move(retained, destination):
        if failure == "destination_exists":
            destination.mkdir()
            return real_move(retained, destination)
        raise OSError("restore rename failed after metadata replacement")

    def fail_metadata_sync(path):
        if Path(path) == payload:
            raise OSError("restore metadata replaced but directory sync failed")
        real_sync(path)

    with monkeypatch.context() as patch:
        if failure == "metadata_sync":
            patch.setattr(trash, "sync_directory", fail_metadata_sync)
        else:
            patch.setattr(trash, "rename_noreplace", fail_move)
        response = client.post(url + "/restore")
        assert response.status_code == (409 if failure == "destination_exists" else 500)
        assert json.loads((payload / "metadata.json").read_text())["record_token"]
        assert (payload / "original").read_bytes() == original
        actual_bytes = sum(p.stat().st_size for p in payload.rglob("*") if p.is_file())
        assert actual_bytes > previous_bytes
        status = client.get(url).json()
        assert status["entry"]["managed_bytes"] in {None, actual_bytes}
        listing = client.get("/api/removed-images").json()
        assert listing["items"] == [status["entry"]]
        known_bytes = status["entry"]["managed_bytes"]
        assert listing["managed_bytes"] == (known_bytes or 0)
        assert listing["accounting_complete"] is (known_bytes is not None)

    if failure == "destination_exists":
        source.rmdir()  # Remove only the empty destination created by this test.
    repaired = client.post(url + "/reconcile")
    assert repaired.status_code == 200, repaired.text
    assert repaired.json()["state"] == "removed"
    assert repaired.json()["entry"]["managed_bytes"] == actual_bytes
    listing = client.get("/api/removed-images").json()
    assert listing["managed_bytes"] == actual_bytes
    assert listing["accounting_complete"] is True
