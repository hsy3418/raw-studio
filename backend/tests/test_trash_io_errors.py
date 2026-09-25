"""Unreadable is never equivalent to empty or absent."""

import os

from test_api import make_client, upload
from test_recently_removed import removal_request, remove


def test_unreadable_tree_cannot_be_claimed_durable(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    image = upload(client).json()
    folder = tmp_path / image["id"]
    real_scan = os.scandir

    def scan(path):
        if os.fspath(path) == str(folder):
            raise OSError("I/O failure listing retained files")
        return real_scan(path)

    monkeypatch.setattr(os, "scandir", scan)
    response = remove(client, image)
    assert response.status_code >= 400
    assert folder.is_dir()


def test_unreadable_payload_is_not_reported_as_deleted(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    payload = tmp_path / ".trash" / request["removal_id"] / "record"
    real_stat = os.lstat

    def lstat(path, *args, **kwargs):
        if os.fspath(path) == str(payload):
            raise OSError("I/O failure observing payload")
        return real_stat(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(os, "lstat", lstat)
        response = client.delete(f"/api/removed-images/{request['removal_id']}")
        assert response.status_code >= 400
        assert (
            client.get(f"/api/removed-images/{request['removal_id']}").json()["state"] != "deleted"
        )
    assert (payload / "original").is_file()


def test_unreadable_trash_cannot_be_ignored_for_master_quota(tmp_path, monkeypatch):
    import pytest
    from raw_studio.storage import master_library_bytes

    (tmp_path / ".trash").mkdir()
    real_stat = os.lstat

    def lstat(path, *args, **kwargs):
        if os.fspath(path) == str(tmp_path / ".trash"):
            raise OSError("Offline quota storage")
        return real_stat(path, *args, **kwargs)

    monkeypatch.setattr(os, "lstat", lstat)
    with pytest.raises(OSError):
        master_library_bytes(tmp_path)
