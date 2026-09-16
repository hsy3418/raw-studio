"""Regression coverage for inspection cache integrity and request isolation."""

import os

import numpy as np
import pytest
from test_api import make_client, upload
from test_detail_api import CACHE, export_pixels, pattern_bytes, region_pixels


@pytest.mark.parametrize("close_mapping", [False, True])
@pytest.mark.parametrize("preserve_mtime", [False, True])
def test_same_sized_payload_rewrite_is_rejected(tmp_path, close_mapping, preserve_mtime):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("checker", (200, 150))).json()
    url = f"/api/images/{record['id']}/detail"
    body = {"x": 4, "y": 6, "width": 48, "height": 40}
    expected = export_pixels(client, record["id"], {})
    assert client.post(url, json=body).status_code == 200
    if close_mapping:
        client.app.state.source_cache.discard()
    payload = tmp_path / CACHE / "source.npy"
    previous = payload.stat()
    np.save(payload, np.zeros((150, 200, 3), dtype=np.float32), allow_pickle=False)
    mtime = previous.st_mtime_ns if preserve_mtime else previous.st_mtime_ns + 1_000_000
    os.utime(payload, ns=(previous.st_atime_ns, mtime))
    assert payload.stat().st_size == previous.st_size
    response = client.post(url, json=body)
    assert response.status_code == 200, response.text
    np.testing.assert_array_equal(region_pixels(response.json()), expected[6:46, 4:52])


def test_cache_replacement_never_keeps_two_payloads(tmp_path, monkeypatch):
    import raw_studio.source_cache as module

    client = make_client(tmp_path)
    first = upload(client, pattern_bytes("star", (200, 150))).json()
    second = upload(client, pattern_bytes("halo", (200, 150))).json()
    cache = client.app.state.source_cache
    cache.load(first["id"], tmp_path / first["id"] / "original", False)
    mapping = cache.mapping._mmap
    budget = (tmp_path / CACHE / "source.npy").stat().st_size + 4096
    monkeypatch.setattr(module, "MAX_PAYLOAD_BYTES", budget)
    real_save = module.np.save
    observations = []

    def observe_save(*args, **kwargs):
        real_save(*args, **kwargs)
        observations.append((
            mapping.closed,
            sum(path.stat().st_size for path in (tmp_path / CACHE).glob("*.npy")),
        ))

    monkeypatch.setattr(module.np, "save", observe_save)
    try:
        served = cache.load(second["id"], tmp_path / second["id"] / "original", False)
        np.testing.assert_array_equal(served, module.decode(tmp_path / second["id"] / "original", False))
        assert observations and all(closed for closed, _ in observations)
        assert max(size for _, size in observations) <= budget
    finally:
        cache.discard(remove=True)


@pytest.mark.parametrize("probe", ["detail", "library"])
def test_detail_busy_and_library_bypass_saturated_default_workers(tmp_path, monkeypatch, probe):
    import asyncio
    import threading

    import anyio
    import httpx
    import raw_studio.app as module

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    url = f"/api/images/{record['id']}"
    body = {"x": 0, "y": 0, "width": 32, "height": 32}
    entered, release = threading.Event(), threading.Event()
    real_payload = module.detail_payload

    def slow_payload(*args, **kwargs):
        entered.set()
        assert release.wait(15), "test must release native work"
        return real_payload(*args, **kwargs)

    monkeypatch.setattr(module, "detail_payload", slow_payload)

    async def scenario():
        limiter = anyio.to_thread.current_default_thread_limiter()
        assert limiter.total_tokens == 40
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://127.0.0.1:8000"
        ) as http:
            first = asyncio.create_task(http.post(url + "/detail", json=body))
            previews = []
            try:
                with anyio.fail_after(5):
                    while not entered.is_set():
                        await anyio.sleep(0.01)
                # A held detail owns HEAVY_LOCK. Preview workers block on it;
                # use 40 to saturate the default pool even with detail isolated.
                previews = [asyncio.create_task(http.post(url + "/preview", json={}))
                            for _ in range(40)]
                with anyio.fail_after(5):
                    while limiter.borrowed_tokens != 40:
                        await anyio.sleep(0.01)
                with anyio.fail_after(2):
                    response = await (
                        http.post(url + "/detail", json=body)
                        if probe == "detail" else http.get("/api/images")
                    )
                assert response.status_code == (409 if probe == "detail" else 200)
                if probe == "detail":
                    assert response.headers["cache-control"] == "no-store"
                    assert "retry" in response.json()["detail"].lower()
                else:
                    assert response.json() == [record]
            finally:
                release.set()
                results = await asyncio.gather(first, *previews)
                assert all(response.status_code == 200 for response in results)
            assert (await http.post(url + "/detail", json=body)).status_code == 200

    anyio.run(scenario)
    assert not module.HEAVY_LOCK.locked()


@pytest.mark.parametrize("keep_changing", [False, True])
def test_source_changes_during_decode_are_retried_but_never_cached(tmp_path, monkeypatch, keep_changing):
    import raw_studio.source_cache as module

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    path = tmp_path / record["id"] / "original"
    url = f"/api/images/{record['id']}/detail"
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    real_decode = module.decode
    calls = []

    def changing_decode(*args, **kwargs):
        pixels = real_decode(*args, **kwargs)
        calls.append(True)
        if keep_changing or len(calls) == 1:
            path.write_bytes(pattern_bytes("halo" if len(calls) % 2 else "checker", (200, 150)))
        return pixels

    monkeypatch.setattr(module, "decode", changing_decode)
    response = client.post(url, json=body)
    if keep_changing:
        assert response.status_code == 409, response.text
        assert response.headers["cache-control"] == "no-store"
        assert "retry" in response.json()["detail"].lower()
        assert str(tmp_path) not in response.text
        assert client.app.state.source_cache.mapping is None
        assert not (tmp_path / CACHE / "source.npy").exists()
    else:
        assert response.status_code == 200, response.text
        expected = export_pixels(client, record["id"], {})
        np.testing.assert_array_equal(region_pixels(response.json()), expected[:64, :64])
    assert len(calls) == 2, "one bounded retry, never an unbounded decode loop"
    monkeypatch.setattr(module, "decode", real_decode)
    recovered = client.post(url, json=body)
    assert recovered.status_code == 200, recovered.text
    expected = export_pixels(client, record["id"], {})
    np.testing.assert_array_equal(region_pixels(recovered.json()), expected[:64, :64])
    np.testing.assert_array_equal(
        np.load(tmp_path / CACHE / "source.npy", allow_pickle=False), real_decode(path, False)
    )


@pytest.mark.parametrize("cropped", [False, True])
def test_out_of_bounds_detail_errors_are_no_store(tmp_path, cropped):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    adjustments = {"frame": {"crop": {"x": 0, "y": 0, "width": 0.5, "height": 0.5}}} if cropped else {}
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": adjustments, "x": 90 if cropped else 190,
              "y": 0, "width": 32, "height": 32},
    )
    assert response.status_code == 422, response.text
    assert response.headers.get("cache-control") == "no-store"
    assert str(tmp_path) not in response.text
