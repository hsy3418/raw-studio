import os

import pytest
from test_api import image_bytes, make_client


def test_bounded_lazy_listing_navigation_and_offline_cache(tmp_path):
    root = tmp_path / "Photos"
    root.mkdir()
    (root / "Trip").mkdir()
    (root / "Trip" / "nested.png").write_bytes(image_bytes())
    for n in range(52):
        (root / f"{n:03}.png").write_bytes(image_bytes())
    (root / "ignored.txt").write_text("not an image")
    (root / "escape.png").symlink_to(root / "000.png")
    os.mkfifo(root / "pipe.png")
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}/entries"
    first = client.get(url)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["total"] == 53 and not body["truncated"]
    assert len(body["entries"]) == 48
    assert body["entries"][0] == {
        "name": "Trip",
        "relative_path": "Trip",
        "kind": "directory",
        "image_id": None,
    }
    rest = client.get(url, params={"offset": 48}).json()
    assert len(rest["entries"]) == 5
    nested = client.get(url, params={"directory": "Trip"}).json()
    assert nested["entries"][0]["relative_path"] == "Trip/nested.png"
    assert client.get("/api/images").json() == []
    assert not list((tmp_path / "managed").glob("*/preview.npy"))
    root.rename(tmp_path / "Disconnected")
    cached = make_client(tmp_path / "managed").get(url).json()
    assert cached == {**body, "folder": {**folder, "status": "offline"}}
    assert client.get(url, params={"directory": "never-seen"}).status_code == 409


@pytest.mark.parametrize("directory", ["../", "/tmp", "Trip/../", "Trip//nested", "./Trip", "a\\b"])
def test_listing_rejects_noncanonical_relative_paths(tmp_path, directory):
    root = tmp_path / "Photos"
    root.mkdir()
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    response = client.get(f"/api/folders/{folder['id']}/entries", params={"directory": directory})
    assert response.status_code == 400


def test_lazy_thumbnail_open_preserves_edits_without_original_copy(tmp_path):
    root = tmp_path / "Pictures"
    root.mkdir()
    original = image_bytes(size=(80, 60))
    (root / "photo.png").write_bytes(original)
    storage = tmp_path / "managed"
    client = make_client(storage)
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}"
    entry = client.get(url + "/entries").json()["entries"][0]
    thumbnail = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert thumbnail.status_code == 200, thumbnail.text
    assert thumbnail.headers["content-type"] == "image/jpeg"
    opened = client.post(url + "/open", json={"path": "photo.png"})
    assert opened.status_code == 200, opened.text
    record = opened.json()
    assert record["id"] == entry["image_id"]
    assert record["width"] == 80 and record["height"] == 60
    assert record["source"]["kind"] == "linked"
    assert record["source"]["folder_id"] == folder["id"]
    assert record["source"]["relative_path"] == "photo.png"
    assert not (storage / record["id"] / "original").exists()
    client.put(
        f"/api/images/{record['id']}/adjustments", json={"exposure": 1.25}
    ).raise_for_status()
    reopened = make_client(storage).post(url + "/open", json={"path": "photo.png"}).json()
    assert reopened["adjustments"]["exposure"] == 1.25
    assert len(client.get("/api/images").json()) == 1
    assert not any(p.is_symlink() for p in storage.rglob("*"))
    client.delete(f"/api/images/{record['id']}").raise_for_status()
    assert (root / "photo.png").read_bytes() == original
    assert not (storage / record["id"]).exists()
    fresh = client.post(url + "/open", json={"path": "photo.png"}).json()
    assert fresh["id"] == record["id"] and fresh["adjustments"]["exposure"] == 0


@pytest.mark.parametrize(
    "consumer,payload",
    [
        ("export", {"format": "png", "adjustments": {}}),
        ("detail", {"width": 20, "height": 20}),
        ("white-balance", {"frame": {}, "x": 0.5, "y": 0.5}),
        ("preview", {}),
        ("lens-profiles", None),
        ("open", None),
    ],
)
def test_linked_consumers_integrity_offline_reconnect(tmp_path, consumer, payload):
    root = tmp_path / "Drive"
    root.mkdir()
    original = image_bytes(size=(80, 60), color=(128, 128, 128))
    photo = root / "photo.png"
    photo.write_bytes(original)
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}"
    record = client.post(url + "/open", json={"path": "photo.png"}).json()
    image_url = f"/api/images/{record['id']}"

    def request():
        if consumer == "open":
            return client.post(url + "/open", json={"path": "photo.png"})
        if consumer == "lens-profiles":
            return client.get(image_url + "/lens-profiles")
        return client.post(image_url + "/" + consumer, json=payload)

    assert request().status_code == 200
    thumbnail = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert thumbnail.status_code == 200
    root.rename(tmp_path / "offline")
    assert request().status_code == 409
    cached = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert cached.status_code == 200 and cached.content == thumbnail.content
    assert cached.headers["x-source-status"] == "offline"
    (tmp_path / "offline").rename(root)
    # Same content with new inode/timestamps (e.g. a remounted/restored drive).
    photo.unlink()
    photo.write_bytes(original)
    assert request().status_code == 200
    photo.write_bytes(image_bytes(size=(80, 60), color=(200, 60, 90)))
    changed = request()
    assert changed.status_code == 409, changed.text
    assert "changed" in changed.json()["detail"].lower()
    assert client.get(url + "/thumbnail", params={"path": "photo.png"}).status_code == 409
    assert client.get("/api/images").json()[0]["id"] == record["id"]
    photo.write_bytes(original)
    assert request().status_code == 200


@pytest.mark.parametrize("operation", ["index", "export", "detail", "preview"])
@pytest.mark.parametrize("mutation", ["inplace", "replace", "symlink", "parent"])
def test_source_change_during_native_work_cannot_publish(
    tmp_path, monkeypatch, operation, mutation
):
    import importlib

    root = tmp_path / "Drive"
    root.mkdir()
    photo = root / "photo.png"
    photo.write_bytes(image_bytes(size=(80, 60)))
    storage = tmp_path / "managed"
    client = make_client(storage)
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}"
    if operation != "index":
        record = client.post(url + "/open", json={"path": "photo.png"}).json()
    module_name, function = {
        "index": ("folders", "decode"),
        "export": ("app", "export_image"),
        "detail": ("app", "detail_payload"),
        "preview": ("app", "preview_payload"),
    }[operation]
    module = importlib.import_module("raw_studio." + module_name)
    real = getattr(module, function)

    def mutate(*args, **kwargs):
        if mutation == "inplace":
            photo.write_bytes(image_bytes(size=(80, 60), color=(180, 90, 70)))
        elif mutation == "parent":
            root.rename(tmp_path / "moved")
            root.symlink_to(tmp_path / "moved", target_is_directory=True)
        else:
            photo.rename(root / "old.png")
            if mutation == "replace":
                photo.write_bytes(image_bytes(size=(80, 60), color=(180, 90, 70)))
            else:
                photo.symlink_to(root / "old.png")
        return real(*args, **kwargs)

    monkeypatch.setattr(module, function, mutate)
    if operation == "index":
        response = client.post(url + "/open", json={"path": "photo.png"})
        assert client.get("/api/images").json() == []
        assert not list((storage / ".folders" / "indexing").glob("*/preview.npy"))
    else:
        payload = {
            "export": {"format": "png", "adjustments": {}},
            "detail": {"width": 20, "height": 20},
            "preview": {},
        }[operation]
        response = client.post(f"/api/images/{record['id']}/{operation}", json=payload)
    assert response.status_code in {400, 409}, response.text


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
@pytest.mark.parametrize("state", ["online", "offline", "changed", "during_merge"])
def test_linked_stacking_workers(tmp_path, monkeypatch, kind, state):
    import importlib
    import time

    root = tmp_path / "Drive"
    root.mkdir()
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}"
    ids = []
    original = image_bytes(size=(96, 80), color=(110, 110, 110))
    for name in ["one.png", "two.png"]:
        (root / name).write_bytes(original)
        response = client.post(url + "/open", json={"path": name})
        assert response.status_code == 200
        ids.append(response.json()["id"])
    if state == "offline":
        root.rename(tmp_path / "disconnected")
    if state == "changed":
        (root / "one.png").write_bytes(image_bytes(size=(96, 80), color=(120, 120, 120)))
    if state == "during_merge":
        module = importlib.import_module("raw_studio." + kind + "_jobs")
        function = {"hdr": "merge_radiance", "focus": "merge_focus", "noise": "merge_noise"}[kind]
        real = getattr(module, function)

        def mutate(*args, **kwargs):
            (root / "one.png").write_bytes(image_bytes(size=(96, 80), color=(120, 120, 120)))
            return real(*args, **kwargs)

        monkeypatch.setattr(module, function, mutate)
    payload = {"image_ids": ids, "reference_id": ids[0], "align": False}
    if kind == "hdr":
        payload.update(exposure_evs=[0, 1], deghost="off")
    response = client.post(f"/api/{kind}/jobs", json=payload)
    if state in {"offline", "changed"}:
        assert response.status_code == 409, response.text
        return
    assert response.status_code == 202, response.text
    job_id = response.json()["id"]
    for _ in range(300):
        job = client.get(f"/api/{kind}/jobs/{job_id}").json()
        if job["status"] in {"succeeded", "failed", "cancelled"}:
            break
        time.sleep(0.01)
    assert job["status"] == ("failed" if state == "during_merge" else "succeeded"), job
    if state == "during_merge":
        assert "changed" in job["error"].lower()
        assert len(client.get("/api/images").json()) == 2
    else:
        assert (root / "one.png").read_bytes() == original
        assert client.get(f"/api/images/{job['result_id']}/{kind}-master").status_code == 200
    assert not list((tmp_path / "managed").glob(f".{kind}-*"))


def test_folder_thumbnails_and_listing_remain_responsive_during_heavy_work(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    from raw_studio.app import HEAVY_LOCK

    root = tmp_path / "Drive"
    root.mkdir()
    (root / "warm.png").write_bytes(image_bytes())
    (root / "cold.png").write_bytes(image_bytes())
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}"
    warm = client.get(url + "/thumbnail", params={"path": "warm.png"})
    assert warm.status_code == 200
    with ThreadPoolExecutor() as pool, HEAVY_LOCK:
        listing = pool.submit(client.get, url + "/entries").result(timeout=1)
        assert listing.status_code == 200
        cold = pool.submit(client.get, url + "/thumbnail", params={"path": "cold.png"}).result(
            timeout=1
        )
        assert cold.status_code == 200
        assert cold.headers["x-thumbnail-kind"] == "browsing-preview"
        cached = pool.submit(client.get, url + "/thumbnail", params={"path": "warm.png"}).result(
            timeout=1
        )
        assert cached.status_code == 200
        assert cached.content == warm.content


def register(client, root):
    response = client.post("/api/folders", json={"path": str(root)})
    assert response.status_code == 201, response.text
    return response.json()


def test_registered_roots_persist_dedupe_and_stay_out_of_catalog(tmp_path):
    root = tmp_path / "Volumes" / "Photos"
    root.mkdir(parents=True)
    storage = tmp_path / "managed"
    client = make_client(storage)
    folder = register(client, root)
    assert folder == {**folder, "name": "Photos", "path": str(root), "status": "online"}
    assert register(client, root / ".") == folder
    assert make_client(storage).get("/api/folders").json() == [folder]
    assert client.get("/api/images").json() == []
    root.rename(root.with_name("unmounted"))
    assert make_client(storage).get("/api/folders").json() == [{**folder, "status": "offline"}]
