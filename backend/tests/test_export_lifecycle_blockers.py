"""Review blockers: real tiny exports with deterministic lifecycle barriers."""

import os
import threading
import time
from datetime import UTC, datetime, timedelta

import pytest
from raw_studio import export_jobs, export_storage
from test_api import make_client
from test_export_jobs import payload, photo, wait_job


@pytest.mark.parametrize("failure", ["unlink", "file_fsync", "root_fsync"])
@pytest.mark.parametrize("cleanup", ["discard", "expiry"])
def test_terminal_cleanup_owners_recover_only_after_last_verified_removal(
    tmp_path, monkeypatch, failure, cleanup
):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    jobs = [
        wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
        for _ in range(2)
    ]
    real_fsync = os.fsync

    def unlink(*args, **kwargs):
        raise PermissionError("cleanup denied")

    def fsync(fd):
        if (fd == manager.spool.root_fd) == (failure == "root_fsync"):
            raise OSError("cleanup sync failed")
        return real_fsync(fd)

    with monkeypatch.context() as patcher:
        if failure == "unlink":
            patcher.setattr(export_storage.os, "unlink", unlink)
        else:
            patcher.setattr(export_storage.os, "fsync", fsync)
        for job in jobs:
            if cleanup == "expiry":
                manager.jobs[job["id"]]["public"]["expires_at"] = (
                    datetime.now(UTC) - timedelta(seconds=1)
                ).isoformat()
                manager.expire()
            else:
                with pytest.raises(OSError):
                    manager.discard(job["id"])
        assert manager.spool.blocked
        assert len(manager.jobs) == 2
        if failure != "root_fsync":
            assert manager.spool.total == sum(j["items"][0]["bytes"] for j in jobs)
    # Prevent start's expiry pass from retrying the remaining owner implicitly.
    for job in jobs:
        manager.jobs[job["id"]]["public"]["expires_at"] = (
            datetime.now(UTC) + timedelta(hours=1)
        ).isoformat()
    manager.discard(jobs[0]["id"])
    assert manager.spool.blocked, "one cleanup must not clear another owner"
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    manager.discard(jobs[1]["id"])
    assert not manager.spool.blocked
    assert manager.spool.total == 0
    assert not manager.admission.locked()
    accepted = client.post("/api/export/jobs", json=payload(record))
    assert accepted.status_code == 202
    assert wait_job(client, accepted.json()["id"])["status"] == "succeeded"


@pytest.mark.parametrize("worker", ["render", "archive_retry"])
def test_foreign_cleanup_overlap_does_not_retain_healthy_worker(tmp_path, monkeypatch, worker):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    records = [photo(client) for _ in range(2)]
    old = wait_job(client, client.post("/api/export/jobs", json=payload(records[0])).json()["id"])
    if worker == "archive_retry":
        with monkeypatch.context() as patcher:
            patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
            current = wait_job(
                client, client.post("/api/export/jobs", json=payload(*records)).json()["id"]
            )
    entered, release = threading.Event(), threading.Event()
    real_publish, real_unlink = manager.spool.publish, os.unlink

    def publish(staging, final):
        size = real_publish(staging, final)
        if worker == "render" or final.name == "archive":
            entered.set()
            assert release.wait(5)
        return size

    def unlink(path, *args, **kwargs):
        if path == old["items"][0]["id"]:
            raise PermissionError("foreign terminal cleanup denied")
        return real_unlink(path, *args, **kwargs)

    with monkeypatch.context() as patcher:
        patcher.setattr(manager.spool, "publish", publish)
        patcher.setattr(os, "unlink", unlink)
        try:
            if worker == "render":
                response = client.post("/api/export/jobs", json=payload(records[1]))
                current = response.json()
            else:
                response = client.post(f"/api/export/jobs/{current['id']}/archive")
            assert response.status_code == 202
            assert entered.wait(2)
            with pytest.raises(OSError):
                manager.discard(old["id"])
            assert manager.spool.blocked_cleanup == {manager.root / old["id"]}
        finally:
            release.set()
        if worker == "render":
            wait_job(client, current["id"])
        else:
            deadline = time.monotonic() + 5
            while (
                manager.get(current["id"])["stage"] == "Preparing ZIP"
                and time.monotonic() < deadline
            ):
                time.sleep(0.01)
        assert not manager.jobs[current["id"]].get("cleanup_failed")
        assert manager.active is None and not manager.admission.locked()
        assert not manager.protected
        assert manager.spool.blocked
        assert client.post("/api/export/jobs", json=payload(records[1])).status_code == 409
    manager.discard(old["id"])
    assert not manager.spool.blocked
    accepted = client.post("/api/export/jobs", json=payload(records[1]))
    assert accepted.status_code == 202
    assert wait_job(client, accepted.json()["id"])["status"] == "succeeded"


@pytest.mark.parametrize("blocker", ["foreign_cleanup", "root_safety"])
def test_archive_retry_rejects_blocked_spool_without_claiming_ownership(
    tmp_path, monkeypatch, blocker
):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    records = [photo(client) for _ in range(2)]
    old = wait_job(client, client.post("/api/export/jobs", json=payload(records[0])).json()["id"])
    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
        job = wait_job(client, client.post("/api/export/jobs", json=payload(*records)).json()["id"])
    if blocker == "foreign_cleanup":
        with monkeypatch.context() as patcher:

            def denied(*args, **kwargs):
                raise PermissionError("terminal cleanup denied")

            patcher.setattr(os, "unlink", denied)
            with pytest.raises(OSError):
                manager.discard(old["id"])
    else:
        manager.spool.blocked = True
    assert manager.spool.blocked and manager.active is None
    response = client.post(f"/api/export/jobs/{job['id']}/archive")
    assert response.status_code == 409
    assert manager.get(job["id"]) == job
    assert not manager.jobs[job["id"]].get("cleanup_failed")
    assert manager.active is None and not manager.admission.locked()
    assert not manager.protected


@pytest.mark.parametrize("failure", ["open", "fstat"])
def test_partial_create_keeps_unknown_directory_until_operator_absence(
    tmp_path, monkeypatch, failure
):
    import errno

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    manager.root.mkdir()
    manager.spool.open_root()
    real_open, real_fstat = os.open, os.fstat
    opened = set()

    def open_job(path, flags, *args, **kwargs):
        if kwargs.get("dir_fd") == manager.spool.root_fd:
            if failure == "open":
                raise OSError(errno.EMFILE, "injected descriptor exhaustion after mkdir")
            fd = real_open(path, flags, *args, **kwargs)
            opened.add(fd)
            return fd
        return real_open(path, flags, *args, **kwargs)

    def fstat(fd):
        if fd in opened:
            raise OSError("injected directory identity failure")
        return real_fstat(fd)

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "open", open_job)
        patcher.setattr(os, "fstat", fstat)
        response = client.post("/api/export/jobs", json=payload(record))
        assert response.status_code == 202
        job = wait_job(client, response.json()["id"])
    work = manager.root / job["id"]
    assert job["status"] == "failed" and work.is_dir()
    assert work in manager.spool.directory_ids, "mkdir ownership must survive FD setup failure"
    assert manager.spool.blocked_cleanup == {work}
    assert manager.admission.locked() and manager.uses_source(record["id"])
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    with pytest.raises(export_storage.StorageFailure, match="unverified"):
        manager.discard(job["id"])
    assert manager.spool.directory_ids[work] is None and work.is_dir()
    assert manager.get(job["id"])["status"] == "failed"
    # Operator establishes absence; the application must not guess ownership.
    work.rmdir()
    manager.discard(job["id"])
    assert not work.exists()
    assert not manager.jobs and not manager.spool.directory_ids
    assert not manager.spool.blocked and not manager.admission.locked()


@pytest.mark.parametrize("failure", ["stat", "substitution_before_open"])
def test_partial_create_uncertain_identity_never_deletes_foreign_directory(
    tmp_path, monkeypatch, failure
):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    manager.root.mkdir()
    manager.spool.open_root()
    real_stat, real_open = os.stat, os.open
    held = tmp_path / "held-owned-directory"

    def stat_job(path, *args, **kwargs):
        if kwargs.get("dir_fd") == manager.spool.root_fd:
            raise OSError("identity stat unavailable after mkdir")
        return real_stat(path, *args, **kwargs)

    def substitute(path, flags, *args, **kwargs):
        if kwargs.get("dir_fd") == manager.spool.root_fd:
            work = manager.root / path
            work.rename(held)
            work.mkdir()
        return real_open(path, flags, *args, **kwargs)

    with monkeypatch.context() as patcher:
        patcher.setattr(
            os,
            "stat" if failure == "stat" else "open",
            stat_job if failure == "stat" else substitute,
        )
        job = wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
    work = manager.root / job["id"]
    assert job["status"] == "failed"
    assert work in manager.spool.directory_ids and manager.spool.blocked
    if failure == "stat":
        work.rename(held)
        work.mkdir()
    # Even an empty foreign replacement is not ours to rmdir. Repeated failed
    # discards/new starts cannot drop the registry or grow past history/scan caps.
    for _ in range(10):
        with pytest.raises(OSError):
            manager.discard(job["id"])
        assert work.is_dir() and held.is_dir()
        assert len(manager.jobs) == len(manager.spool.directory_ids) == 1
        assert len(list(manager.root.iterdir())) == 1
        assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    # Both setup failures retain UNKNOWN, never a candidate pathname identity.
    assert manager.spool.directory_ids[work] is None
    work.rmdir()  # explicit operator-established absence of the foreign entry
    manager.discard(job["id"])
    assert not manager.jobs and not manager.spool.blocked
    assert not manager.admission.locked()
    assert held.is_dir()


def test_repeated_partial_create_discard_never_accumulates_orphans(tmp_path, monkeypatch):
    import errno

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    manager.root.mkdir()
    manager.spool.open_root()
    real_open = os.open

    def fail(path, flags, *args, **kwargs):
        if kwargs.get("dir_fd") == manager.spool.root_fd:
            raise OSError(errno.EMFILE, "descriptor exhaustion")
        return real_open(path, flags, *args, **kwargs)

    monkeypatch.setattr(os, "open", fail)
    for _ in range(10):
        job = wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
        assert job["status"] == "failed"
        with pytest.raises(export_storage.StorageFailure, match="unverified"):
            manager.discard(job["id"])
        work = manager.root / job["id"]
        assert work.is_dir() and manager.spool.directory_ids[work] is None
        work.rmdir()  # explicit operator intervention, not automatic discard
        manager.discard(job["id"])
        assert not list(manager.root.iterdir())
        assert not manager.jobs and not manager.spool.directory_ids
        assert not manager.spool.blocked and not manager.admission.locked()


def test_partial_create_preserves_existing_history_limit(tmp_path, monkeypatch):
    import errno

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    retained = [
        wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
        for _ in range(7)
    ]
    real_open = os.open

    def fail(path, flags, *args, **kwargs):
        if kwargs.get("dir_fd") == manager.spool.root_fd:
            raise OSError(errno.EMFILE, "descriptor exhaustion")
        return real_open(path, flags, *args, **kwargs)

    with monkeypatch.context() as patcher:
        patcher.setattr(os, "open", fail)
        job = wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
    assert job["status"] == "failed" and len(manager.jobs) == 8
    assert len(list(manager.root.iterdir())) == 8
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    with pytest.raises(export_storage.StorageFailure, match="unverified"):
        manager.discard(job["id"])
    assert len(manager.jobs) == len(list(manager.root.iterdir())) == 8
    (manager.root / job["id"]).rmdir()  # explicit operator-established absence
    manager.discard(job["id"])
    assert len(manager.jobs) == len(list(manager.root.iterdir())) == 7
    assert set(manager.jobs) == {j["id"] for j in retained}
    assert not manager.spool.blocked and not manager.admission.locked()
    accepted = client.post("/api/export/jobs", json=payload(record))
    assert accepted.status_code == 202
    assert wait_job(client, accepted.json()["id"])["status"] == "succeeded"
    assert len(manager.jobs) == len(list(manager.root.iterdir())) == 8
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409


def test_recovery_root_scan_still_stops_at_4096_entries(tmp_path):
    from raw_studio.export_storage import ExportStorage, StorageFailure

    root = tmp_path / ".exports"
    root.mkdir()
    for index in range(4096):
        (root / f"foreign-{index}").mkdir()
    spool = ExportStorage(root)
    spool.recover()
    assert len(list(root.iterdir())) == 4096
    (root / "foreign-over-budget").mkdir()
    with pytest.raises(StorageFailure, match="directory budget exceeded"):
        spool.recover()
    assert len(list(root.iterdir())) == 4097


def test_timer_start_failure_rolls_back_and_next_job_expires_idle(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    monkeypatch.setattr(export_jobs, "JANITOR_INTERVAL", 0.02)
    real_start = threading.Timer.start
    timers = []

    def start(timer):
        timers.append(timer)
        if len(timers) == 1:
            raise RuntimeError("cannot start janitor thread")
        return real_start(timer)

    monkeypatch.setattr(threading.Timer, "start", start)
    request = payload(record)
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 503
    assert len(timers) == 1 and not timers[0].is_alive()
    assert manager.janitor is None, "failed Timer.start must not poison future scheduling"
    assert not manager.jobs and not manager.requests and not manager.pending_requests
    assert manager.active is None and not manager.admission.locked()
    assert not manager.protected and not manager.root.exists()
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded"
    with manager.lock:
        assert manager.janitor is not None and manager.janitor.is_alive()
        manager.jobs[job["id"]]["public"]["expires_at"] = (
            datetime.now(UTC) - timedelta(seconds=1)
        ).isoformat()
    deadline = time.monotonic() + 3
    while manager.jobs and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not manager.jobs and not manager.requests
    assert not (manager.root / job["id"]).exists()
    assert manager.spool.total == 0 and not manager.spool.directory_ids
    assert not manager.admission.locked() and not manager.spool.blocked


def wait_idle(manager):
    deadline = time.monotonic() + 5
    while manager.active is not None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert manager.active is None


@pytest.mark.parametrize("cancel_again", [False, True])
def test_cancelled_export_retry_resets_flag_and_finishes_truthfully(
    tmp_path, monkeypatch, cancel_again
):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    records = [photo(client) for _ in range(2)]
    real = export_storage.EncoderSink.write

    def cancel_first(sink, content):
        if sink.archive:
            manager.cancel(manager.active)
        return real(sink, content)

    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage.EncoderSink, "write", cancel_first)
        job = wait_job(client, client.post("/api/export/jobs", json=payload(*records)).json()["id"])
    assert job["status"] == "cancelled" and job["cancel_requested"]
    entered, release = threading.Event(), threading.Event()

    def delayed(sink, content):
        if sink.archive and not entered.is_set():
            entered.set()
            assert release.wait(5)
        return real(sink, content)

    monkeypatch.setattr(export_storage.EncoderSink, "write", delayed)
    try:
        retry = client.post(f"/api/export/jobs/{job['id']}/archive")
        assert retry.status_code == 202
        assert entered.wait(2)
        current = client.get(f"/api/export/jobs/{job['id']}").json()
        assert not current["cancel_requested"], "retry must enable a fresh cancellation"
        assert not manager.jobs[job["id"]]["cancel"].is_set()
        if cancel_again:
            assert client.post(f"/api/export/jobs/{job['id']}/cancel").json()["cancel_requested"]
    finally:
        release.set()
        wait_idle(manager)
    current = manager.get(job["id"])
    assert current["items"] == job["items"]
    assert current["status"] == "cancelled"
    assert current["archive"]["status"] == ("cancelled" if cancel_again else "ready")
    assert current["stage"] == (
        "ZIP cancelled; prepared images retained" if cancel_again else "Complete"
    )


@pytest.mark.parametrize(
    "failure", ["missing", "replacement", "permission", "metadata", "post_encode"]
)
@pytest.mark.parametrize("kind", ["original", "master"])
def test_postadmission_source_failure_does_not_skip_valid_peer(
    tmp_path, monkeypatch, failure, kind
):
    import json

    import numpy as np
    import tifffile

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    a, b = photo(client), photo(client)
    first = tmp_path / a["id"] / "original"
    if kind == "master":
        first = first.with_name("master.tif")
        tifffile.imwrite(first, np.full((11, 17, 3), 0.25, dtype=np.float32), photometric="rgb")
        metadata = first.with_name("metadata.json")
        data = json.loads(metadata.read_text())
        data["kind"] = "hdr"
        metadata.write_text(json.dumps(data))
    preserved = {
        p: p.read_bytes()
        for r in (a, b)
        for p in (tmp_path / r["id"]).iterdir()
        if p.name in {"original", "master.tif"}
    }
    real_open = os.open

    def denied(path, *args, **kwargs):
        if path == first:
            raise PermissionError("source read denied")
        return real_open(path, *args, **kwargs)

    real_encode = export_jobs.encode_export

    def disappear(*args, **kwargs):
        result = real_encode(*args, **kwargs)
        if first.exists():
            first.unlink()
        return result

    manager.heavy_lock.acquire()
    try:
        response = client.post("/api/export/jobs", json=payload(a, b))
        assert response.status_code == 202
        assert manager.uses_source(a["id"]) and manager.uses_source(b["id"])
        if failure == "missing":
            first.unlink()
        elif failure == "replacement":
            replacement = first.with_name("replacement")
            replacement.write_bytes(first.read_bytes())
            replacement.replace(first)
        elif failure == "metadata":
            first.with_name("metadata.json").unlink()
        elif failure == "permission":
            monkeypatch.setattr(os, "open", denied)
        else:
            monkeypatch.setattr(export_jobs, "encode_export", disappear)
    finally:
        manager.heavy_lock.release()
    job = wait_job(client, response.json()["id"])
    assert [i["status"] for i in job["items"]] == ["failed", "succeeded"], job
    assert job["status"] == "partial" and job["archive"]["status"] == "ready"
    assert not manager.spool.blocked and not manager.admission.locked()
    assert not manager.protected
    assert client.get(job["items"][1]["download_url"]).status_code == 200
    for path, original in preserved.items():
        if path == first and failure in {"missing", "post_encode"}:
            assert not path.exists()
        else:
            assert path.read_bytes() == original


def test_retry_archive_cleanup_owner_releases_after_verified_discard(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    records = [photo(client) for _ in range(2)]
    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
        job = wait_job(client, client.post("/api/export/jobs", json=payload(*records)).json()["id"])
    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
        real_unlink = os.unlink

        def fail(path, *args, **kwargs):
            if path == "archive-staging":
                raise PermissionError("retry cleanup denied")
            return real_unlink(path, *args, **kwargs)

        patcher.setattr(os, "unlink", fail)
        assert client.post(f"/api/export/jobs/{job['id']}/archive").status_code == 202
        deadline = time.monotonic() + 5
        while not manager.jobs[job["id"]].get("cleanup_failed") and time.monotonic() < deadline:
            time.sleep(0.01)
        assert manager.jobs[job["id"]].get("cleanup_failed")
        assert manager.spool.blocked and manager.admission.locked()
        assert manager.spool.total > sum(i["bytes"] for i in job["items"])
    manager.discard(job["id"])
    assert not manager.admission.locked()
    assert not manager.spool.blocked
    accepted = client.post("/api/export/jobs", json=payload(*records))
    assert accepted.status_code == 202
    wait_job(client, accepted.json()["id"])


def test_successful_cleanup_cannot_clear_invalid_root_safety_blocker(tmp_path):
    from raw_studio.export_storage import StorageFailure

    client = make_client(tmp_path / "managed")
    manager = client.app.state.export_jobs
    record = photo(client)
    job = wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
    moved = tmp_path / "held"
    manager.root.rename(moved)
    manager.root.mkdir()
    foreign = manager.root / "foreign"
    foreign.write_bytes(b"not-owned")
    with pytest.raises(StorageFailure):
        manager.discard(job["id"])
    assert foreign.read_bytes() == b"not-owned"
    assert manager.spool.blocked
    foreign.unlink()
    manager.root.rmdir()
    moved.rename(manager.root)
    manager.discard(job["id"])
    assert manager.spool.total == 0
    assert not manager.spool.blocked_cleanup
    assert manager.spool.blocked, "verified job cleanup does not reset root-safety failure"
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409


@pytest.mark.parametrize("failure", ["source", "spool"])
def test_linked_source_error_isolated_but_spool_error_stops_batch(tmp_path, monkeypatch, failure):
    from test_api import image_bytes
    from test_folders import register

    root = tmp_path / "photos"
    root.mkdir()
    source = root / "linked.png"
    source.write_bytes(image_bytes())
    original = source.read_bytes()
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    record = client.post(f"/api/folders/{folder['id']}/open", json={"path": source.name}).json()
    peer = photo(client)
    manager = client.app.state.export_jobs
    real_write = export_storage.EncoderSink.write

    def fail(sink, content):
        if not sink.archive:
            raise OSError("genuine spool write failure")
        return real_write(sink, content)

    manager.heavy_lock.acquire()
    try:
        response = client.post("/api/export/jobs", json=payload(record, peer))
        assert response.status_code == 202
        if failure == "source":
            source.unlink()
        else:
            monkeypatch.setattr(export_storage.EncoderSink, "write", fail)
    finally:
        manager.heavy_lock.release()
    job = wait_job(client, response.json()["id"])
    assert [i["status"] for i in job["items"]] == [
        "failed",
        "succeeded" if failure == "source" else "skipped",
    ]
    assert not manager.admission.locked() and not manager.spool.blocked
    if failure == "spool":
        assert source.read_bytes() == original


@pytest.mark.parametrize("first_owner", ["active", "terminal"])
def test_active_failed_cleanup_protections_release_without_clearing_terminal_owner(
    tmp_path, monkeypatch, first_owner
):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    original = (tmp_path / record["id"] / "original").read_bytes()
    old = wait_job(client, client.post("/api/export/jobs", json=payload(record)).json()["id"])
    real_encode = export_jobs.encode_export

    def encode(*args, **kwargs):
        real_encode(*args, **kwargs)
        raise ValueError("failed after staging")

    def unlink(*args, **kwargs):
        raise PermissionError("cleanup denied")

    with monkeypatch.context() as patcher:
        patcher.setattr(export_jobs, "encode_export", encode)
        patcher.setattr(os, "unlink", unlink)
        active = wait_job(
            client, client.post("/api/export/jobs", json=payload(record)).json()["id"]
        )
        assert manager.admission.locked() and manager.uses_source(record["id"])
        assert client.delete(f"/api/images/{record['id']}").status_code == 409
        with pytest.raises(OSError):
            manager.discard(old["id"])
        assert manager.spool.blocked_cleanup == {manager.root / j["id"] for j in (old, active)}
    first, last = (active, old) if first_owner == "active" else (old, active)
    manager.discard(first["id"])
    assert manager.admission.locked() == (first_owner == "terminal")
    assert manager.uses_source(record["id"]) == (first_owner == "terminal")
    assert manager.spool.blocked_cleanup == {manager.root / last["id"]}
    assert manager.spool.blocked
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    manager.discard(last["id"])
    assert not manager.admission.locked() and not manager.uses_source(record["id"])
    assert not manager.spool.blocked and manager.spool.total == 0
    result = client.post("/api/export/jobs", json=payload(record))
    assert result.status_code == 202
    assert wait_job(client, result.json()["id"])["status"] == "succeeded"
    assert (tmp_path / record["id"] / "original").read_bytes() == original
