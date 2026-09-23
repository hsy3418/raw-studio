import os

import pytest
from test_api import make_client
from test_export_jobs import payload, photo, wait_job


@pytest.mark.parametrize("format", ["png", "jpeg"])
def test_encoder_sink_cannot_bypass_write_accounting_with_fileno(tmp_path, monkeypatch, format):
    from raw_studio import export_jobs

    client = make_client(tmp_path)
    record = photo(client)
    real = export_jobs.encode_export
    inspected = []

    def inspect(linear, adjustments, settings, stream, **kwargs):
        inspected.append(not hasattr(stream, "fileno"))
        return real(linear, adjustments, settings, stream, **kwargs)

    monkeypatch.setattr(export_jobs, "encode_export", inspect)
    request = payload(record)
    request["settings"]["format"] = format
    response = client.post("/api/export/jobs", json=request)
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded"
    assert inspected == [True]


@pytest.mark.parametrize(
    "quota", ["MAX_ITEM_BYTES", "MAX_JOB_BYTES", "MAX_GLOBAL_BYTES", "DISK_RESERVE"]
)
def test_write_time_quota_stops_batch_removes_staging_and_never_exceeds_cap(
    tmp_path, monkeypatch, quota
):
    from raw_studio import export_jobs, export_storage

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    monkeypatch.setattr(
        export_storage, quota, 128 if quota != "DISK_RESERVE" else 10**18, raising=False
    )
    original_write = export_storage.EncoderSink.write
    observed = []

    def measured(sink, content):
        try:
            return original_write(sink, content)
        finally:
            observed.append(
                sum(p.stat().st_size for p in (tmp_path / ".exports").rglob("*") if p.is_file())
            )

    monkeypatch.setattr(export_storage.EncoderSink, "write", measured)
    calls = []
    real = export_jobs.decode

    def counted(*args, **kwargs):
        calls.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", counted)
    response = client.post("/api/export/jobs", json=payload(a, b))
    job = wait_job(client, response.json()["id"])
    assert [i["status"] for i in job["items"]] == ["failed", "skipped"], job
    assert calls == [1]
    assert max(observed, default=0) <= 128
    assert not list((tmp_path / ".exports" / job["id"]).iterdir())


def test_terminal_discard_pins_download_until_asgi_finishes(tmp_path):
    import asyncio

    client = make_client(tmp_path)
    response = client.post("/api/export/jobs", json=payload(photo(client)))
    job = wait_job(client, response.json()["id"])
    manager = client.app.state.export_jobs
    item = job["items"][0]
    attachment = manager.download(job["id"], item["id"])
    assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 409

    async def send(message):
        pass

    async def receive():
        return {"type": "http.disconnect"}

    asyncio.run(attachment({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, send))
    discarded = client.delete(f"/api/export/jobs/{job['id']}")
    assert discarded.status_code == 204, discarded.text
    assert client.get(item["download_url"]).status_code == 404
    assert client.get(f"/api/export/jobs/{job['id']}").status_code == 404
    assert client.get(f"/api/export/requests/{job['client_request_id']}").status_code == 404
    assert not (tmp_path / ".exports" / job["id"]).exists()
    assert manager.spool.total == 0


def test_restart_removes_only_owned_uuid_scratch(tmp_path):
    client = make_client(tmp_path)
    response = client.post("/api/export/jobs", json=payload(photo(client)))
    job = wait_job(client, response.json()["id"])
    foreign = tmp_path / ".exports" / "not-owned"
    foreign.mkdir()
    (foreign / "keep").write_bytes(b"user file")
    restarted = make_client(tmp_path)
    assert restarted.get(f"/api/export/jobs/{job['id']}").status_code == 404
    assert not (tmp_path / ".exports" / job["id"]).exists()
    assert (foreign / "keep").read_bytes() == b"user file"


def test_retained_history_is_bounded_and_expired_jobs_release_disk(tmp_path):
    from datetime import UTC, datetime, timedelta

    client = make_client(tmp_path)
    record = photo(client)
    jobs = []
    for _ in range(8):
        response = client.post("/api/export/jobs", json=payload(record))
        assert response.status_code == 202
        jobs.append(wait_job(client, response.json()["id"]))
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    manager = client.app.state.export_jobs
    for job in jobs:
        manager.jobs[job["id"]]["public"]["expires_at"] = (
            datetime.now(UTC) - timedelta(seconds=1)
        ).isoformat()
    response = client.post("/api/export/jobs", json=payload(record))
    assert response.status_code == 202
    wait_job(client, response.json()["id"])
    assert len(manager.jobs) == 1
    assert all(not (tmp_path / ".exports" / job["id"]).exists() for job in jobs)


@pytest.mark.parametrize("failure", ["quota", "post_rename", "fsync", "cancel"])
def test_archive_failure_retains_files_cleans_partial_and_retry_without_render(
    tmp_path, monkeypatch, failure
):
    from raw_studio import export_jobs, export_storage

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    manager = client.app.state.export_jobs
    real_publish = manager.spool.publish
    real_spool = manager.spool.spool
    calls = []
    real_decode = export_jobs.decode

    def counted(*args, **kwargs):
        calls.append(1)
        return real_decode(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", counted)
    if failure == "quota":
        monkeypatch.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
    elif failure == "post_rename":

        def fail(staging, final):
            result = real_publish(staging, final)
            if final.name == "archive":
                raise OSError("injected post-rename failure")
            return result

        monkeypatch.setattr(manager.spool, "publish", fail)
    elif failure == "fsync":
        from contextlib import contextmanager

        @contextmanager
        def fail(path, **kwargs):
            with real_spool(path, **kwargs) as stream:
                yield stream
                if kwargs.get("archive"):
                    raise OSError("injected archive sync failure")

        monkeypatch.setattr(manager.spool, "spool", fail)
    else:
        real_write = export_storage.EncoderSink.write

        def cancel(sink, content):
            result = real_write(sink, content)
            if sink.archive:
                manager.cancel(manager.active)
            return result

        monkeypatch.setattr(export_storage.EncoderSink, "write", cancel)
    response = client.post("/api/export/jobs", json=payload(a, b))
    job = wait_job(client, response.json()["id"])
    assert all(i["status"] == "succeeded" for i in job["items"])
    assert job["archive"]["status"] == ("cancelled" if failure == "cancel" else "failed")
    assert job["status"] == ("cancelled" if failure == "cancel" else "succeeded")
    assert not (tmp_path / ".exports" / job["id"] / "archive-staging").exists()
    assert not (tmp_path / ".exports" / job["id"] / "archive").exists()
    assert manager.spool.total == sum(i["bytes"] for i in job["items"])
    monkeypatch.undo()
    monkeypatch.setattr(export_jobs, "decode", counted)
    retry = client.post(f"/api/export/jobs/{job['id']}/archive")
    assert retry.status_code == 202, retry.text
    import time

    deadline = time.monotonic() + 5
    updated = retry.json()
    while updated["archive"]["status"] in {"pending", "running"} and time.monotonic() < deadline:
        time.sleep(0.01)
        updated = client.get(f"/api/export/jobs/{job['id']}").json()
    assert updated["archive"]["status"] == "ready", updated
    assert updated["status"] == job["status"]
    assert calls == [1, 1]
    assert client.get(updated["archive"]["url"]).status_code == 200


def test_failed_cleanup_retains_admission_source_guards_and_can_discard_retry(
    tmp_path, monkeypatch
):
    from raw_studio import export_jobs

    client = make_client(tmp_path)
    record = photo(client)
    manager = client.app.state.export_jobs
    real_remove = manager.spool.remove

    def fail(path):
        if path.name == "staging" and path.exists():
            manager.spool.blocked = True
            raise OSError("injected cleanup denied")
        return real_remove(path)

    monkeypatch.setattr(manager.spool, "remove", fail)
    real_encode = export_jobs.encode_export

    def fail_encode(*args, **kwargs):
        real_encode(*args, **kwargs)
        raise ValueError("injected encode failure")

    monkeypatch.setattr(export_jobs, "encode_export", fail_encode)
    response = client.post("/api/export/jobs", json=payload(record))
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed"
    assert manager.admission.locked() and manager.uses_source(record["id"])
    assert manager.spool.total > 0
    assert client.post("/api/export/jobs", json=payload(record)).status_code == 409
    assert client.delete(f"/api/images/{record['id']}").status_code == 409
    monkeypatch.undo()
    assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 204
    assert manager.spool.total == 0 and not manager.admission.locked()
    assert client.delete(f"/api/images/{record['id']}").status_code == 204


@pytest.mark.parametrize("failure", ["mkdir", "fsync", "rename", "post_rename", "encode"])
def test_item_infrastructure_failure_is_terminal_no_unpublished_artifacts(
    tmp_path, monkeypatch, failure
):

    from raw_studio import export_jobs

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    manager = client.app.state.export_jobs
    if failure == "mkdir":

        def injected(directory):
            raise OSError("injected mkdir")

        monkeypatch.setattr(manager.spool, "create_job", injected)
    elif failure in {"rename", "post_rename"}:
        real = manager.spool.publish

        def injected(*args):
            if failure == "post_rename":
                real(*args)
            raise OSError("injected rename")

        monkeypatch.setattr(manager.spool, "publish", injected)
    elif failure == "fsync":
        real = os.fsync
        seen = []

        def injected(fd):
            if not seen:
                seen.append(1)
                raise OSError("injected fsync")
            return real(fd)

        monkeypatch.setattr(os, "fsync", injected)
    else:
        real = export_jobs.encode_export

        def injected(*args, **kwargs):
            real(*args, **kwargs)
            raise ValueError("injected encoder")

        monkeypatch.setattr(export_jobs, "encode_export", injected)
    response = client.post("/api/export/jobs", json=payload(a, b))
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["counts"]["completed"] == 2, job
    assert job["items"][0]["status"] == "failed"
    assert all(i["download_url"] is None for i in job["items"])
    work = manager.root / job["id"]
    assert not work.exists() or not any(p.name != "archive" for p in work.iterdir())
    assert not manager.admission.locked()


def test_archive_retry_cancel_is_responsive_for_terminal_job(tmp_path, monkeypatch):
    import threading
    import time

    from raw_studio import export_storage

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
        response = client.post("/api/export/jobs", json=payload(a, b))
        job = wait_job(client, response.json()["id"])
    manager = client.app.state.export_jobs
    original_write = export_storage.EncoderSink.write
    entered, release = threading.Event(), threading.Event()

    def held(sink, content):
        if sink.archive and not entered.is_set():
            entered.set()
            assert release.wait(5)
        return original_write(sink, content)

    monkeypatch.setattr(export_storage.EncoderSink, "write", held)
    response = client.post(f"/api/export/jobs/{job['id']}/archive")
    assert response.status_code == 202
    try:
        assert entered.wait(2)
        result = client.post(f"/api/export/jobs/{job['id']}/cancel")
        assert result.json()["cancel_requested"]
        assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 409
    finally:
        release.set()
    deadline = time.monotonic() + 5
    while manager.active and time.monotonic() < deadline:
        time.sleep(0.01)
    updated = client.get(f"/api/export/jobs/{job['id']}").json()
    assert updated["archive"]["status"] == "cancelled"
    assert all(i["status"] == "succeeded" for i in updated["items"])


def test_expiry_does_not_remove_pinned_file_and_disconnect_releases_pin(tmp_path):
    import asyncio
    from datetime import UTC, datetime, timedelta

    client = make_client(tmp_path)
    response = client.post("/api/export/jobs", json=payload(photo(client)))
    job = wait_job(client, response.json()["id"])
    manager = client.app.state.export_jobs
    item = job["items"][0]
    attachment = manager.download(job["id"], item["id"])
    manager.jobs[job["id"]]["public"]["expires_at"] = (
        datetime.now(UTC) - timedelta(seconds=1)
    ).isoformat()
    manager.expire()
    assert (manager.root / job["id"] / item["id"]).exists()

    async def disconnect(message):
        raise OSError("client disconnected before first byte")

    async def receive():
        return {"type": "http.disconnect"}

    from starlette.requests import ClientDisconnect

    with pytest.raises(ClientDisconnect):
        asyncio.run(
            attachment({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, disconnect)
        )
    manager.expire()
    assert not (manager.root / job["id"]).exists()
    assert manager.spool.total == 0


def test_status_cancel_remain_responsive_during_publication_sync(tmp_path, monkeypatch):
    import threading
    import time

    from raw_studio import export_storage

    client = make_client(tmp_path)
    record = photo(client)
    manager = client.app.state.export_jobs
    real = export_storage.sync_directory
    entered, release = threading.Event(), threading.Event()

    def held(path):
        if path.parent == manager.root and not entered.is_set():
            entered.set()
            assert release.wait(5)
        return real(path)

    monkeypatch.setattr(export_storage, "sync_directory", held)
    response = client.post("/api/export/jobs", json=payload(record))
    job_id = response.json()["id"]
    try:
        assert entered.wait(2)
        before = time.monotonic()
        assert client.get(f"/api/export/jobs/{job_id}").status_code == 200
        assert client.post(f"/api/export/jobs/{job_id}/cancel").json()["cancel_requested"]
        assert time.monotonic() - before < 0.5
    finally:
        release.set()
    job = wait_job(client, job_id)
    assert job["status"] == "cancelled" and job["items"][0]["download_url"] is None
    assert manager.spool.total == 0


def test_spool_root_substitution_never_publishes_or_cleans_foreign_files(tmp_path, monkeypatch):
    from raw_studio import export_jobs

    client = make_client(tmp_path / "managed")
    record = photo(client)
    manager = client.app.state.export_jobs
    outside = tmp_path / "outside"
    outside.mkdir()
    real = export_jobs.encode_export
    foreign = []

    def replaced(*args, **kwargs):
        real(*args, **kwargs)
        job_id = manager.active
        item_id = manager.jobs[job_id]["public"]["items"][0]["id"]
        manager.root.rename(tmp_path / "held-exports")
        manager.root.symlink_to(outside, target_is_directory=True)
        work = outside / job_id
        work.mkdir()
        for name in ("staging", item_id):
            path = work / name
            path.write_bytes(b"foreign-original")
            foreign.append(path)

    monkeypatch.setattr(export_jobs, "encode_export", replaced)
    response = client.post("/api/export/jobs", json=payload(record))
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed", job
    assert all(path.read_bytes() == b"foreign-original" for path in foreign)
    assert manager.admission.locked(), "Uncertain owned cleanup must retain admission"


def test_idle_terminal_expiry_runs_without_another_start_request(tmp_path, monkeypatch):
    import time
    from datetime import UTC, datetime, timedelta

    from raw_studio import export_jobs

    monkeypatch.setattr(export_jobs, "JANITOR_INTERVAL", 0.02, raising=False)
    client = make_client(tmp_path)
    response = client.post("/api/export/jobs", json=payload(photo(client)))
    job = wait_job(client, response.json()["id"])
    manager = client.app.state.export_jobs
    manager.jobs[job["id"]]["public"]["expires_at"] = (
        datetime.now(UTC) - timedelta(seconds=1)
    ).isoformat()
    deadline = time.monotonic() + 2
    while (manager.root / job["id"]).exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not (manager.root / job["id"]).exists()
    assert manager.spool.total == 0
    assert client.get(f"/api/export/jobs/{job['id']}").status_code == 404


def test_failed_item_cleanup_retains_heavy_lock(tmp_path, monkeypatch):
    from raw_studio import export_jobs

    client = make_client(tmp_path)
    record = photo(client)
    manager = client.app.state.export_jobs
    real_encode, real_remove = export_jobs.encode_export, manager.spool.remove
    observed = []

    def encode(*args, **kwargs):
        real_encode(*args, **kwargs)
        raise ValueError("injected failure after encoding")

    def remove(path):
        if path.name == "staging" and path.exists():
            observed.append(manager.heavy_lock.locked())
        return real_remove(path)

    monkeypatch.setattr(export_jobs, "encode_export", encode)
    monkeypatch.setattr(manager.spool, "remove", remove)
    response = client.post("/api/export/jobs", json=payload(record))
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed" and observed == [True]


def test_restart_cleanup_bounds_directory_enumeration_before_allocation(tmp_path, monkeypatch):
    from pathlib import Path
    from uuid import uuid4

    from raw_studio.export_storage import ExportStorage, StorageFailure

    root = tmp_path / ".exports"
    work = root / str(uuid4())
    work.mkdir(parents=True)
    for _ in range(300):
        (work / str(uuid4())).touch()
    real = Path.iterdir

    def guarded(path):
        for index, entry in enumerate(real(path)):
            if path == work and index >= 205:
                raise AssertionError("Unbounded startup scratch enumeration")
            yield entry

    monkeypatch.setattr(Path, "iterdir", guarded)
    with pytest.raises(StorageFailure):
        ExportStorage(root).recover()
