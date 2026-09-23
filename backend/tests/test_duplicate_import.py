"""Exact-byte upload contract; originals/legacy edits must remain untouched."""
import json

import pytest
from test_api import image_bytes, make_client, upload


@pytest.mark.parametrize("policy", [None, "copy", "skip"])
def test_added_contract_same_name_different_bytes(tmp_path, policy):
    client = make_client(tmp_path)
    first = upload(client).json()
    data = image_bytes(color=(12, 34, 56)) if policy == "skip" else image_bytes()
    result = upload(client, data) if policy is None else importing(client, data, policy=policy)
    assert result.status_code == 201
    assert result.headers.get("X-Import-Outcome") == "added"
    assert result.json()["id"] != first["id"]
    assert result.json()["adjustments"]["exposure"] == 0
    assert len(client.get("/api/images").json()) == 2


@pytest.mark.parametrize("policy", ["", "Skip", "unknown", "skip, copy"])
def test_invalid_policy_rejected_before_storage(tmp_path, policy):
    result = importing(make_client(tmp_path), policy=policy)
    assert result.status_code == 422
    assert not list(tmp_path.iterdir())

@pytest.mark.parametrize("damage", ["missing", "original-link", "metadata-link", "folder-link", "invalid-json", "oversize-metadata"])
def test_unsafe_or_unknown_managed_candidate_fails_closed(tmp_path, damage):
    managed = tmp_path / "managed"
    client = make_client(managed)
    first = upload(client).json()
    folder = managed / first["id"]
    original = folder / "original"
    metadata = folder / "metadata.json"
    external = tmp_path / "external"
    if damage == "missing":
        original.unlink()
    elif damage == "original-link":
        original.rename(external)
        original.symlink_to(external)
    elif damage == "metadata-link":
        metadata.rename(external)
        metadata.symlink_to(external)
    elif damage == "folder-link":
        folder.rename(external)
        folder.symlink_to(external, target_is_directory=True)
    elif damage == "invalid-json":
        metadata.write_text("{")
    else:
        metadata.write_text(" " * (256 * 1024 + 1))
    before = {str(p.relative_to(tmp_path)): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    result = importing(client)
    assert result.status_code in {409, 503}, result.text
    assert "duplicate" in result.json()["detail"].lower()
    assert {str(p.relative_to(tmp_path)): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()} == before
    assert len(list(managed.iterdir())) == 1


@pytest.mark.parametrize("limit", ["MAX_ENTRIES", "MAX_CANDIDATES", "MAX_TOTAL_METADATA", "MAX_HASH_BYTES"])
def test_duplicate_work_budgets_fail_explicitly(tmp_path, monkeypatch, limit):
    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    monkeypatch.setattr(imports, limit, 0, raising=False)
    result = importing(client)
    assert result.status_code == 503, result.text
    assert "Duplicate check" in result.json()["detail"]
    assert len(client.get("/api/images").json()) == 1
    assert (tmp_path / first["id"] / "original").read_bytes() == image_bytes()


def test_candidate_parent_substitution_during_hash_rejected(tmp_path, monkeypatch):
    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    folder = tmp_path / first["id"]
    original_pread = imports.os.pread
    moved = tmp_path / "moved"
    def replace_parent(fd, count, offset):
        chunk = original_pread(fd, count, offset)
        if chunk == image_bytes() and not moved.exists():
            folder.rename(moved)
            folder.symlink_to(moved, target_is_directory=True)
        return chunk
    monkeypatch.setattr(imports.os, "pread", replace_parent)
    result = importing(client)
    assert result.status_code == 503, result.text
    assert (moved / "original").read_bytes() == image_bytes()


@pytest.mark.parametrize("state", ["online", "offline", "changed", "missing", "symlink"])
def test_linked_matches_only_validated_current_source(tmp_path, state):
    from test_folders import register
    root = tmp_path / "photos"
    root.mkdir()
    source = root / "a.png"
    source.write_bytes(image_bytes())
    managed = tmp_path / "managed"
    client = make_client(managed)
    registration = register(client, root)
    first = client.post(f"/api/folders/{registration['id']}/open", json={"path": "a.png"}).json()
    metadata = managed / first["id"] / "metadata.json"
    before = metadata.read_bytes()
    if state == "offline":
        root.rename(tmp_path / "offline")
    elif state == "missing":
        source.unlink()
    elif state == "changed":
        source.write_bytes(image_bytes(color=(1, 2, 3)))
    elif state == "symlink":
        external = tmp_path / "external.png"
        source.rename(external)
        source.symlink_to(external)
    result = importing(client, name="renamed.png")
    assert result.status_code == (200 if state == "online" else 201), result.text
    assert (result.json()["id"] == first["id"]) is (state == "online")
    assert metadata.read_bytes() == before


def test_import_rejects_symlink_storage_without_writing(tmp_path):
    actual = tmp_path / "actual"
    actual.mkdir()
    managed = tmp_path / "managed"
    managed.symlink_to(actual, target_is_directory=True)
    result = importing(make_client(managed), policy="copy")
    assert result.status_code in {400, 409, 503}
    assert list(actual.iterdir()) == []


def test_replaced_staging_directory_is_never_written_or_deleted(tmp_path, monkeypatch):
    from raw_studio import app
    managed = tmp_path / "managed"
    external = tmp_path / "external"
    external.mkdir()
    (external / "marker").write_text("keep")
    client = make_client(managed)
    real_decode = app.decode
    def substitute(original, is_raw):
        pixels = real_decode(original, is_raw)
        folder = next(managed.iterdir())
        folder.rename(tmp_path / "owned-moved")
        folder.symlink_to(external, target_is_directory=True)
        return pixels
    monkeypatch.setattr(app, "decode", substitute)
    result = importing(client, policy="copy")
    assert result.status_code in {409, 503}, result.text
    assert [p.name for p in external.iterdir()] == ["marker"]
    assert (external / "marker").read_text() == "keep"


def test_declared_oversize_upload_rejected_before_read_or_allocation(tmp_path):
    from fastapi import Response, UploadFile
    from raw_studio.app import MAX_UPLOAD_BYTES, create_app
    class ForbiddenRead:
        def read(self, size):
            raise AssertionError("oversize upload was read")
        def close(self):
            self.closed = True
    stream = ForbiddenRead()
    route = next(r.endpoint for r in create_app(tmp_path).routes if r.path == "/api/images" and "POST" in r.methods)
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as error:
        route(UploadFile(stream, filename="a.png", size=MAX_UPLOAD_BYTES + 1), Response(), "skip")
    assert error.value.status_code == 413
    assert stream.closed
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("name", ["preview.npy", "metadata.tmp"])
def test_injected_output_symlink_never_overwrites_external_file(tmp_path, monkeypatch, name):
    from raw_studio import app
    client = make_client(tmp_path / "managed")
    external = tmp_path / "external"
    external.write_bytes(b"keep me")
    real_decode = app.decode
    def inject(source, is_raw):
        pixels = real_decode(source, is_raw)
        stage = next((tmp_path / "managed").iterdir())
        (stage / name).symlink_to(external)
        return pixels
    monkeypatch.setattr(app, "decode", inject)
    result = importing(client, policy="copy")
    assert result.status_code >= 400
    assert external.read_bytes() == b"keep me"
    assert client.get("/api/images").json() == []


def test_unknown_length_upload_read_is_bounded_by_remaining_limit(tmp_path, monkeypatch):
    from io import BytesIO

    from fastapi import HTTPException, Response, UploadFile
    from raw_studio import app
    monkeypatch.setattr(app, "MAX_UPLOAD_BYTES", 8)
    class Guarded(BytesIO):
        def read(self, size=-1):
            assert 0 < size <= 8 + 1 - self.tell()
            return super().read(size)
    stream = Guarded(b"a" * 9)
    route = next(r.endpoint for r in app.create_app(tmp_path).routes if r.path == "/api/images" and "POST" in r.methods)
    with pytest.raises(HTTPException) as error:
        route(UploadFile(stream, filename="a.png"), Response(), "skip")
    assert error.value.status_code == 413
    assert stream.closed
    assert not list(tmp_path.iterdir())


def test_upload_original_substitution_before_decode_is_rejected(tmp_path, monkeypatch):
    from raw_studio import app
    client = make_client(tmp_path)
    replacement = image_bytes(color=(12, 34, 56))
    def substitute(*args):
        (next(tmp_path.iterdir()) / "original").write_bytes(replacement)
    monkeypatch.setattr(app, "find_duplicate", substitute)
    def forbidden(*args, **kwargs):
        pytest.fail("substituted upload reached decoder")
    monkeypatch.setattr(app, "decode", forbidden)
    result = importing(client)
    assert result.status_code in {409, 503}
    assert not list(tmp_path.iterdir())


def test_missing_storage_under_symlink_parent_does_not_create_directories(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    linked = tmp_path / "linked"
    linked.symlink_to(outside, target_is_directory=True)
    client = make_client(linked / "new-storage")
    result = importing(client, policy="copy")
    assert result.status_code >= 400
    assert list(outside.iterdir()) == []


@pytest.mark.parametrize("failure", ["original-sync", "preview-sync", "metadata-sync", "directory-sync", "root-sync", "metadata-link"])
def test_storage_failure_never_reports_add_or_changes_existing_record(tmp_path, monkeypatch, failure):
    import errno

    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    before = (tmp_path / first["id"] / "metadata.json").read_bytes()
    real_sync = imports.os.fsync
    count = 0
    fail_at = {"original-sync": 1, "preview-sync": 2, "metadata-sync": 3, "directory-sync": 4, "root-sync": 5}
    def fsync(fd):
        nonlocal count
        count += 1
        if count == fail_at.get(failure):
            raise OSError(errno.ENOSPC, "private path")
        return real_sync(fd)
    def replace(*args, **kwargs):
        raise OSError(errno.ENOSPC, "private path")
    monkeypatch.setattr(imports.os, "fsync", fsync)
    if failure == "metadata-link":
        monkeypatch.setattr(imports.os, "link", replace)
    result = importing(client, policy="copy")
    assert result.status_code >= 400
    assert "X-Import-Outcome" not in result.headers
    assert "private path" not in result.text
    assert (tmp_path / first["id"] / "metadata.json").read_bytes() == before
    assert [p.name for p in tmp_path.iterdir()] == [first["id"]]


@pytest.mark.parametrize("failure", ["unlink", "rmdir", "cleanup-sync"])
def test_duplicate_cleanup_failure_is_not_reported_as_success(tmp_path, monkeypatch, failure):
    import errno

    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    before = (tmp_path / first["id"] / "metadata.json").read_bytes()
    real_sync = imports.os.fsync
    count = 0
    def fsync(fd):
        nonlocal count
        count += 1
        if count == 2:
            raise OSError(errno.EIO, "sync failed")
        return real_sync(fd)
    def fail(*args, **kwargs):
        raise OSError(errno.EIO, "cleanup failed")
    if failure == "cleanup-sync":
        monkeypatch.setattr(imports.os, "fsync", fsync)
    else:
        monkeypatch.setattr(imports.os, failure, fail)
    result = importing(client)
    assert result.status_code >= 400
    assert "X-Import-Outcome" not in result.headers
    assert (tmp_path / first["id"] / "metadata.json").read_bytes() == before
    assert len(client.get("/api/images").json()) == 1


def test_concurrent_skips_publish_one_record_and_decode_once(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from raw_studio import app
    client = make_client(tmp_path)
    barrier = Barrier(4)
    real_decode = app.decode
    calls = []
    def decode(*args, **kwargs):
        assert app.HEAVY_LOCK.locked()
        calls.append(1)
        return real_decode(*args, **kwargs)
    monkeypatch.setattr(app, "decode", decode)
    def request(n):
        barrier.wait(timeout=5)
        return importing(client, name=f"renamed-{n}.png")
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(request, range(4)))
    assert sorted(r.status_code for r in results) == [200, 200, 200, 201]
    assert len({r.json()["id"] for r in results}) == 1
    assert len(calls) == 1
    assert len(list(tmp_path.iterdir())) == 1


def test_real_cr2_duplicate_skips_decode_and_metadata_parsing(tmp_path, monkeypatch):
    import hashlib
    from pathlib import Path

    from raw_studio import app
    sample = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not sample.is_file():
        pytest.skip("real Canon CR2 fixture unavailable")
    data = sample.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    client = make_client(tmp_path)
    first = importing(client, data, sample.name).json()
    assert first["is_raw"] is True
    def forbidden(*args, **kwargs):
        pytest.fail("duplicate invoked image decoder or metadata parser")
    monkeypatch.setattr(app, "decode", forbidden)
    monkeypatch.setattr(app, "capture_metadata", forbidden)
    result = importing(client, data, "renamed.CR2")
    assert result.status_code == 200, result.text
    assert result.json()["id"] == first["id"]
    assert len(list(tmp_path.iterdir())) == 1
    assert hashlib.sha256(sample.read_bytes()).hexdigest() == digest
    assert hashlib.sha256((tmp_path / first["id"] / "original").read_bytes()).hexdigest() == digest


def test_replaced_managed_source_does_not_use_stale_fingerprint(tmp_path):
    import hashlib
    import os
    client = make_client(tmp_path)
    first = upload(client).json()
    folder = tmp_path / first["id"]
    metadata = folder / "metadata.json"
    record = json.loads(metadata.read_text())
    record["fingerprint"] = {"sha256": hashlib.sha256(image_bytes()).hexdigest()}
    metadata.write_text(json.dumps(record))
    before = metadata.read_bytes()
    original = folder / "original"
    stat = original.stat()
    replacement = bytearray(image_bytes())
    replacement[-1] ^= 1
    original.write_bytes(replacement)
    os.utime(original, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    result = importing(client)
    assert result.status_code == 201
    assert result.json()["id"] != first["id"]
    assert metadata.read_bytes() == before
    assert original.read_bytes() == replacement


@pytest.mark.parametrize("patch", [{"source": None}, {"source": {"kind": "unknown"}},
                                   {"kind": "unknown"},
                                   {"source": {"kind": "linked", "fingerprint": None}}])
def test_unrecognized_candidate_shape_fails_explicitly(tmp_path, patch):
    client = make_client(tmp_path)
    first = upload(client).json()
    metadata = tmp_path / first["id"] / "metadata.json"
    first.update(patch)
    metadata.write_text(json.dumps(first))
    before = metadata.read_bytes()
    result = importing(client)
    assert result.status_code == 503
    assert "Duplicate check" in result.json()["detail"]
    assert metadata.read_bytes() == before
    assert len(list(tmp_path.iterdir())) == 1


def test_explicit_copy_has_independent_defaults_and_keeps_original_edits(tmp_path):
    client = make_client(tmp_path)
    first = importing(client).json()
    client.put(f"/api/images/{first['id']}/adjustments", json={"exposure": 1.25}).raise_for_status()
    metadata = tmp_path / first["id"] / "metadata.json"
    before = metadata.read_bytes()
    duplicate = importing(client)
    assert duplicate.json()["adjustments"]["exposure"] == 1.25
    copied = importing(client, policy="copy")
    assert copied.status_code == 201
    assert copied.json()["id"] != first["id"]
    assert copied.json()["adjustments"]["exposure"] == 0
    assert metadata.read_bytes() == before
    assert (tmp_path / first["id"] / "original").read_bytes() == image_bytes()


def test_check_incomplete_header_allows_only_explicit_copy_recovery(tmp_path):
    client = make_client(tmp_path)
    first = upload(client).json()
    metadata = tmp_path / first["id"] / "metadata.json"
    metadata.write_text("{")
    rejected = importing(client)
    assert rejected.status_code == 503
    assert rejected.headers.get("X-Import-Outcome") == "check-incomplete"
    copied = importing(client, policy="copy")
    assert copied.status_code == 201
    assert copied.headers["X-Import-Outcome"] == "added"
    assert metadata.read_text() == "{"


def test_source_validation_failure_does_not_offer_copy_recovery(tmp_path, monkeypatch):
    from raw_studio import app
    client = make_client(tmp_path)
    real_decode = app.decode

    def change(source, is_raw):
        pixels = real_decode(source, is_raw)
        (next(tmp_path.iterdir()) / "original").write_bytes(b"changed")
        return pixels

    monkeypatch.setattr(app, "decode", change)
    result = importing(client)
    assert result.status_code == 503
    assert "X-Import-Outcome" not in result.headers


def test_candidate_io_failure_is_not_assumed_nonduplicate(tmp_path, monkeypatch):
    import errno

    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    real_read = imports.os.pread
    def fail(fd, count, offset):
        if imports.os.fstat(fd).st_size == len(image_bytes()):
            raise OSError(errno.EIO, "private path")
        return real_read(fd, count, offset)
    monkeypatch.setattr(imports.os, "pread", fail)
    response = importing(client)
    assert response.status_code == 503
    assert "Duplicate check" in response.json()["detail"]
    assert "private path" not in response.text
    assert len(list(tmp_path.iterdir())) == 1
    assert (tmp_path / first["id"] / "original").read_bytes() == image_bytes()


def test_metadata_extent_checked_before_allocating_read(tmp_path, monkeypatch):
    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    metadata = tmp_path / first["id"] / "metadata.json"
    with metadata.open("wb") as stream:
        stream.truncate(imports.MAX_METADATA_BYTES + 1)
    original_read = imports.os.pread
    def guarded(fd, count, offset):
        assert imports.os.fstat(fd).st_size <= imports.MAX_METADATA_BYTES
        return original_read(fd, count, offset)
    monkeypatch.setattr(imports.os, "pread", guarded)
    response = importing(client)
    assert response.status_code == 503


def test_metadata_removed_during_read_is_unknown_not_unpublished(tmp_path, monkeypatch):
    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    metadata = tmp_path / first["id"] / "metadata.json"
    original_read = imports.os.pread
    def remove(fd, count, offset):
        data = original_read(fd, count, offset)
        if data.startswith(b'{"id"'):
            metadata.unlink()
        return data
    monkeypatch.setattr(imports.os, "pread", remove)
    result = importing(client)
    assert result.status_code == 503
    assert "Duplicate check" in result.json()["detail"]
    assert len(list(tmp_path.iterdir())) == 1


def test_metadata_vanishes_at_final_path_validation_is_not_unpublished(tmp_path, monkeypatch):
    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    metadata = tmp_path / first["id"] / "metadata.json"
    real_stat = imports.os.stat
    removed = False

    def vanish(name, *args, **kwargs):
        nonlocal removed
        if name == "metadata.json" and kwargs.get("dir_fd") is not None and not removed:
            removed = True
            metadata.unlink()
        return real_stat(name, *args, **kwargs)

    monkeypatch.setattr(imports.os, "stat", vanish)
    response = importing(client)
    assert removed
    assert response.status_code == 503, response.text
    assert len(list(tmp_path.iterdir())) == 1


@pytest.mark.parametrize("foreign_name", ["foreign", "original", "preview.npy", "metadata.tmp"])
def test_cleanup_preserves_foreign_or_substituted_stage_entries(tmp_path, foreign_name):
    from fastapi import HTTPException
    from raw_studio import imports
    managed = tmp_path / "managed"
    directory = managed / "stage"
    with pytest.raises(HTTPException) as error, imports.import_stage(managed, "stage") as stage:
        for name in ("original", "preview.npy", "metadata.tmp"):
            with stage.create_file(name) as stream:
                stream.write(b"owned")
        if foreign_name != "foreign":
            (directory / foreign_name).rename(tmp_path / "held-owned")
        (directory / foreign_name).write_bytes(b"foreign; preserve me")
    assert error.value.status_code == 503
    assert error.value.headers is None
    assert (directory / foreign_name).read_bytes() == b"foreign; preserve me"


@pytest.mark.parametrize("kind", ["file", "symlink"])
def test_metadata_publication_never_replaces_unowned_destination(tmp_path, monkeypatch, kind):
    import os

    from fastapi import HTTPException
    from raw_studio import imports
    managed = tmp_path / "managed"
    destination = managed / "stage" / "metadata.json"
    external = tmp_path / "external"
    external.write_bytes(b"foreign metadata")
    real_replace, real_link = os.replace, os.link
    attempted = []

    def intercept(operation):
        def publish(src, dst, *args, **kwargs):
            if dst == "metadata.json":
                attempted.append(dst)
                if kind == "symlink":
                    destination.symlink_to(external)
                else:
                    destination.write_bytes(b"foreign metadata")
            return operation(src, dst, *args, **kwargs)
        return publish

    monkeypatch.setattr(os, "replace", intercept(real_replace))
    monkeypatch.setattr(os, "link", intercept(real_link))
    with pytest.raises((OSError, HTTPException)), imports.import_stage(managed, "stage") as stage:
        stage.save_record({"id": "owned"})
    assert attempted == ["metadata.json"]
    assert destination.read_bytes() == b"foreign metadata"
    assert destination.is_symlink() is (kind == "symlink")
    assert external.read_bytes() == b"foreign metadata"


@pytest.mark.parametrize("fault", ["open", "fstat", "stat", "exit-stat", "substitute-open"])
def test_stage_setup_fault_closes_fd_and_preserves_unknown_directory(tmp_path, monkeypatch, fault):
    import errno
    import os

    from fastapi import HTTPException
    from raw_studio import imports
    managed = tmp_path / "managed"
    directory = managed / "stage"
    real_open, real_stat, real_fstat, real_close = os.open, os.stat, os.fstat, os.close
    opened, closed = [], []
    stage_fds = []
    stats = 0

    def open_fd(name, *args, **kwargs):
        if name == "stage":
            if fault == "substitute-open":
                directory.rename(tmp_path / "held-owned")
                directory.mkdir()
                (directory / "foreign").write_bytes(b"keep")
            if fault in {"open", "substitute-open"}:
                raise OSError(errno.EMFILE, "stage open fault")
        fd = real_open(name, *args, **kwargs)
        opened.append(fd)
        if name == "stage":
            stage_fds.append(fd)
        return fd

    def fstat(fd):
        if fd in stage_fds and fault == "fstat":
            raise OSError(errno.EIO, "stage fstat fault")
        return real_fstat(fd)

    def path_stat(name, *args, **kwargs):
        nonlocal stats
        if name == "stage":
            stats += 1
            if fault == "stat" or (fault == "exit-stat" and stats == 2):
                raise OSError(errno.EIO, "stage stat fault")
        return real_stat(name, *args, **kwargs)

    def close(fd):
        closed.append(fd)
        return real_close(fd)

    try:
        with monkeypatch.context() as patcher:
            patcher.setattr(os, "open", open_fd)
            patcher.setattr(os, "fstat", fstat)
            patcher.setattr(os, "stat", path_stat)
            patcher.setattr(os, "close", close)
            with pytest.raises((OSError, HTTPException)) as error, imports.import_stage(managed, "stage"):
                pytest.fail("unverified stage must never be writable")
        assert sorted(opened) == sorted(closed), "all setup descriptors must close"
        assert isinstance(error.value, HTTPException)
        assert error.value.status_code == 503
        assert "cleanup incomplete" in error.value.detail
        assert error.value.headers is None
        assert directory.is_dir(), "unknown directory must not be deleted"
        if fault == "substitute-open":
            assert (directory / "foreign").read_bytes() == b"keep"
    finally:
        # Keep the RED test itself leak-free without hiding the closure assertion.
        for fd in stage_fds:
            if fd not in closed:
                real_close(fd)


@pytest.mark.parametrize("partial", ["none", "closed", "retained"])
def test_create_file_fdopen_fault_closes_raw_fd_once(tmp_path, monkeypatch, partial):
    import os

    from raw_studio import imports
    real_fdopen, real_close, real_fstat = os.fdopen, os.close, os.fstat
    fds, closed, wrappers = [], [], []
    fault = MemoryError("stream construction fault")

    def fdopen(fd, *args, **kwargs):
        fds.append(fd)
        if partial != "none":
            wrappers.append(real_fdopen(fd, *args, **kwargs))
            if partial == "closed":
                wrappers[-1].close()
        raise fault

    def close(fd):
        closed.append(fd)
        return real_close(fd)

    with imports.import_stage(tmp_path, "stage") as stage:
        try:
            with monkeypatch.context() as patcher:
                patcher.setattr(os, "fdopen", fdopen)
                patcher.setattr(os, "close", close)
                with pytest.raises(MemoryError) as error, stage.create_file("original"):
                    pytest.fail("cannot write after stream setup failure")
            assert error.value is fault
            assert len(fds) == 1 and closed == fds
            with pytest.raises(OSError):
                real_fstat(fds[0])
        finally:
            for stream in wrappers:
                stream.close()
            for fd in fds:
                try:
                    real_fstat(fd)
                except OSError:
                    continue
                real_close(fd)
    assert list(tmp_path.iterdir()) == []


def test_file_fstat_fault_never_learns_ownership_from_replacement(tmp_path, monkeypatch):
    import os

    from fastapi import HTTPException
    from raw_studio import imports
    real_fstat, real_close = os.fstat, os.close
    fds, closed = [], []
    directory = tmp_path / "stage"

    def fail(fd):
        fds.append(fd)
        (directory / "original").rename(tmp_path / "held-owned")
        (directory / "original").write_bytes(b"foreign")
        raise OSError("creation identity unavailable")

    def close(fd):
        closed.append(fd)
        return real_close(fd)

    with pytest.raises(HTTPException) as error, imports.import_stage(tmp_path, "stage") as stage:
        with monkeypatch.context() as patcher:
            patcher.setattr(os, "fstat", fail)
            patcher.setattr(os, "close", close)
            with pytest.raises(OSError), stage.create_file("original"):
                pytest.fail("unknown file must not be writable")
        assert stage.file_ids["original"] is None
        assert len(fds) == 1 and closed == fds
        with pytest.raises(OSError):
            real_fstat(fds[0])
    assert error.value.status_code == 503
    assert error.value.headers is None
    assert (directory / "original").read_bytes() == b"foreign"


def test_incomplete_check_with_failed_cleanup_has_no_recovery_header(tmp_path, monkeypatch):
    import os

    from raw_studio import imports
    client = make_client(tmp_path)
    first = upload(client).json()
    (tmp_path / first["id"] / "metadata.json").write_text("{")
    real_unlink = os.unlink

    def fail(name, *args, **kwargs):
        if name == "original":
            raise OSError("cleanup fault")
        return real_unlink(name, *args, **kwargs)

    monkeypatch.setattr(imports.os, "unlink", fail)
    result = importing(client)
    assert result.status_code >= 400
    assert "X-Import-Outcome" not in result.headers
    assert len(list(tmp_path.iterdir())) == 2


def test_postpublication_sync_and_cleanup_failure_is_uncertain_not_copy_recovery(tmp_path, monkeypatch):
    import os

    from raw_studio import imports
    client = make_client(tmp_path)
    real_sync, real_unlink = os.fsync, os.unlink
    count = 0

    def sync(fd):
        nonlocal count
        count += 1
        if count == 4:
            directory = next(tmp_path.iterdir())
            assert (directory / "metadata.json").is_file(), "fault must be after publication"
            raise OSError("postpublication sync fault")
        return real_sync(fd)

    def unlink(name, *args, **kwargs):
        if name == "original":
            raise OSError("cleanup fault")
        return real_unlink(name, *args, **kwargs)

    monkeypatch.setattr(imports.os, "fsync", sync)
    monkeypatch.setattr(imports.os, "unlink", unlink)
    result = importing(client)
    assert result.status_code >= 400
    assert "X-Import-Outcome" not in result.headers
    assert len(client.get("/api/images").json()) == 1


def importing(client, data=None, name="photo.png", policy="skip"):
    return client.post("/api/images", files={"file": (name, data or image_bytes())},
                       headers={"X-Import-Duplicate-Policy": policy})


def test_renamed_duplicate_returns_existing_edited_legacy_record(tmp_path):
    client = make_client(tmp_path)
    first = upload(client).json()
    metadata = tmp_path / first["id"] / "metadata.json"
    legacy = json.loads(metadata.read_text())
    legacy["adjustments"] = {"exposure": 1.25}
    metadata.write_text(json.dumps(legacy))
    before = metadata.read_bytes()
    expected = client.get(f"/api/images/{first['id']}").json()
    result = importing(client, name="renamed.png")
    assert result.status_code == 200, result.text
    assert result.headers["X-Import-Outcome"] == "duplicate"
    assert result.json() == expected
    assert metadata.read_bytes() == before
    assert [p.name for p in tmp_path.iterdir()] == [first["id"]]
