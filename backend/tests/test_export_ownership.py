"""Creation ownership and descriptor faults through the actual storage/jobs classes."""

import errno
import os
import stat
import weakref
from pathlib import Path
from uuid import uuid4

import pytest
from raw_studio.export_storage import ExportStorage, StorageFailure


@pytest.fixture
def store(tmp_path):
    storage = ExportStorage(tmp_path / ".exports")
    storage.root.mkdir()
    storage.open_root()
    yield storage
    if hasattr(storage, "_finalizer"):
        storage._finalizer()


@pytest.mark.parametrize(
    "failure", ["stat", "open", "fstat", "substitute_stat_emfile", "exit_stat"]
)
def test_directory_setup_never_authorizes_candidate_cleanup(store, tmp_path, monkeypatch, failure):
    work = store.root / str(uuid4())
    held = tmp_path / "held"
    real_stat, real_open, real_fstat = os.stat, os.open, os.fstat
    calls = 0

    def path_stat(path, *args, **kwargs):
        nonlocal calls
        if kwargs.get("dir_fd") == store.root_fd:
            calls += 1
            if failure == "stat" or (failure == "exit_stat" and calls == 2):
                raise OSError("directory stat fault")
            if failure == "substitute_stat_emfile" and calls == 1:
                work.rename(held)
                work.mkdir()
        return real_stat(path, *args, **kwargs)

    def path_open(path, *args, **kwargs):
        if kwargs.get("dir_fd") == store.root_fd and failure in {"open", "substitute_stat_emfile"}:
            raise OSError(errno.EMFILE, "directory open fault")
        return real_open(path, *args, **kwargs)

    def fd_stat(fd):
        if fd != store.root_fd and failure == "fstat":
            raise OSError("directory fstat fault")
        return real_fstat(fd)

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "stat", path_stat)
        patcher.setattr(os, "open", path_open)
        patcher.setattr(os, "fstat", fd_stat)
        with pytest.raises(OSError):
            store.create_job(work)
    assert store.directory_ids[work] is None
    assert store.blocked_cleanup == {work}
    for _ in range(2):
        with pytest.raises(StorageFailure, match="unverified"):
            store.discard(work)
        assert work.is_dir()
    # Explicit operator removal, NOT ownership inferred from a later pathname.
    work.rmdir()
    with monkeypatch.context() as patcher:
        patcher.setattr(os, "fsync", lambda fd: (_ for _ in ()).throw(OSError("sync fault")))
        with pytest.raises(OSError, match="sync fault"):
            store.discard(work)
    assert work in store.directory_ids and store.blocked
    store.discard(work)
    assert not store.directory_ids and not store.blocked
    if held.exists():
        assert held.is_dir()


@pytest.mark.parametrize("archive", [False, True])
@pytest.mark.parametrize("persistent", [False, True])
def test_creation_fstat_failure_retains_complete_reservation(
    store, monkeypatch, archive, persistent
):
    work = store.root / str(uuid4())
    store.create_job(work)
    path = work / ("archive-staging" if archive else "staging")
    real_fstat = os.fstat
    calls = 0
    original = OSError("original creation fstat fault")

    def fail(fd):
        nonlocal calls
        info = real_fstat(fd)
        if stat.S_ISREG(info.st_mode):
            calls += 1
            # Registration must be complete BEFORE the first fallible setup.
            assert store.sizes[path] == (0, archive)
            assert path in store.file_ids and store.file_ids[path] is None
            if persistent or calls == 1:
                raise original
        return info

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "fstat", fail)
        with pytest.raises(OSError) as error, store.spool(path, archive=archive):
            pytest.fail("setup failure must never enter encoder")
    assert error.value is original
    assert calls == 2, "one bounded cleanup-identity retry, never resume encoding"
    assert store.sizes[path] == (0, archive)
    if persistent:
        assert store.file_ids[path] is None and store.blocked_cleanup == {work}
        with pytest.raises(StorageFailure):
            store.remove(path)
        # A later foreign pathname may never teach creation ownership.
        held = work / "operator-held"
        path.rename(held)
        path.write_bytes(b"foreign")
        with pytest.raises(StorageFailure):
            store.remove(path)
        assert path.read_bytes() == b"foreign"
        path.unlink()
        held.unlink()
        with monkeypatch.context() as patcher:
            patcher.setattr(os, "fsync", lambda fd: (_ for _ in ()).throw(OSError("sync fault")))
            with pytest.raises(OSError, match="sync fault"):
                store.remove(path)
        assert path in store.sizes and path in store.file_ids and store.blocked
    else:
        assert store.file_ids[path] == store.identity(path.stat())
    store.remove(path)
    assert path not in store.sizes and path not in store.file_ids and not path.exists()
    store.discard(work)
    assert not store.blocked


@pytest.mark.parametrize(
    "errors",
    [(ValueError("setup fault"),), (OSError("original fault"), ValueError("recovery fault"))],
)
def test_unexpected_identity_fault_preserves_original_and_unknown_owner(store, monkeypatch, errors):
    work = store.root / str(uuid4())
    store.create_job(work)
    path = work / "staging"
    real_fstat = os.fstat
    calls = 0

    def fail(fd):
        nonlocal calls
        info = real_fstat(fd)
        if stat.S_ISREG(info.st_mode):
            error = errors[min(calls, len(errors) - 1)]
            calls += 1
            raise error
        return info

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "fstat", fail)
        with pytest.raises(type(errors[0])) as error, store.spool(path):
            pytest.fail("no encoder after identity failure")
    assert error.value is errors[0]
    assert store.file_ids[path] is None and store.sizes[path] == (0, False)
    assert store.blocked_cleanup == {work}
    assert calls == len(errors)
    path.unlink()
    store.discard(work)
    assert not store.blocked


def fd_count():
    # macOS exposes descriptors through devfs, not Linux procfs. Keep the
    # before/after leak assertions active on both platforms; never skip them.
    try:
        return len(list(Path("/proc/self/fd").iterdir()))
    except FileNotFoundError:
        return len(list(Path("/dev/fd").iterdir()))


@pytest.mark.parametrize("without_proc", [False, True])
def test_fd_count_detects_live_descriptor_without_proc(monkeypatch, without_proc):
    real_iterdir = Path.iterdir

    def iterdir(path):
        if without_proc and path == Path("/proc/self/fd"):
            raise FileNotFoundError(errno.ENOENT, "procfs unavailable", str(path))
        return real_iterdir(path)

    monkeypatch.setattr(Path, "iterdir", iterdir)
    before = fd_count()
    fd = os.open(os.devnull, os.O_RDONLY)
    try:
        assert fd_count() == before + 1
    finally:
        os.close(fd)
    assert fd_count() == before


@pytest.mark.parametrize("failure", ["fstat", "finalizer"])
def test_root_constructor_failure_closes_unpublished_fd(tmp_path, monkeypatch, failure):
    root = tmp_path / ".exports"
    root.mkdir()
    original = OSError("root setup fault")
    real_open, real_close = os.open, os.close
    opened, closed = [], []
    before = fd_count()

    def tracked_open(*args, **kwargs):
        fd = real_open(*args, **kwargs)
        opened.append(fd)
        return fd

    def tracked_close(fd):
        closed.append(fd)
        return real_close(fd)

    def fail(*args, **kwargs):
        raise original

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "open", tracked_open)
        patcher.setattr(os, "close", tracked_close)
        patcher.setattr(
            os if failure == "fstat" else weakref,
            failure if failure == "fstat" else "finalize",
            fail,
        )
        with pytest.raises(OSError) as error:
            ExportStorage(root)
    assert error.value is original
    assert opened == closed and len(opened) == 1
    assert fd_count() == before


def test_repeated_open_root_retains_one_owned_fd(store):
    before = fd_count()
    initial = store.root_fd
    for _ in range(3):
        store.open_root()
    assert store.root_fd == initial
    assert fd_count() == before
    store._finalizer()
    with pytest.raises(OSError):
        os.fstat(initial)


@pytest.mark.parametrize("archive", [False, True])
@pytest.mark.parametrize("after_wrap", [False, True])
def test_spool_fdopen_fault_closes_fd_and_retains_cleanup_identity(
    store, monkeypatch, archive, after_wrap
):
    work = store.root / str(uuid4())
    store.create_job(work)
    path = work / ("archive-staging" if archive else "staging")
    real_fdopen, real_close = os.fdopen, os.close
    fds, closed, partial = [], [], []
    original = MemoryError("stream constructor fault")

    def fdopen(fd, *args, **kwargs):
        fds.append(fd)
        assert store.sizes[path] == (0, archive)
        assert store.file_ids[path] == store.identity(os.fstat(fd))
        if after_wrap:
            partial.append(real_fdopen(fd, *args, **kwargs))
            partial[-1].close()
        raise original

    def close(fd):
        closed.append(fd)
        return real_close(fd)

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "fdopen", fdopen)
        patcher.setattr(os, "close", close)
        with pytest.raises(MemoryError) as error, store.spool(path, archive=archive):
            pytest.fail("no encoder after constructor fault")
    assert error.value is original
    assert len(fds) == 1 and closed.count(fds[0]) == 1
    with pytest.raises(OSError):
        os.fstat(fds[0])
    assert path.exists() and path in store.sizes and path in store.file_ids
    store.remove(path)
    store.discard(work)
    assert not store.blocked


@pytest.mark.parametrize(
    "failure", ["fstat", "fdopen", "partial_fdopen", "directory_exit", "finalizer"]
)
def test_open_read_fault_never_leaks_descriptor(store, monkeypatch, failure):
    work = store.root / str(uuid4())
    store.create_job(work)
    path = work / "staging"
    with store.spool(path) as sink:
        sink.write(b"hello\nworld")
    real_fstat, real_fdopen, real_stat, real_open, real_close = (
        os.fstat,
        os.fdopen,
        os.stat,
        os.open,
        os.close,
    )
    opened, closed, partial = [], [], []
    original = OSError("read setup fault")
    before = fd_count()

    def fstat(fd):
        info = real_fstat(fd)
        if failure == "fstat" and stat.S_ISREG(info.st_mode):
            raise original
        return info

    def fdopen(fd, *args, **kwargs):
        if failure == "partial_fdopen":
            partial.append(real_fdopen(fd, *args, **kwargs))
            partial[-1].close()
        if failure in {"fdopen", "partial_fdopen"}:
            raise original
        stream = real_fdopen(fd, *args, **kwargs)
        partial.append(stream)  # hold references so GC cannot hide a lost handoff
        return stream

    def path_stat(path, *args, **kwargs):
        if failure == "directory_exit" and kwargs.get("dir_fd") == store.root_fd:
            raise original
        return real_stat(path, *args, **kwargs)

    def tracked_open(*args, **kwargs):
        fd = real_open(*args, **kwargs)
        opened.append(fd)
        return fd

    def tracked_close(fd):
        closed.append(fd)
        return real_close(fd)

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "fstat", fstat)
        patcher.setattr(os, "fdopen", fdopen)
        patcher.setattr(os, "stat", path_stat)
        patcher.setattr(os, "open", tracked_open)
        patcher.setattr(os, "close", tracked_close)
        if failure == "finalizer":

            def fail_finalizer(*args, **kwargs):
                raise original

            patcher.setattr(weakref, "finalize", fail_finalizer)
        with pytest.raises(OSError) as error:
            store.open_read(path)
    assert error.value is original
    assert fd_count() == before
    assert len(opened) == 2 and sorted(opened) == sorted(closed)
    assert all(stream.closed for stream in partial)
    with store.open_read(path) as stream:
        fd = stream.fileno()
        assert stream.read(5) == b"hello"
        assert stream.seek(0) == 0 and list(stream) == [b"hello\n", b"world"]
    assert stream.closed
    stream.close()
    with pytest.raises(OSError):
        os.fstat(fd)
    assert fd_count() == before


@pytest.mark.parametrize("failure", ["response", "base_response"])
def test_download_constructor_failure_closes_stream_releases_pin(tmp_path, monkeypatch, failure):
    from raw_studio import export_jobs, export_storage
    from test_api import make_client
    from test_export_jobs import payload, photo, wait_job

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    job = wait_job(
        client, client.post("/api/export/jobs", json=payload(photo(client))).json()["id"]
    )
    item = job["items"][0]
    original = RuntimeError("response constructor fault")
    streams = []
    real_read = manager.spool.open_read

    def read(path):
        stream = real_read(path)
        streams.append(stream)
        return stream

    def fail(*args, **kwargs):
        raise original

    before = fd_count()
    with monkeypatch.context() as patcher:
        patcher.setattr(manager.spool, "open_read", read)
        if failure == "response":
            patcher.setattr(export_jobs, "PinnedDownload", fail)
        else:
            patcher.setattr(export_storage.StreamingResponse, "__init__", fail)
        with pytest.raises(RuntimeError) as error:
            manager.download(job["id"], item["id"])
    assert error.value is original
    assert len(streams) == 1 and streams[0].closed
    assert fd_count() == before
    assert manager.jobs[job["id"]]["pins"] == 0
    assert manager.get(job["id"]) == job
    assert client.get(item["download_url"]).status_code == 200
    manager.discard(job["id"])
    assert not manager.jobs and manager.spool.total == 0


@pytest.mark.parametrize("exception", [RuntimeError, KeyError, KeyboardInterrupt])
def test_discard_every_exception_restores_status_and_retry(tmp_path, monkeypatch, exception):
    from test_api import make_client
    from test_export_jobs import payload, photo, wait_job

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    job = wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
    work = manager.root / job["id"]
    original = exception("diagnostic cleanup fault")
    size = manager.spool.total

    def fail(*args, **kwargs):
        raise original

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "unlink", fail)
        with pytest.raises(exception) as error:
            manager.discard(job["id"])
    assert error.value is original
    assert manager.get(job["id"]) == manager.by_request(job["client_request_id"]) == job
    assert not manager.jobs[job["id"]]["removing"]
    assert manager.spool.total == size and work.exists()
    assert manager.spool.blocked_cleanup == {work}
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    manager.discard(job["id"])
    assert not manager.spool.blocked and not manager.jobs


@pytest.mark.parametrize("stage", ["render", "archive", "archive_retry"])
@pytest.mark.parametrize("fault", ["transient_fstat", "persistent_fstat", "fdopen"])
def test_setup_fault_real_render_zip_and_retry_lifecycle(tmp_path, monkeypatch, stage, fault):
    import time

    from raw_studio import export_jobs, export_storage
    from test_api import make_client
    from test_export_jobs import payload, photo, wait_job

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    records = [photo(client), photo(client)]
    originals = [(tmp_path / r["id"] / "original").read_bytes() for r in records]
    decoded = []
    real_decode = export_jobs.decode

    def decode(*args, **kwargs):
        decoded.append(1)
        return real_decode(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", decode)
    if stage == "archive_retry":
        with monkeypatch.context() as patcher:
            patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
            job = wait_job(
                client, client.post("/api/export/jobs", json=payload(*records)).json()["id"]
            )
        assert job["archive"]["status"] == "failed"
    target = "staging" if stage == "render" else "archive-staging"
    real_open, real_fstat, real_fdopen = os.open, os.fstat, os.fdopen
    created, calls, streams = set(), [], []

    def open_file(path, flags, *args, **kwargs):
        fd = real_open(path, flags, *args, **kwargs)
        if path == target and flags & os.O_EXCL:
            created.add(manager.spool.identity(real_fstat(fd)))
        return fd

    def fstat(fd):
        info = real_fstat(fd)
        if manager.spool.identity(info) in created and fault != "fdopen":
            calls.append(fd)
            if fault == "persistent_fstat" or len(calls) == 1:
                raise OSError("creation identity fault")
        return info

    def fdopen(fd, *args, **kwargs):
        if manager.spool.identity(real_fstat(fd)) in created and fault == "fdopen":
            calls.append(fd)
            stream = real_fdopen(fd, *args, **kwargs)
            streams.append(stream)
            stream.close()
            raise OSError("partial stream constructor fault")
        return real_fdopen(fd, *args, **kwargs)

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "open", open_file)
        patcher.setattr(os, "fstat", fstat)
        patcher.setattr(os, "fdopen", fdopen)
        if stage == "archive_retry":
            assert client.post(f"/api/export/jobs/{job['id']}/archive").status_code == 202
            deadline = time.monotonic() + 5
            while (
                manager.active is not None
                and not manager.jobs[job["id"]].get("cleanup_failed")
                and time.monotonic() < deadline
            ):
                time.sleep(0.01)
            job = manager.get(job["id"])
        else:
            job = wait_job(
                client, client.post("/api/export/jobs", json=payload(*records)).json()["id"]
            )
    assert len(calls) == (1 if fault == "fdopen" else 2)
    assert manager.get(job["id"]) == manager.by_request(job["client_request_id"]) == job
    assert job["archive"]["status"] == "failed"
    assert [i["status"] for i in job["items"]] == (
        ["failed", "skipped"] if stage == "render" else ["succeeded", "succeeded"]
    )
    assert len(decoded) == (1 if stage == "render" else 2)
    work = manager.root / job["id"]
    staging = work / target
    if fault == "persistent_fstat":
        assert manager.jobs[job["id"]]["cleanup_failed"]
        assert manager.admission.locked() and manager.spool.blocked_cleanup == {work}
        assert manager.spool.sizes[staging] == (0, stage != "render")
        assert manager.spool.file_ids[staging] is None and staging.exists()
        assert client.post("/api/export/jobs", json=payload(*records)).status_code == 409
        assert client.post(f"/api/export/jobs/{job['id']}/archive").status_code == 409
        if stage != "archive_retry":
            assert manager.uses_source(records[0]["id"])
            assert client.delete(f"/api/images/{records[0]['id']}").status_code == 409
        with pytest.raises(StorageFailure):
            manager.discard(job["id"])
        assert manager.get(job["id"])["status"] == job["status"]
        staging.unlink()  # operator removal; application may only verify absence
    else:
        assert not manager.admission.locked() and not manager.spool.blocked
        assert not staging.exists()
        if stage != "render":
            assert client.post(f"/api/export/jobs/{job['id']}/archive").status_code == 202
            deadline = time.monotonic() + 5
            while manager.active is not None and time.monotonic() < deadline:
                time.sleep(0.01)
            ready = manager.get(job["id"])
            assert ready["archive"]["status"] == "ready"
            assert ready["items"] == job["items"] and len(decoded) == 2
            assert client.get(ready["archive"]["url"]).status_code == 200
    manager.discard(job["id"])
    assert not manager.jobs and not manager.spool.sizes and not manager.spool.file_ids
    assert not manager.spool.blocked and not manager.admission.locked() and not manager.protected
    accepted = client.post("/api/export/jobs", json=payload(*records))
    assert accepted.status_code == 202
    new = wait_job(client, accepted.json()["id"])
    assert new["status"] == "succeeded" and new["archive"]["status"] == "ready"
    manager.discard(new["id"])
    assert [(tmp_path / r["id"] / "original").read_bytes() for r in records] == originals
