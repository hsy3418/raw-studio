"""Lifecycle review regressions beyond the initial vertical tracer bullets."""

import threading

from raw_studio import export_jobs, export_storage
from test_api import make_client
from test_export_jobs import payload, photo, wait_job


def test_status_and_recovery_responses_are_not_cacheable(tmp_path):
    client = make_client(tmp_path)
    request = payload(photo(client))
    response = client.post("/api/export/jobs", json=request)
    job = wait_job(client, response.json()["id"])
    for url in (
        f"/api/export/jobs/{job['id']}",
        f"/api/export/requests/{request['client_request_id']}",
    ):
        assert client.get(url).headers.get("cache-control") == "no-store"


def test_cancel_second_photo_retains_first_and_skips_rest(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    records = [photo(client, f"{i}.png") for i in range(3)]
    real = export_jobs.decode
    calls = []
    entered, release = threading.Event(), threading.Event()

    def held(*args, **kwargs):
        calls.append(1)
        if len(calls) == 2:
            entered.set()
            assert release.wait(5)
        return real(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", held)
    response = client.post("/api/export/jobs", json=payload(*records))
    job_id = response.json()["id"]
    try:
        assert entered.wait(2)
        client.post(f"/api/export/jobs/{job_id}/cancel").raise_for_status()
    finally:
        release.set()
    job = wait_job(client, job_id)
    assert job["status"] == "cancelled"
    assert [i["status"] for i in job["items"]] == ["succeeded", "cancelled", "skipped"]
    assert client.get(job["items"][0]["download_url"]).status_code == 200
    assert calls == [1, 1]


def test_running_idempotency_returns_same_frozen_job(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    record = photo(client)
    request = payload(record)
    entered, release = threading.Event(), threading.Event()
    real = export_jobs.decode

    def held(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return real(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", held)
    response = client.post("/api/export/jobs", json=request)
    try:
        assert entered.wait(2)
        repeated = client.post("/api/export/jobs", json=request)
        assert repeated.status_code == 202 and repeated.json()["id"] == response.json()["id"]
    finally:
        release.set()
    assert wait_job(client, response.json()["id"])["status"] == "succeeded"


def test_global_quota_counts_zip_duplication_but_retains_image_results(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    legacy = client.post(
        f"/api/images/{a['id']}/export", json={"format": "png", "adjustments": a["adjustments"]}
    )
    limit = 2 * len(legacy.content) + 100
    monkeypatch.setattr(export_storage, "MAX_GLOBAL_BYTES", limit)
    response = client.post("/api/export/jobs", json=payload(a, b))
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded"
    assert job["archive"]["status"] == "failed"
    assert (
        client.app.state.export_jobs.spool.total == sum(i["bytes"] for i in job["items"]) <= limit
    )


def test_per_job_quota_counts_published_plus_current_staging(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    records = [photo(client) for _ in range(3)]
    legacy = client.post(
        f"/api/images/{records[0]['id']}/export",
        json={"format": "png", "adjustments": records[0]["adjustments"]},
    )
    monkeypatch.setattr(export_storage, "MAX_JOB_BYTES", len(legacy.content) + 100)
    response = client.post("/api/export/jobs", json=payload(*records))
    job = wait_job(client, response.json()["id"])
    assert [i["status"] for i in job["items"]] == ["succeeded", "failed", "skipped"]
    assert job["status"] == "partial"


def test_streamed_body_bound_and_nonfinite_schema(tmp_path):
    import json

    client = make_client(tmp_path)
    request = payload(photo(client))

    def chunks():
        for _ in range(33):
            yield b" " * (64 * 1024)

    response = client.post(
        "/api/export/jobs", content=chunks(), headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 413, response.text
    request["items"][0]["adjustments"]["exposure"] = float("nan")
    response = client.post(
        "/api/export/jobs",
        content=json.dumps(request),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422


def test_archive_worker_launch_failure_releases_reservation_and_keeps_files(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    client._transport.raise_server_exceptions = False
    a, b = photo(client), photo(client)
    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
        response = client.post("/api/export/jobs", json=payload(a, b))
        job = wait_job(client, response.json()["id"])
    manager = client.app.state.export_jobs
    real = threading.Thread.start

    def fail(thread):
        if getattr(getattr(thread, "_target", None), "__name__", "") == "worker":
            raise RuntimeError("archive worker unavailable")
        return real(thread)

    monkeypatch.setattr(threading.Thread, "start", fail)
    response = client.post(f"/api/export/jobs/{job['id']}/archive")
    assert response.status_code == 503
    assert not manager.admission.locked() and manager.active is None
    assert manager.get(job["id"])["archive"]["status"] == "failed"
    assert all(client.get(i["download_url"]).status_code == 200 for i in job["items"])


def test_archive_retry_cleanup_failure_keeps_reservation_until_explicit_discard(
    tmp_path, monkeypatch
):
    import time

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    with monkeypatch.context() as patcher:
        patcher.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
        response = client.post("/api/export/jobs", json=payload(a, b))
        job = wait_job(client, response.json()["id"])
    manager = client.app.state.export_jobs
    real_remove = manager.spool.remove

    def failed_remove(path):
        if path.name == "archive-staging" and path.exists():
            manager.spool.blocked = True
            raise OSError("archive cleanup denied")
        return real_remove(path)

    monkeypatch.setattr(manager.spool, "remove", failed_remove)
    monkeypatch.setattr(export_storage, "MAX_ARCHIVE_BYTES", 100)
    response = client.post(f"/api/export/jobs/{job['id']}/archive")
    assert response.status_code == 202
    deadline = time.monotonic() + 5
    while not manager.spool.blocked and time.monotonic() < deadline:
        time.sleep(0.01)
    assert manager.spool.blocked
    # The worker has published a cleanup-failed state before it may release anything.
    deadline = time.monotonic() + 5
    while not manager.jobs[job["id"]].get("cleanup_failed") and time.monotonic() < deadline:
        time.sleep(0.01)
    assert manager.admission.locked() and manager.jobs[job["id"]].get("cleanup_failed")
    monkeypatch.undo()
    assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 204
    assert not manager.admission.locked()
