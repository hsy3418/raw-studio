"""Thumbnail contract exercised with synthetic pixels, not camera RAWs."""

from io import BytesIO

import numpy as np
import pytest
from PIL import Image, ImageCms
from raw_studio.imaging import render
from raw_studio.models import Adjustments
from raw_studio.storage import save_record
from test_api import image_bytes, make_client, upload


@pytest.mark.parametrize("kind", ["original", "hdr", "focus", "noise"])
@pytest.mark.parametrize("size", [(960, 480), (480, 960), (12, 8)])
def test_thumbnail_saved_edits_from_preview_only(tmp_path, monkeypatch, kind, size):
    from raw_studio import app as app_module

    client = make_client(tmp_path)
    exif = Image.Exif()
    exif[0x010E] = "PRIVATE source metadata"
    record = upload(client, image_bytes(size=size, exif=exif)).json()
    folder = tmp_path / record["id"]
    record["kind"] = kind
    record["is_raw"] = kind == "original"
    record["adjustments"] = Adjustments(
        exposure=0.75, temperature=20, tone_mapping="reinhard" if kind == "hdr" else "none"
    ).model_dump()
    save_record(folder, record)
    (folder / "original").unlink()

    def no_decode(*args, **kwargs):
        pytest.fail("Thumbnail decoded the original instead of the stored preview")

    monkeypatch.setattr(app_module, "decode", no_decode)
    response = client.get(f"/api/images/{record['id']}/thumbnail")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "image/jpeg"
    with Image.open(BytesIO(response.content)) as image:
        scale = min(1, 320 / max(size))
        assert image.size == tuple(max(1, round(value * scale)) for value in size)
        assert image.format == "JPEG"
        assert not image.getexif()
        assert b"PRIVATE" not in response.content
        profile = ImageCms.ImageCmsProfile(BytesIO(image.info["icc_profile"]))
        assert "sRGB" in ImageCms.getProfileName(profile)
        expected = render(np.load(folder / "preview.npy"), Adjustments(**record["adjustments"]))
        np.testing.assert_allclose(image.getpixel((0, 0)), expected[0, 0], atol=3)


def test_cache_persists_across_app_restart_with_single_entry(tmp_path, monkeypatch):
    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    initial_files = set(folder.iterdir())
    url = f"/api/images/{record['id']}/thumbnail"
    first = client.get(url)
    assert first.status_code == 200

    def no_render(*args):
        pytest.fail("Unchanged thumbnail must use its persistent cache")

    monkeypatch.setattr(thumbnails, "render_thumbnail", no_render)
    restarted = make_client(tmp_path)
    for version in range(12):
        response = restarted.get(url, params={"v": version, "path": "../../private"})
        assert response.status_code == 200
        assert response.content == first.content
    added = set(folder.iterdir()) - initial_files
    assert len(added) == 1
    assert not list(folder.glob("*.tmp"))


def test_cache_invalidates_saved_edits_but_not_draft_previews(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    first = client.get(url + "/thumbnail").content
    baseline_files = set((tmp_path / record["id"]).iterdir())
    client.post(url + "/preview", json={"exposure": 2}).raise_for_status()
    assert client.get(url + "/thumbnail").content == first
    previous = first
    for exposure in [0.25, 0.5, 1, 1.5]:
        client.put(url + "/adjustments", json={"exposure": exposure}).raise_for_status()
        response = client.get(url + "/thumbnail?v=same-old-client-token")
        assert response.status_code == 200
        assert response.content != previous
        previous = response.content
        assert set((tmp_path / record["id"]).iterdir()) == baseline_files


def test_private_revalidation_never_returns_stale_or_deleted_content(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    first = client.get(url + "/thumbnail")
    assert first.headers.get("cache-control") == "private, no-cache, must-revalidate"
    assert first.headers.get("cross-origin-resource-policy") == "same-origin"
    assert first.headers.get("x-content-type-options") == "nosniff"
    etag = first.headers["etag"]
    for condition in [etag, "W/" + etag, '"unrelated", ' + etag, "*"]:
        response = client.get(url + "/thumbnail", headers={"If-None-Match": condition})
        assert response.status_code == 304
        assert response.content == b""
        assert response.headers["etag"] == etag
        assert response.headers["cache-control"] == first.headers["cache-control"]
    client.put(url + "/adjustments", json={"exposure": 1}).raise_for_status()
    changed = client.get(url + "/thumbnail", headers={"If-None-Match": etag})
    assert changed.status_code == 200
    assert changed.headers["etag"] != etag
    assert changed.content != first.content
    client.delete(url).raise_for_status()
    deleted = client.get(url + "/thumbnail", headers={"If-None-Match": changed.headers["etag"]})
    assert deleted.status_code == 404
    assert deleted.headers["cache-control"] == "no-store"


def test_thumbnail_workers_are_bounded_and_independent_of_heavy_work(tmp_path, monkeypatch):
    import asyncio
    import threading

    import httpx
    from raw_studio import thumbnails
    from raw_studio.app import HEAVY_LOCK

    client = make_client(tmp_path)
    records = [upload(client).json() for _ in range(8)]
    release = threading.Event()
    two_started = threading.Event()
    guard = threading.Lock()
    active = peak = 0
    original_render = thumbnails.render_thumbnail

    def slow_render(*args):
        nonlocal active, peak
        with guard:
            active += 1
            peak = max(active, peak)
            if active >= 2:
                two_started.set()
        try:
            assert release.wait(5), "Test did not release thumbnail workers"
            return original_render(*args)
        finally:
            with guard:
                active -= 1

    monkeypatch.setattr(thumbnails, "render_thumbnail", slow_render)

    async def exercise():
        import anyio.to_thread

        # Leave only two default request threads: queued thumbnail requests must
        # not consume them while waiting for their independent worker budget.
        anyio.to_thread.current_default_thread_limiter().total_tokens = 2
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://127.0.0.1:8000"
        ) as api:
            tasks = []
            try:
                with HEAVY_LOCK:
                    tasks = [
                        asyncio.create_task(api.get(f"/api/images/{record['id']}/thumbnail"))
                        for record in records
                    ]
                    assert await asyncio.to_thread(two_started.wait, 2)
                    listing = await asyncio.wait_for(api.get("/api/images"), timeout=1)
                    assert len(listing.json()) == len(records)
                    release.set()
                    responses = await asyncio.wait_for(asyncio.gather(*tasks), timeout=3)
                    assert all(response.status_code == 200 for response in responses)
            finally:
                release.set()
                await asyncio.gather(*tasks, return_exceptions=True)
        assert peak == 2

    asyncio.run(exercise())


def test_edit_during_thumbnail_render_cannot_publish_stale_pixels(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    started, release = Event(), Event()
    original_render = thumbnails.render_thumbnail
    calls = 0

    def paused_render(*args):
        nonlocal calls
        calls += 1
        result = original_render(*args)
        if calls == 1:
            started.set()
            assert release.wait(5)
        return result

    monkeypatch.setattr(thumbnails, "render_thumbnail", paused_render)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(client.get, url + "/thumbnail")
        try:
            assert started.wait(2)
            client.put(url + "/adjustments", json={"exposure": 1}).raise_for_status()
        finally:
            release.set()
        response = future.result(timeout=3)
    assert response.status_code == 200
    with Image.open(BytesIO(response.content)) as output:
        assert abs(output.getpixel((0, 0))[0] - 90) <= 3
    assert calls == 2
    assert client.get(url + "/thumbnail").content == response.content
    assert calls == 2


def test_delete_during_cache_read_does_not_return_deleted_pixels(tmp_path, monkeypatch):
    from pathlib import Path

    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    client.get(url + "/thumbnail").raise_for_status()
    original_read = Path.read_bytes

    def delete_after_read(path):
        content = original_read(path)
        if path.name == "thumbnail.cache":
            client.delete(url).raise_for_status()
        return content

    monkeypatch.setattr(Path, "read_bytes", delete_after_read)
    response = client.get(url + "/thumbnail")
    assert response.status_code == 404
    assert not (tmp_path / record["id"]).exists()


@pytest.mark.parametrize("mutation", ["delete", "save"])
def test_mutation_serializes_with_atomic_cache_publication(tmp_path, monkeypatch, mutation):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    publishing, release = Event(), Event()
    replace = thumbnails.os.replace

    def paused_replace(source, target):
        if target.name == "thumbnail.cache":
            publishing.set()
            assert release.wait(5)
        return replace(source, target)

    monkeypatch.setattr(thumbnails.os, "replace", paused_replace)
    with ThreadPoolExecutor(max_workers=2) as pool:
        thumbnail = pool.submit(client.get, url + "/thumbnail")
        try:
            assert publishing.wait(2)
            deletion = (
                pool.submit(client.delete, url)
                if mutation == "delete"
                else pool.submit(client.put, url + "/adjustments", json={"exposure": 1})
            )
            try:
                deletion.result(timeout=0.2)
                deleted_during_publication = True
            except TimeoutError:
                deleted_during_publication = False
        finally:
            release.set()
        assert thumbnail.result(timeout=3).status_code in {200, 404}
        assert deletion.result(timeout=3).status_code == (204 if mutation == "delete" else 200)
    assert not deleted_during_publication, "Mutation interleaved with atomic cache publication"
    if mutation == "delete":
        assert not (tmp_path / record["id"]).exists()
    else:
        refreshed = client.get(url + "/thumbnail")
        assert refreshed.status_code == 200
        with Image.open(BytesIO(refreshed.content)) as output:
            assert abs(output.getpixel((0, 0))[0] - 90) <= 3


def test_delete_during_render_returns_missing_without_resurrection(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    started, release = Event(), Event()
    render_thumbnail = thumbnails.render_thumbnail

    def paused_render(*args):
        result = render_thumbnail(*args)
        started.set()
        assert release.wait(5)
        return result

    monkeypatch.setattr(thumbnails, "render_thumbnail", paused_render)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(client.get, url + "/thumbnail")
        try:
            assert started.wait(2)
            assert client.delete(url).status_code == 204
        finally:
            release.set()
        response = future.result(timeout=3)
    assert response.status_code == 404
    assert not (tmp_path / record["id"]).exists()
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize(
    "image_id,status",
    [
        ("not-an-id", 422),
        ("00000000-0000-4000-8000-000000000000", 404),
        ("..%2F..%2Fprivate", 404),
    ],
)
def test_thumbnail_rejects_path_access_and_missing_ids(tmp_path, image_id, status):
    client = make_client(tmp_path)
    response = client.get(f"/api/images/{image_id}/thumbnail")
    assert response.status_code == status
    assert str(tmp_path) not in response.text
    assert not list(tmp_path.iterdir())


def test_failed_cache_replace_preserves_previous_bytes_and_cleans_temp(tmp_path, monkeypatch):
    import errno

    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    url = f"/api/images/{record['id']}"
    first = client.get(url + "/thumbnail")
    first.raise_for_status()
    before = (folder / "thumbnail.cache").read_bytes()
    client.put(url + "/adjustments", json={"exposure": 1}).raise_for_status()

    def fail_replace(*args):
        raise OSError(errno.ENOSPC, "Private directory: " + str(tmp_path))

    with monkeypatch.context() as patcher:
        patcher.setattr(thumbnails.os, "replace", fail_replace)
        response = client.get(url + "/thumbnail")
    assert response.status_code == 500
    assert str(tmp_path) not in response.text
    assert (folder / "thumbnail.cache").read_bytes() == before
    assert not list(folder.glob("*.tmp"))
    retry = client.get(url + "/thumbnail")
    assert retry.status_code == 200
    assert retry.content != first.content


def test_continuously_changing_edits_have_bounded_retry(tmp_path, monkeypatch):
    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    render_thumbnail = thumbnails.render_thumbnail
    calls = 0

    def changed_each_render(folder, record):
        nonlocal calls
        content = render_thumbnail(folder, record)
        calls += 1
        record["adjustments"]["exposure"] += 0.25
        save_record(folder, record)
        return content

    monkeypatch.setattr(thumbnails, "render_thumbnail", changed_each_render)
    response = client.get(f"/api/images/{record['id']}/thumbnail")
    assert response.status_code == 503
    assert response.headers["retry-after"] == "1"
    assert response.headers["cache-control"] == "no-store"
    assert calls == 2
    assert not (folder / "thumbnail.cache").exists()


def test_interrupted_cache_write_does_not_accumulate_orphan_temps(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    # A process can die before finally runs. Reuse one bounded staging slot.
    (folder / "thumbnail.tmp").write_bytes(b"interrupted write")
    response = client.get(f"/api/images/{record['id']}/thumbnail")
    assert response.status_code == 200
    assert not list(folder.glob("*.tmp"))
    assert len(list(folder.glob("thumbnail.*"))) == 1
    assert (folder / "thumbnail.cache").stat().st_mode & 0o077 == 0
