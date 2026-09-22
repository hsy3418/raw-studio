"""Metadata-only culling contracts; rendered fixtures are synthetic."""

import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest
from raw_studio.storage import load_record, save_record
from test_api import make_client, upload

DEFAULT_REVIEW = {"rating": 0, "flag": "unflagged"}


def test_import_exposes_default_review_outside_adjustments(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    assert record.get("review") == DEFAULT_REVIEW
    assert "review" not in record["adjustments"]
    assert client.get("/api/images").json() == [record]


@pytest.mark.parametrize("kind", ["original", "hdr", "focus", "noise"])
def test_legacy_review_defaults_hydrate_without_rewriting(tmp_path, kind):
    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    record.pop("review", None)
    record["kind"] = kind  # Metadata fixture, not an executed stack.
    save_record(folder, record)
    metadata = folder / "metadata.json"
    before = metadata.read_bytes(), metadata.stat().st_mtime_ns
    expected = {**record, "review": DEFAULT_REVIEW}
    assert load_record(folder) == expected
    assert client.get("/api/images").json() == [expected]
    assert (metadata.read_bytes(), metadata.stat().st_mtime_ns) == before


def test_linked_import_publishes_default_review(tmp_path):
    from test_api import image_bytes
    from test_folders import register

    root = tmp_path / "photos"
    root.mkdir()
    (root / "photo.png").write_bytes(image_bytes())
    client = make_client(tmp_path / "managed")
    registered = register(client, root)
    response = client.post(f"/api/folders/{registered['id']}/open", json={"path": "photo.png"})
    assert response.status_code == 200, response.text
    record = response.json()
    assert record.get("review") == DEFAULT_REVIEW
    assert json.loads((tmp_path / "managed" / record["id"] / "metadata.json").read_text()) == record


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
def test_stack_results_publish_fresh_review_without_inheriting_sources(tmp_path, kind):
    import importlib

    helpers = importlib.import_module(f"test_{kind}_api")
    client = make_client(tmp_path)
    request = helpers.bracket(client)
    for image_id in request["image_ids"]:
        client.patch(
            f"/api/images/{image_id}/review", json={"rating": 5, "flag": "rejected"}
        ).raise_for_status()
    started = client.post(f"/api/{kind}/jobs", json=request)
    assert started.status_code == 202, started.text
    job = helpers.wait_job(client, started.json()["id"])
    assert job["status"] == "succeeded", job
    metadata = tmp_path / job["result_id"] / "metadata.json"
    result = json.loads(metadata.read_text())
    assert result.get("review") == DEFAULT_REVIEW
    assert load_record(metadata.parent) == result
    before = file_snapshot(tmp_path, exclude=(metadata,))
    response = client.patch(
        f"/api/images/{result['id']}/review", json={"rating": 3, "flag": "picked"}
    )
    assert response.status_code == 200
    assert json.loads(metadata.read_text()) == {**result, "review": {"rating": 3, "flag": "picked"}}
    assert file_snapshot(tmp_path, exclude=(metadata,)) == before


def test_review_reads_and_publishes_under_the_image_lock(tmp_path, monkeypatch):
    from raw_studio import app as app_module
    from raw_studio.storage import image_lock

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    real_load, real_save = app_module.load_record, app_module.save_record

    def locked_load(path, **kwargs):
        assert path == folder
        assert image_lock(path).locked(), "Metadata must be read under its publication lock"
        return real_load(path, **kwargs)

    def locked_save(path, value):
        assert image_lock(path).locked(), "Lock must cover the atomic write too"
        return real_save(path, value)

    monkeypatch.setattr(app_module, "load_record", locked_load)
    monkeypatch.setattr(app_module, "save_record", locked_save)
    response = client.patch(f"/api/images/{record['id']}/review", json={"flag": "picked"})
    assert response.status_code == 200, response.text


def test_patch_sets_rating_and_returns_only_review(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    response = client.patch(f"/api/images/{record['id']}/review", json={"rating": 4})
    assert response.status_code == 200, response.text
    assert response.json() == {"id": record["id"], "review": {"rating": 4, "flag": "unflagged"}}
    expected = {**record, "review": response.json()["review"]}
    assert load_record(tmp_path / record["id"]) == expected
    assert json.loads((tmp_path / record["id"] / "metadata.json").read_text()) == expected


@pytest.mark.parametrize(
    "payload",
    [
        {},
        None,
        [],
        [1],
        "picked",
        1,
        True,
        {"unknown": 1},
        {"rating": 3, "unknown": True},
        {"review": {"rating": 3}},
        *({"rating": value} for value in (None, False, True, -1, 6, 1.0, 3.5, "3", [], {})),
        *({"flag": value} for value in (None, False, True, 0, 1.0, [], {}, "", "Pick", "PICKED")),
    ],
)
def test_patch_rejects_invalid_body_without_writing(tmp_path, payload):
    client = make_client(tmp_path)
    record = upload(client).json()
    metadata = tmp_path / record["id"] / "metadata.json"
    before = metadata.read_bytes(), metadata.stat().st_mtime_ns
    response = client.patch(
        f"/api/images/{record['id']}/review",
        content=json.dumps(payload),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422, response.text
    assert (metadata.read_bytes(), metadata.stat().st_mtime_ns) == before


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-Infinity"])
def test_review_nonfinite_json_is_controlled_422(tmp_path, value):
    client = make_client(tmp_path)
    record = upload(client).json()
    response = client.patch(
        f"/api/images/{record['id']}/review",
        content='{"rating": ' + value + "}",
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert load_record(tmp_path / record["id"])["review"] == DEFAULT_REVIEW


def test_review_patch_preserves_legacy_adjustment_representation(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    record.pop("review")
    record["adjustments"] = {"exposure": 1}  # A pre-default-hydration catalog record.
    record["future_metadata"] = {"generation": "keep-exactly", "values": [1, None, True]}
    save_record(folder, record)
    response = client.patch(f"/api/images/{record['id']}/review", json={"flag": "picked"})
    assert response.status_code == 200
    persisted = json.loads((folder / "metadata.json").read_text())
    assert persisted == {**record, "review": {"rating": 0, "flag": "picked"}}
    assert load_record(folder)["adjustments"]["detail"] == {
        "luminance": 0,
        "color": 0,
        "sharpening": 0,
    }


def test_partial_updates_are_reversible_independent_and_restart_durable(tmp_path):
    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    client.put(url + "/adjustments", json={"exposure": 1.25}).raise_for_status()
    before = load_record(tmp_path / record["id"])
    expected_review = dict(DEFAULT_REVIEW)
    patches = [
        {"flag": "picked"},
        *({"rating": n} for n in range(6)),
        {"flag": "rejected"},
        {"flag": "unflagged"},
        {"flag": "picked", "rating": 5},
        {"rating": 0},
        {"flag": "unflagged"},
    ]
    for patch in patches:
        expected_review.update(patch)
        response = client.patch(url + "/review", json=patch)
        assert response.status_code == 200, response.text
        assert response.json() == {"id": record["id"], "review": expected_review}
        # A new application instance reloads disk, rather than sharing an in-memory record.
        client = make_client(tmp_path)
        expected = {**before, "review": dict(expected_review)}
        assert client.get("/api/images").json() == [expected]
        assert load_record(tmp_path / record["id"]) == expected
    assert expected_review == DEFAULT_REVIEW


@pytest.mark.parametrize(
    "first,second",
    [
        ("flag", "rating"),
        ("rating", "flag"),
        ("flag", "unflag"),
        ("flag", "adjustments"),
        ("adjustments", "flag"),
        ("flag", "delete"),
        ("delete", "flag"),
    ],
)
def test_concurrent_metadata_operations_reread_after_lock(tmp_path, monkeypatch, first, second):
    from raw_studio import app as app_module

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    url = f"/api/images/{record['id']}"
    entered, waiting, release = Event(), Event(), Event()
    real_lock = app_module.image_lock
    calls = 0

    @contextmanager
    def ordered_lock(path):
        nonlocal calls
        calls += 1
        order = calls
        if order == 2:
            waiting.set()
        with real_lock(path):
            if order == 1:
                entered.set()
                assert release.wait(5), "Test did not release first metadata operation"
            yield

    def operation(name):
        if name == "delete":
            return client.delete(url)
        if name == "adjustments":
            return client.put(url + "/adjustments", json={"exposure": 1.5})
        payload = (
            {"rating": 4}
            if name == "rating"
            else {"flag": "unflagged" if name == "unflag" else "picked"}
        )
        return client.patch(url + "/review", json=payload)

    monkeypatch.setattr(app_module, "image_lock", ordered_lock)
    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(operation, first)
        try:
            assert entered.wait(5)
            b = pool.submit(operation, second)
            assert waiting.wait(5), "Second operation did not reach the per-image lock"
            assert not a.done() and not b.done()
            assert load_record(folder) == record
        finally:
            release.set()
        first_response, second_response = a.result(timeout=5), b.result(timeout=5)
    assert first_response.status_code == (204 if first == "delete" else 200)
    assert second_response.status_code == (
        404 if first == "delete" else 204 if second == "delete" else 200
    )
    if "delete" in (first, second):
        assert not folder.exists()
        assert client.get("/api/images").json() == []
    else:
        expected_review = {
            "rating": 4 if "rating" in (first, second) else 0,
            "flag": "unflagged" if second == "unflag" else "picked",
        }
        saved = load_record(folder)
        assert saved["review"] == expected_review
        assert saved["adjustments"]["exposure"] == (1.5 if "adjustments" in (first, second) else 0)
        assert {k: v for k, v in saved.items() if k not in {"review", "adjustments"}} == {
            k: v for k, v in record.items() if k not in {"review", "adjustments"}
        }


@pytest.mark.parametrize("state", ["never-existed", "empty-folder", "deleted"])
def test_missing_records_are_404_and_never_recreated(tmp_path, state):
    from uuid import uuid4

    client = make_client(tmp_path)
    image_id = str(uuid4())
    if state == "deleted":
        image_id = upload(client).json()["id"]
        assert client.delete(f"/api/images/{image_id}").status_code == 204
    folder = tmp_path / image_id
    if state == "empty-folder":
        folder.mkdir()
    response = client.patch(f"/api/images/{image_id}/review", json={"flag": "rejected"})
    assert response.status_code == 404
    assert response.json() == {"detail": "Image not found"}
    assert not (folder / "metadata.json").exists()
    assert folder.exists() == (state == "empty-folder")
    if folder.exists():
        assert list(folder.iterdir()) == []


@pytest.mark.parametrize("image_id", ["not-a-uuid", "123", "metadata.json"])
def test_review_route_retains_uuid_validation(tmp_path, image_id):
    client = make_client(tmp_path)
    response = client.patch(f"/api/images/{image_id}/review", json={"rating": 4})
    assert response.status_code == 422
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize(
    "stage", ["read", "open-write", "file-fsync", "replace", "directory-fsync", "cleanup"]
)
def test_storage_failures_never_report_success(tmp_path, monkeypatch, stage):
    import errno
    import stat
    from pathlib import Path

    from raw_studio import storage

    client = make_client(tmp_path)
    record = upload(client).json()
    metadata = tmp_path / record["id"] / "metadata.json"
    before = metadata.read_bytes()
    real_open, real_fsync, real_unlink = Path.open, storage.os.fsync, Path.unlink

    def fail(*args, **kwargs):
        raise OSError(errno.EIO, "private filesystem path: " + str(tmp_path))

    def failing_open(path, mode="r", *args, **kwargs):
        if (stage == "read" and path == metadata) or (
            stage == "open-write" and path.name == "metadata.tmp"
        ):
            fail()
        return real_open(path, mode, *args, **kwargs)

    def failing_fsync(fd):
        is_directory = stat.S_ISDIR(storage.os.fstat(fd).st_mode)
        if is_directory == (stage == "directory-fsync"):
            fail()
        return real_fsync(fd)

    def failing_unlink(path, *args, **kwargs):
        if path.name == "metadata.tmp":
            fail()
        return real_unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        if stage in {"read", "open-write"}:
            patch.setattr(Path, "open", failing_open)
        elif stage in {"file-fsync", "directory-fsync"}:
            patch.setattr(storage.os, "fsync", failing_fsync)
        elif stage == "replace":
            patch.setattr(storage.os, "replace", fail)
        else:
            patch.setattr(Path, "unlink", failing_unlink)
        response = client.patch(f"/api/images/{record['id']}/review", json={"rating": 5})
    assert response.status_code == 500, response.text
    assert response.json() == {"detail": "Local storage operation failed"}
    assert str(tmp_path) not in response.text
    if stage in {"directory-fsync", "cleanup"}:
        # Existing save_record semantics: rename already committed. Failure is
        # reported, not fabricated rollback; the new label can be visible.
        assert json.loads(metadata.read_text())["review"] == {"rating": 5, "flag": "unflagged"}
    else:
        assert metadata.read_bytes() == before
    assert not list(metadata.parent.glob("*.tmp"))
    # Every error releases the publication lock so an explicit retry can succeed.
    assert client.patch(f"/api/images/{record['id']}/review", json={"rating": 2}).status_code == 200


@pytest.mark.parametrize("source_state", ["online", "offline", "changed"])
def test_linked_review_preserves_source_generation_and_offline_permissions(
    tmp_path, monkeypatch, source_state
):
    from pathlib import Path

    from raw_studio import app as app_module
    from raw_studio import thumbnails
    from test_api import image_bytes
    from test_folders import register

    root = tmp_path / "photos"
    root.mkdir()
    photo = root / "photo.png"
    photo.write_bytes(image_bytes())
    managed = tmp_path / "managed"
    client = make_client(managed)
    registered = register(client, root)
    record = client.post(f"/api/folders/{registered['id']}/open", json={"path": photo.name}).json()
    folder = managed / record["id"]
    url = f"/api/images/{record['id']}"
    assert client.get(url + "/thumbnail").status_code == 200
    if source_state == "offline":
        root.rename(tmp_path / "disconnected")
    elif source_state == "changed":
        photo.write_bytes(image_bytes(color=(255, 0, 0)))
    before = file_snapshot(tmp_path, exclude=(folder / "metadata.json",))
    key = thumbnails.cache_key(load_record(folder))
    original_open = Path.open

    def forbidden_source(*args, **kwargs):
        pytest.fail("Classifications must not validate or decode the linked source")

    def metadata_only_open(path, *args, **kwargs):
        assert path in {folder / "metadata.json", folder / "metadata.tmp"}, path
        return original_open(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", metadata_only_open)
        patch.setattr(app_module, "source_context", forbidden_source)
        patch.setattr(app_module, "decode", forbidden_source)
        response = client.patch(url + "/review", json={"rating": 5, "flag": "rejected"})
    assert response.status_code == 200, response.text
    assert response.json() == {"id": record["id"], "review": {"rating": 5, "flag": "rejected"}}
    persisted = json.loads((folder / "metadata.json").read_text())
    assert persisted == {**record, "review": response.json()["review"]}
    assert persisted["source"]["generation"] == record["source"]["generation"]
    assert thumbnails.cache_key(load_record(folder)) == key
    assert file_snapshot(tmp_path, exclude=(folder / "metadata.json",)) == before
    reloaded = make_client(managed)
    assert reloaded.get("/api/images").json() == [persisted]
    if source_state != "online":
        assert reloaded.post(url + "/preview", json={}).status_code == 409
        assert (
            reloaded.post(url + "/export", json={"adjustments": {}, "format": "png"}).status_code
            == 409
        )


def test_unindexed_folder_entry_cannot_be_implicitly_added_by_review(tmp_path):
    from test_api import image_bytes
    from test_folders import register

    root = tmp_path / "photos"
    root.mkdir()
    (root / "photo.png").write_bytes(image_bytes())
    managed = tmp_path / "managed"
    client = make_client(managed)
    registered = register(client, root)
    listing = client.get(f"/api/folders/{registered['id']}/entries").json()
    image_id = listing["entries"][0]["image_id"]
    assert image_id
    before = file_snapshot(tmp_path)
    response = client.patch(f"/api/images/{image_id}/review", json={"flag": "picked"})
    assert response.status_code == 404
    assert not (managed / image_id).exists()
    assert client.get("/api/images").json() == []
    assert file_snapshot(tmp_path) == before


def file_snapshot(directory, exclude=()):
    return {
        path.relative_to(directory): (path.read_bytes(), path.stat().st_mtime_ns)
        for path in directory.rglob("*")
        if path.is_file() and path not in exclude
    }


def test_review_never_reads_pixels_or_changes_cache_identity_under_heavy_lock(
    tmp_path, monkeypatch
):
    from pathlib import Path

    from raw_studio import app as app_module
    from raw_studio import thumbnails

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    url = f"/api/images/{record['id']}"
    thumbnail = client.get(url + "/thumbnail")
    assert thumbnail.status_code == 200
    assert client.post(url + "/detail", json={"width": 8, "height": 8}).status_code == 200
    assert (tmp_path / ".inspection-cache" / "source.npy").is_file()
    before = file_snapshot(tmp_path, exclude=(folder / "metadata.json",))
    cache_key = thumbnails.cache_key(load_record(folder))
    cache_mapping = client.app.state.source_cache.mapping
    real_open = Path.open

    def forbidden(*args, **kwargs):
        pytest.fail("Review must not decode, render, inspect or validate source pixels")

    def metadata_only_open(path, *args, **kwargs):
        assert path in {folder / "metadata.json", folder / "metadata.tmp"}, path
        return real_open(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", metadata_only_open)
        for name in (
            "decode",
            "capture_metadata",
            "source_context",
            "validate_lens",
            "get_thumbnail",
        ):
            patch.setattr(app_module, name, forbidden)
        patch.setattr(app_module.np, "load", forbidden)
        patch.setattr(thumbnails, "render_thumbnail", forbidden)
        with ThreadPoolExecutor(max_workers=1) as pool:
            with app_module.HEAVY_LOCK:
                future = pool.submit(
                    client.patch, url + "/review", json={"rating": 5, "flag": "rejected"}
                )
                try:
                    response = future.result(timeout=2)
                except TimeoutError:
                    response = None
            assert response is not None, "Review waited for heavy image processing"
    assert response.status_code == 200, response.text
    assert file_snapshot(tmp_path, exclude=(folder / "metadata.json",)) == before
    assert client.app.state.source_cache.mapping is cache_mapping
    assert thumbnails.cache_key(load_record(folder)) == cache_key
    with monkeypatch.context() as patch:
        patch.setattr(thumbnails, "render_thumbnail", forbidden)
        after = client.get(url + "/thumbnail")
        assert after.content == thumbnail.content
        assert after.headers["etag"] == thumbnail.headers["etag"]
        assert (
            client.get(
                url + "/thumbnail", headers={"If-None-Match": thumbnail.headers["etag"]}
            ).status_code
            == 304
        )
    assert file_snapshot(tmp_path, exclude=(folder / "metadata.json",)) == before
