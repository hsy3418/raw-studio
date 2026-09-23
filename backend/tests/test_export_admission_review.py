"""Request-identity recovery must cover admission, not just running jobs."""

import copy
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from raw_studio import export_jobs
from test_api import make_client
from test_export_jobs import payload, photo, wait_job


def test_pending_lookup_and_duplicate_ids_are_responsive_during_metadata(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    request = payload(photo(client))
    entered, release = threading.Event(), threading.Event()
    real = export_jobs.load_record

    def held(folder):
        entered.set()
        assert release.wait(5)
        return real(folder)

    monkeypatch.setattr(export_jobs, "load_record", held)
    with ThreadPoolExecutor() as pool:
        original = pool.submit(client.post, "/api/export/jobs", json=request)
        try:
            assert entered.wait(2)
            started = time.monotonic()
            pending = client.get(f"/api/export/requests/{request['client_request_id']}")
            assert pending.status_code == 425, pending.text
            assert int(pending.headers["retry-after"]) >= 1
            assert client.post("/api/export/jobs", json=request).status_code == 425
            different = copy.deepcopy(request)
            different["settings"]["quality"] = 90
            assert client.post("/api/export/jobs", json=different).status_code == 409
            assert time.monotonic() - started < 0.5
        finally:
            release.set()
        response = original.result(5)
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded"
    assert client.post("/api/export/jobs", json=request).json()["id"] == job["id"]
    assert client.post("/api/export/jobs", json=different).status_code == 409
    assert manager.by_request(request["client_request_id"])["id"] == job["id"]


@pytest.mark.parametrize("at", ["unknown", "metadata", "last_metadata", "before_worker", "running"])
def test_cancel_by_request_prevents_untracked_late_start(tmp_path, monkeypatch, at):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    records = [photo(client) for _ in range(2)]
    request = payload(*records)
    request_id = request["client_request_id"]
    entered, release = threading.Event(), threading.Event()
    calls = []
    real_load, real_decode = export_jobs.load_record, export_jobs.decode
    real_schedule = manager.schedule_expiry

    def held_load(folder):
        calls.append(folder.name)
        if len(calls) == (2 if at == "last_metadata" else 1):
            entered.set()
            assert release.wait(5)
        return real_load(folder)

    def held_schedule():
        entered.set()
        assert release.wait(5)
        return real_schedule()

    def held_decode(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return real_decode(*args, **kwargs)

    if at in {"metadata", "last_metadata"}:
        monkeypatch.setattr(export_jobs, "load_record", held_load)
    elif at == "before_worker":
        monkeypatch.setattr(manager, "schedule_expiry", held_schedule)
    elif at == "running":
        monkeypatch.setattr(export_jobs, "decode", held_decode)
    with ThreadPoolExecutor() as pool:
        original = (
            None if at == "unknown" else pool.submit(client.post, "/api/export/jobs", json=request)
        )
        try:
            if original:
                assert entered.wait(2)
            started = time.monotonic()
            acknowledgement = client.post(f"/api/export/requests/{request_id}/cancel")
            assert acknowledgement.status_code == 200, acknowledgement.text
            ack = acknowledgement.json()
            assert set(ack) == {"request_id", "cancelled", "job"}
            assert ack["request_id"] == request_id and ack["cancelled"] is True
            repeated = client.post(f"/api/export/requests/{request_id}/cancel")
            assert repeated.status_code == 200
            if at in {"unknown", "metadata", "last_metadata"}:
                assert ack["job"] is None
                assert client.get(f"/api/export/requests/{request_id}").status_code == 410
            else:
                assert ack["job"]["client_request_id"] == request_id
                assert ack["job"]["cancel_requested"]
            assert time.monotonic() - started < 0.5
        finally:
            release.set()
        response = original.result(5) if original else client.post("/api/export/jobs", json=request)
    if at in {"unknown", "metadata", "last_metadata"}:
        assert response.status_code == 410, response.text
        assert not manager.jobs and not manager.requests
        assert not manager.pending_requests
        assert not manager.protected and manager.active is None
        assert not manager.admission.locked()
        assert len(calls) == {"unknown": 0, "metadata": 1, "last_metadata": 2}[at]
        assert not manager.root.exists()
    else:
        assert response.status_code == 202
        job = wait_job(client, response.json()["id"])
        assert job["status"] == "cancelled"
        assert not job["counts"]["succeeded"]
        assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 204
    assert client.post("/api/export/jobs", json=request).status_code == 410
    accepted = client.post("/api/export/jobs", json=payload(*records))
    assert accepted.status_code == 202
    wait_job(client, accepted.json()["id"])


def test_cancel_markers_bounded_idempotent_and_retained_for_one_hour(tmp_path, monkeypatch):
    from datetime import UTC, datetime, timedelta

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    request = payload(photo(client))
    ids = [request["client_request_id"], *[str(uuid4()) for _ in range(199)]]
    now = datetime.now(UTC)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return now

    monkeypatch.setattr(export_jobs, "datetime", Clock)
    with ThreadPoolExecutor(max_workers=8) as pool:
        acknowledgements = list(pool.map(manager.cancel_request, ids))
    assert all(ack["cancelled"] and ack["job"] is None for ack in acknowledgements)
    assert len(manager.cancelled_requests) == 200
    extra = str(uuid4())
    rejected = client.post(f"/api/export/requests/{extra}/cancel")
    assert rejected.status_code == 409
    assert extra not in manager.cancelled_requests
    assert set(manager.cancelled_requests) == set(ids)
    now += timedelta(minutes=59, seconds=59)
    assert client.get(f"/api/export/requests/{ids[0]}").status_code == 410
    assert client.post("/api/export/jobs", json=request).status_code == 410
    assert client.post(f"/api/export/requests/{ids[0]}/cancel").status_code == 200
    now += timedelta(seconds=2)
    # A repeated positive acknowledgement renews that ID, not every marker.
    assert client.get(f"/api/export/requests/{ids[0]}").status_code == 410
    assert client.get(f"/api/export/requests/{ids[1]}").status_code == 404
    assert client.post(f"/api/export/requests/{extra}/cancel").status_code == 200
    assert set(manager.cancelled_requests) == {ids[0], extra}
    now += timedelta(hours=1)
    accepted = client.post("/api/export/jobs", json=request)
    assert accepted.status_code == 202
    wait_job(client, accepted.json()["id"])


@pytest.mark.parametrize("boundary", ["expiry", "names", "launch_failure"])
def test_cancel_admission_boundaries_never_lose_acknowledged_identity(
    tmp_path, monkeypatch, boundary
):
    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    request = payload(photo(client))
    request_id = request["client_request_id"]
    entered, release = threading.Event(), threading.Event()
    real_names = export_jobs.output_names

    def held(*args):
        entered.set()
        assert release.wait(5)
        if boundary == "launch_failure":
            raise RuntimeError("worker unavailable after cancellation acknowledgement")
        if boundary == "names":
            return real_names(*args)

    if boundary == "expiry":
        monkeypatch.setattr(manager, "expire", held)
    elif boundary == "names":
        monkeypatch.setattr(export_jobs, "output_names", held)
    else:
        monkeypatch.setattr(manager, "schedule_expiry", held)
    with ThreadPoolExecutor() as pool:
        original = pool.submit(client.post, "/api/export/jobs", json=request)
        try:
            assert entered.wait(2)
            lookup = client.get(f"/api/export/requests/{request_id}")
            assert lookup.status_code == (200 if boundary == "launch_failure" else 425)
            cancel = client.post(f"/api/export/requests/{request_id}/cancel")
            assert cancel.status_code == 200
        finally:
            release.set()
        result = original.result(5)
    assert result.status_code == (503 if boundary == "launch_failure" else 410)
    assert client.get(f"/api/export/requests/{request_id}").status_code == 410
    assert client.post("/api/export/jobs", json=request).status_code == 410
    assert not manager.pending_requests and not manager.requests and not manager.jobs
    assert not manager.admission.locked() and not manager.protected and manager.active is None
    assert not manager.root.exists()


@pytest.mark.parametrize("failure", ["metadata", "thread", "identity", "busy"])
def test_rejected_admission_releases_only_its_own_registry_and_protections(
    tmp_path, monkeypatch, failure
):
    client = make_client(tmp_path)
    client._transport.raise_server_exceptions = False
    manager = client.app.state.export_jobs
    record = photo(client)
    request = payload(record)
    real_start = threading.Thread.start

    def fail(*args):
        raise RuntimeError("admission failure")

    def start(thread):
        if getattr(thread, "_target", None) == manager.run:
            fail()
        return real_start(thread)

    with monkeypatch.context() as patcher:
        if failure == "metadata":
            patcher.setattr(export_jobs, "load_record", fail)
        elif failure == "thread":
            patcher.setattr(threading.Thread, "start", start)
        elif failure == "identity":
            patcher.setattr(export_jobs, "uuid4", fail)
        else:
            manager.admission.acquire()
        response = client.post("/api/export/jobs", json=request)
        assert response.status_code == (409 if failure == "busy" else 503)
        assert manager.admission.locked() == (failure == "busy")
        assert not manager.pending_requests and not manager.jobs and not manager.requests
        assert not manager.protected and manager.active is None
        if failure == "busy":
            manager.admission.release()
    assert client.get(f"/api/export/requests/{request['client_request_id']}").status_code == 404
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202
    wait_job(client, response.json()["id"])


def test_simultaneous_start_and_cancel_never_acknowledges_untracked_work(tmp_path):
    from fastapi import HTTPException
    from raw_studio.export_models import ExportJobRequest

    client = make_client(tmp_path)
    manager = client.app.state.export_jobs
    record = photo(client)
    with ThreadPoolExecutor(max_workers=2) as pool:
        for _ in range(20):
            request = ExportJobRequest.model_validate(payload(record))
            request_id = str(request.client_request_id)
            barrier = threading.Barrier(2)

            def start(barrier=barrier, request=request):
                barrier.wait(timeout=5)
                try:
                    return manager.start(request)
                except HTTPException as exc:
                    assert exc.status_code == 410
                    return None

            def cancel(barrier=barrier, request_id=request_id):
                barrier.wait(timeout=5)
                return manager.cancel_request(request_id)

            original, cancellation = pool.submit(start), pool.submit(cancel)
            result, ack = original.result(5), cancellation.result(5)
            assert ack["cancelled"]
            if ack["job"] is None:
                assert result is None
                assert not manager.jobs
            else:
                assert result["id"] == ack["job"]["id"]
                job = wait_job(client, result["id"])
                assert job["status"] == "cancelled"
                manager.discard(job["id"])
            assert not manager.pending_requests and not manager.requests
            assert not manager.protected and not manager.admission.locked()
            assert client.get(f"/api/export/requests/{request_id}").status_code == 410
