"""Inject both sides of every real fsync call in each transition."""

import os

import pytest
from test_api import make_client, upload
from test_recently_removed import hashes, removal_request, remove


@pytest.mark.parametrize("operation", ["remove", "restore", "purge"])
@pytest.mark.parametrize("side", ["before", "after"])
def test_each_fsync_boundary_is_non_success_until_reconciled(
    tmp_path, monkeypatch, operation, side
):
    def prepare(storage):
        client = make_client(storage)
        image = upload(client).json()
        request = removal_request(image)
        if operation != "remove":
            assert remove(client, image, request).status_code == 200
        return client, image, request

    def action(client, image, request):
        url = f"/api/removed-images/{request['removal_id']}"
        if operation == "remove":
            return remove(client, image, request)
        if operation == "restore":
            return client.post(url + "/restore")
        return client.delete(url)

    real_sync = os.fsync
    calls = []

    def count(fd):
        calls.append(fd)
        real_sync(fd)

    client, image, request = prepare(tmp_path / "count")
    with monkeypatch.context() as patch:
        patch.setattr(os, "fsync", count)
        assert action(client, image, request).status_code in {200, 204}
    assert calls
    for fail_at in range(1, len(calls) + 1):
        storage = tmp_path / str(fail_at)
        client, image, request = prepare(storage)
        seen = 0
        source = storage / image["id"]
        payload = storage / ".trash" / request["removal_id"] / "record"
        digest = hashes(source if source.exists() else payload)["original"]

        def fail(fd, fail_at=fail_at):
            nonlocal seen
            seen += 1
            if side == "after" or seen != fail_at:
                real_sync(fd)
            if seen == fail_at:
                raise OSError("injected fsync failure")

        with monkeypatch.context() as patch:
            patch.setattr(os, "fsync", fail)
            response = action(client, image, request)
            assert response.status_code >= 400, (operation, side, fail_at, response.text)
        restarted = make_client(storage)
        if operation in {"remove", "restore"}:
            assert source.exists() != payload.exists(), (operation, side, fail_at)
            assert hashes(source if source.exists() else payload)["original"] == digest
        status = restarted.get(f"/api/removed-images/{request['removal_id']}")
        if status.status_code == 404:
            assert operation == "remove" and source.exists()
            assert status.json()["detail"]["code"] == "operation_unknown"
        elif status.json()["state"] == "deleted":
            assert not payload.exists()
        elif operation == "purge" and payload.exists():
            assert status.json()["state"] in {"removed", "delete_failed"}


def test_restore_destination_appearing_at_kernel_boundary_is_not_replaced(tmp_path, monkeypatch):
    from raw_studio import trash

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    real_rename = trash.rename_noreplace

    def race(source, destination):
        destination.mkdir()
        (destination / "sentinel").write_bytes(b"new owner")
        real_rename(source, destination)

    monkeypatch.setattr(trash, "rename_noreplace", race)
    response = client.post(f"/api/removed-images/{request['removal_id']}/restore")
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "destination_exists"
    assert (tmp_path / image["id"] / "sentinel").read_bytes() == b"new owner"
    assert (tmp_path / ".trash" / request["removal_id"] / "record" / "original").exists()
