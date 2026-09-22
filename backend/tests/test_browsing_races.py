import errno
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from test_api import image_bytes
from test_browsing_previews import setup_photo


@pytest.mark.parametrize("warm", [False, True])
@pytest.mark.parametrize("mutation", ["inplace", "replace", "symlink", "parent", "disconnect"])
def test_browsing_source_races_never_publish_or_claim_offline(
    tmp_path, monkeypatch, warm, mutation
):
    from raw_studio import sources

    client, root, _, url = setup_photo(tmp_path)
    cache = client.app.state.browsing_cache
    photo = root / "photo.png"
    if warm:
        assert client.get(url + "/thumbnail", params={"path": photo.name}).status_code == 200
    original = sources.fingerprint_fd
    calls = 0

    def mutate(fd):
        nonlocal calls
        calls += 1
        if calls == 2:
            if mutation == "inplace":
                photo.write_bytes(image_bytes(color=(200, 20, 10)))
            elif mutation in {"replace", "symlink"}:
                photo.rename(root / "old.png")
                if mutation == "replace":
                    photo.write_bytes(image_bytes())
                else:
                    photo.symlink_to(root / "old.png")
            else:
                root.rename(tmp_path / "Moved")
                if mutation == "parent":
                    root.symlink_to(tmp_path / "Moved", target_is_directory=True)
        return original(fd)

    monkeypatch.setattr(sources, "fingerprint_fd", mutate)
    response = client.get(url + "/thumbnail", params={"path": photo.name})
    assert response.status_code in {400, 409}, response.text
    assert response.headers.get("x-source-status") != "offline"
    assert cache.byte_count == 0 and not cache.entries
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize("indexed", [False, True])
def test_resource_exhaustion_is_not_an_offline_cache_hit(tmp_path, monkeypatch, indexed):
    from raw_studio import sources

    client, _, _, url = setup_photo(tmp_path)
    if indexed:
        assert client.post(url + "/open", json={"path": "photo.png"}).status_code == 200
    assert client.get(url + "/thumbnail", params={"path": "photo.png"}).status_code == 200
    original = sources.os.open

    def fail(path, *args, **kwargs):
        if path == "photo.png":
            raise OSError(errno.EMFILE, "too many open files")
        return original(path, *args, **kwargs)

    monkeypatch.setattr(sources.os, "open", fail)
    response = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert response.status_code != 200
    assert response.headers.get("x-source-status") != "offline"


def test_indexed_source_disappearing_during_render_is_not_offline_success(tmp_path, monkeypatch):
    from raw_studio import thumbnails

    client, root, _, url = setup_photo(tmp_path)
    assert client.post(url + "/open", json={"path": "photo.png"}).status_code == 200
    render = thumbnails.render_thumbnail

    def disappear(*args):
        content = render(*args)
        root.rename(root.with_name("Offline"))
        return content

    monkeypatch.setattr(thumbnails, "render_thumbnail", disappear)
    response = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert response.status_code == 409
    assert response.headers.get("x-source-status") != "offline"


def test_preview_does_not_wait_on_heavy_publication_stripes(tmp_path, monkeypatch):
    from contextlib import ExitStack

    from raw_studio import browsing_previews, storage

    client, _, _, url = setup_photo(tmp_path)
    started = Event()
    render = browsing_previews.render_browsing_preview

    def observed(*args):
        started.set()
        return render(*args)

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", observed)
    with ThreadPoolExecutor() as pool:
        with ExitStack() as held:
            # A heavy prepare holds an image publication stripe throughout RAW
            # decoding. Force all hash collisions to test independence reliably.
            for lock in storage._IMAGE_LOCKS:
                held.enter_context(lock)
            pending = pool.submit(client.get, url + "/thumbnail", params={"path": "photo.png"})
            independent = started.wait(1)
        assert pending.result(timeout=5).status_code == 200
    assert independent, "quick preview queued behind a heavy preparation's stripe"


def test_open_can_complete_during_browsing_render_without_stale_publication(tmp_path, monkeypatch):
    from raw_studio import browsing_previews

    client, _, _, url = setup_photo(tmp_path)
    started, release = Event(), Event()
    render = browsing_previews.render_browsing_preview

    def pause(*args):
        content = render(*args)
        started.set()
        assert release.wait(5)
        return content

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", pause)
    with ThreadPoolExecutor() as pool:
        pending = pool.submit(client.get, url + "/thumbnail", params={"path": "photo.png"})
        try:
            assert started.wait(3)
            opened = pool.submit(client.post, url + "/open", json={"path": "photo.png"})
            assert opened.result(timeout=1).status_code == 200
        finally:
            release.set()
        stale = pending.result(timeout=5)
    assert stale.status_code == 200, stale.text
    assert stale.headers.get("x-thumbnail-kind") == "saved-edits"
    assert not client.app.state.browsing_cache.entries
    assert (
        client.get(url + "/thumbnail", params={"path": "photo.png"}).headers["x-thumbnail-kind"]
        == "saved-edits"
    )


def test_preview_workers_are_two_independent_of_heavy_preparation(tmp_path, monkeypatch):
    import asyncio
    import threading

    import httpx
    from raw_studio import browsing_previews
    from raw_studio.app import HEAVY_LOCK

    client, root, _, url = setup_photo(tmp_path)
    for name in ["second.png", "third.png"]:
        (root / name).write_bytes(image_bytes())
    render = browsing_previews.render_browsing_preview
    # Different keys must not accidentally serialize due to hash collisions.
    monkeypatch.setattr(browsing_previews, "hash", lambda _: 0, raising=False)
    release, two_started = Event(), Event()
    guard = threading.Lock()
    active = maximum = calls = 0

    def pause(*args):
        nonlocal active, maximum, calls
        with guard:
            active += 1
            calls += 1
            maximum = max(maximum, active)
            if active == 2:
                two_started.set()
        assert release.wait(5)
        try:
            return render(*args)
        finally:
            with guard:
                active -= 1

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", pause)

    async def requests():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://127.0.0.1:8000"
        ) as async_client:
            return await asyncio.gather(
                *[
                    async_client.get(url + "/thumbnail", params={"path": name})
                    for name in ["photo.png", "second.png", "third.png"]
                ]
            )

    with ThreadPoolExecutor() as pool, HEAVY_LOCK:
        pending = pool.submit(asyncio.run, requests())
        try:
            assert two_started.wait(3), "quick previews queued behind heavy work or each other"
            assert maximum == 2 and calls == 2
            assert client.get("/api/images").json() == []
        finally:
            release.set()
        responses = pending.result(timeout=5)
    assert all(response.status_code == 200 for response in responses)
    assert maximum == 2 and calls == 3


def test_discard_during_render_prevents_late_publication(tmp_path, monkeypatch):
    from raw_studio import browsing_previews

    client, _, _, url = setup_photo(tmp_path)
    cache = client.app.state.browsing_cache
    render = browsing_previews.render_browsing_preview
    started, release = Event(), Event()

    def pause(*args):
        content = render(*args)
        started.set()
        assert release.wait(5)
        return content

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", pause)
    with ThreadPoolExecutor() as pool:
        pending = pool.submit(client.get, url + "/thumbnail", params={"path": "photo.png"})
        try:
            assert started.wait(3)
            cache.discard(url.rsplit("/", 1)[1], "photo.png")
        finally:
            release.set()
        assert pending.result(timeout=5).status_code == 503
    assert not cache.entries and cache.byte_count == 0


def test_same_key_singleflight_publishes_one_preview(tmp_path, monkeypatch):
    from raw_studio import browsing_previews

    client, _, _, url = setup_photo(tmp_path)
    render = browsing_previews.render_browsing_preview
    started, release = Event(), Event()
    calls = []

    def pause(*args):
        calls.append(1)
        started.set()
        assert release.wait(5)
        return render(*args)

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", pause)
    with ThreadPoolExecutor() as pool:
        one = pool.submit(client.get, url + "/thumbnail", params={"path": "photo.png"})
        assert started.wait(3)
        two = pool.submit(client.get, url + "/thumbnail", params={"path": "photo.png"})
        release.set()
        assert one.result(timeout=5).content == two.result(timeout=5).content
    assert len(calls) == 1


def test_indexed_deleted_generation_cannot_resurrect_old_offline_browsing_preview(tmp_path):
    client, root, _, url = setup_photo(tmp_path)
    assert client.get(url + "/thumbnail", params={"path": "photo.png"}).status_code == 200
    record = client.post(url + "/open", json={"path": "photo.png"}).json()
    assert client.delete(f"/api/images/{record['id']}").status_code == 204
    root.rename(root.with_name("Offline"))
    response = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert response.status_code == 409
    assert not client.app.state.browsing_cache.entries


def test_saved_edit_header_replaces_browsing_preview_and_changed_source_is_rejected(tmp_path):
    client, root, _, url = setup_photo(tmp_path)
    first = client.get(url + "/thumbnail", params={"path": "photo.png"})
    record = client.post(url + "/open", json={"path": "photo.png"}).json()
    image_url = f"/api/images/{record['id']}"
    assert client.put(image_url + "/adjustments", json={"exposure": 1.5}).status_code == 200
    saved = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert saved.headers["x-thumbnail-kind"] == "saved-edits"
    assert saved.content != first.content
    assert client.get(image_url + "/thumbnail").headers["x-thumbnail-kind"] == "saved-edits"
    (root / "photo.png").write_bytes(image_bytes(color=(200, 20, 0)))
    assert client.get(url + "/thumbnail", params={"path": "photo.png"}).status_code == 409


@pytest.mark.parametrize("mutation", ["inplace", "replace", "symlink"])
def test_raw_byte_extraction_keeps_held_source_validation(tmp_path, monkeypatch, mutation):
    from io import BytesIO

    from raw_studio import browsing_previews
    from test_browsing_render import colored_image, fake_raw

    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    content = b"RAW header" + jpeg.getvalue()
    client, root, _, url = setup_photo(tmp_path, "photo.cr2", content)
    source = root / "photo.cr2"
    original = browsing_previews.render_browsing_preview
    fake_raw(monkeypatch)

    def mutate(held, *args):
        data = original(held, *args)
        if mutation == "inplace":
            source.write_bytes(content + b"changed")
        else:
            source.rename(root / "old.cr2")
            if mutation == "replace":
                source.write_bytes(content)
            else:
                source.symlink_to(root / "old.cr2")
        return data

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", mutate)
    response = client.get(url + "/thumbnail", params={"path": "photo.cr2"})
    assert response.status_code in {400, 409}, response.text
    assert response.headers.get("x-source-status") != "offline"
    assert not client.app.state.browsing_cache.entries
    assert client.get("/api/images").json() == []


def test_evicted_warm_hit_cannot_resurrect_cache_entry(tmp_path, monkeypatch):
    from raw_studio import sources

    client, root, _, url = setup_photo(tmp_path)
    cache = client.app.state.browsing_cache
    cache.max_entries = 1
    (root / "second.png").write_bytes(image_bytes())
    assert client.get(url + "/thumbnail", params={"path": "photo.png"}).status_code == 200
    started, release = Event(), Event()
    original = sources.fingerprint_fd
    calls = 0

    def pause(fd):
        nonlocal calls
        if os.fstat(fd).st_ino == (root / "photo.png").stat().st_ino:
            calls += 1
            if calls == 2:
                started.set()
                assert release.wait(5)
        return original(fd)

    monkeypatch.setattr(sources, "fingerprint_fd", pause)
    with ThreadPoolExecutor() as pool:
        pending = pool.submit(client.get, url + "/thumbnail", params={"path": "photo.png"})
        try:
            assert started.wait(3)
            assert client.get(url + "/thumbnail", params={"path": "second.png"}).status_code == 200
        finally:
            release.set()
        assert pending.result(timeout=5).status_code == 200
    assert len(cache.entries) == 1
    assert next(iter(cache.entries))[1] == "second.png"
    assert cache.byte_count == sum(len(entry[1]) for entry in cache.entries.values())
