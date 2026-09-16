"""Regression tests for independent inspection review findings."""

import asyncio
import threading

import anyio
import httpx
import pytest
from test_api import make_client, upload
from test_detail_api import pattern_bytes


@pytest.mark.parametrize("cancel_at", ["submission", "native"])
@pytest.mark.parametrize("native_failure", [False, True])
def test_direct_task_cancel_keeps_native_admission_until_worker_exits(
    tmp_path, monkeypatch, cancel_at, native_failure
):
    import raw_studio.app as module

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    url = f"/api/images/{record['id']}"
    body = {"x": 0, "y": 0, "width": 32, "height": 32}
    entered, release, exited = threading.Event(), threading.Event(), threading.Event()
    real_payload = module.detail_payload
    real_run_sync = anyio.to_thread.run_sync

    def held_payload(*args, **kwargs):
        entered.set()
        try:
            assert release.wait(10), "test must release native work"
            if native_failure:
                raise OSError("synthetic native failure")
            return real_payload(*args, **kwargs)
        finally:
            exited.set()

    monkeypatch.setattr(module, "detail_payload", held_payload)

    async def scenario():
        submitted, allow_submission = asyncio.Event(), asyncio.Event()

        async def gated_run_sync(func, *args, **kwargs):
            if getattr(func, "__name__", None) == "render_detail":
                submitted.set()
                if cancel_at == "submission":
                    await allow_submission.wait()
            return await real_run_sync(func, *args, **kwargs)

        monkeypatch.setattr(anyio.to_thread, "run_sync", gated_run_sync)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://127.0.0.1:8000"
        ) as http:
            first = asyncio.create_task(http.post(url + "/detail", json=body))
            preview = None
            try:
                with anyio.fail_after(5):
                    await submitted.wait()
                    if cancel_at == "native":
                        while not entered.is_set():
                            await anyio.sleep(0.001)
                for _ in range(3):
                    first.cancel()
                    # Allow cancellation delivery and the cleanup continuation.
                    for _ in range(5):
                        await asyncio.sleep(0)
                    assert module.HEAVY_LOCK.locked(), "cancel released a live native lock"
                    assert not first.done(), "cancellation must wait for native completion"
                with anyio.fail_after(2):
                    busy = await http.post(url + "/detail", json=body)
                    assert busy.status_code == 409
                    assert "Another full-resolution" in busy.json()["detail"]
                    assert (await http.get("/api/images")).status_code == 200
                allow_submission.set()
                with anyio.fail_after(5):
                    while not entered.is_set():
                        await anyio.sleep(0.001)
                preview = asyncio.create_task(http.post(url + "/preview", json={}))
                limiter = anyio.to_thread.current_default_thread_limiter()
                with anyio.fail_after(5):
                    while limiter.borrowed_tokens != 1:
                        await anyio.sleep(0.001)
                assert not preview.done(), "competing native work overlapped cancelled detail"
                assert not exited.is_set()
            finally:
                # Never await a cancelled request before unblocking its worker.
                allow_submission.set()
                release.set()
                tasks = [first] + ([preview] if preview is not None else [])
                results = await asyncio.wait_for(
                    asyncio.gather(*tasks, return_exceptions=True), timeout=5
                )
            assert isinstance(results[0], asyncio.CancelledError)
            assert exited.is_set()
            assert results[1].status_code == 200
            assert not module.HEAVY_LOCK.locked()
            monkeypatch.setattr(module, "detail_payload", real_payload)
            assert (await http.post(url + "/detail", json=body)).status_code == 200

    anyio.run(scenario)


@pytest.mark.parametrize("cache_state", ["fresh", "live", "reopened"])
@pytest.mark.parametrize("before", [False, True])
def test_changed_original_dimensions_require_reimport(tmp_path, cache_state, before):
    from test_detail_api import export_pixels

    client = make_client(tmp_path)
    original = pattern_bytes("star", (200, 150))
    record = upload(client, original).json()
    folder = tmp_path / record["id"]
    metadata = (folder / "metadata.json").read_bytes()
    url = f"/api/images/{record['id']}/detail"
    edits = {"frame": {"crop": {"x": 0.1, "y": 0.1, "width": 0.8, "height": 0.8}}}
    body = {"adjustments": edits, "before": before, "x": 0, "y": 0,
            "width": 32, "height": 32}
    assert client.post(url, json=body).status_code == 200
    replacement = pattern_bytes("halo", (240, 180))
    (folder / "original").write_bytes(replacement)
    if cache_state != "fresh":
        cache = client.app.state.source_cache
        assert cache.load(record["id"], folder / "original", False).shape == (180, 240, 3)
        if cache_state == "reopened":
            cache.discard()
    assert export_pixels(client, record["id"], edits).shape == (144, 192, 3)
    for _ in range(2):
        response = client.post(url, json=body)
        assert response.status_code == 409, "changed dimensions must not silently resample"
        assert response.headers.get("cache-control") == "no-store"
        assert "reimport" in response.json()["detail"].lower()
        assert str(tmp_path) not in response.text
    assert (folder / "metadata.json").read_bytes() == metadata
    assert (folder / "original").read_bytes() == replacement
    assert client.get("/api/images").json() == [record]
    (folder / "original").write_bytes(original)
    assert client.post(url, json=body).status_code == 200


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
def test_changed_master_dimensions_require_reimport(tmp_path, kind):
    import numpy as np
    import tifffile
    from test_detail_api import make_master

    client = make_client(tmp_path)
    record, _ = make_master(client, tmp_path, kind, (200, 150))
    folder = tmp_path / record["id"]
    metadata = (folder / "metadata.json").read_bytes()
    tifffile.imwrite(folder / "master.tif", np.zeros((180, 240, 3), np.float32), photometric="rgb")
    master = (folder / "master.tif").read_bytes()
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"x": 0, "y": 0, "width": 32, "height": 32},
    )
    assert response.status_code == 409, "master geometry must agree with canonical metadata"
    assert "reimport" in response.json()["detail"].lower()
    assert (folder / "metadata.json").read_bytes() == metadata
    assert (folder / "master.tif").read_bytes() == master


@pytest.mark.parametrize("failure,status", [
    ("validation", 422), ("uuid", 422), ("json", 422), ("storage", 500),
    ("decode", 400), ("missing", 404), ("origin", 403), ("oversize", 413),
    ("unexpected", 500),
])
def test_all_detail_errors_are_no_store(tmp_path, monkeypatch, failure, status):
    import raw_studio.app as module
    from fastapi.testclient import TestClient

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    url = f"/api/images/{record['id']}/detail"
    body = {"x": 0, "y": 0, "width": 32, "height": 32}
    kwargs = {"json": body}
    if failure == "validation":
        body["width"] = 1025
    elif failure == "uuid":
        url = "/api/images/not-a-uuid/detail"
    elif failure == "json":
        kwargs = {"content": "{invalid", "headers": {"Content-Type": "application/json"}}
    elif failure in {"storage", "unexpected"}:
        def broken_record(*args):
            error = OSError if failure == "storage" else RuntimeError
            raise error(f"secret source path {tmp_path}")

        monkeypatch.setattr(module, "load_record", broken_record)
    elif failure == "decode":
        (tmp_path / record["id"] / "original").write_bytes(b"damaged image")
    elif failure == "missing":
        (tmp_path / record["id"] / "metadata.json").unlink()
    elif failure == "origin":
        kwargs["headers"] = {"Origin": "http://evil.example"}
    elif failure == "oversize":
        kwargs["headers"] = {"Content-Length": str(65 * 1024)}
    with TestClient(client.app, base_url="http://127.0.0.1:8000",
                    raise_server_exceptions=False) as http:
        response = http.post(url, **kwargs)
    assert response.status_code == status, response.text
    assert response.headers.get("cache-control") == "no-store"
    assert str(tmp_path) not in response.text
    assert "Traceback" not in response.text


def test_detail_no_store_does_not_change_metadata_or_thumbnail_caching(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    assert "cache-control" not in client.get("/api/images").headers
    url = f"/api/images/{record['id']}/thumbnail"
    thumbnail = client.get(url)
    assert thumbnail.status_code == 200
    assert thumbnail.headers["cache-control"] == "private, no-cache, must-revalidate"
    cached = client.get(url, headers={"If-None-Match": thumbnail.headers["etag"]})
    assert cached.status_code == 304
    assert cached.headers["cache-control"] == thumbnail.headers["cache-control"]
