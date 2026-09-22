"""Regressions for the five disk-folder backend review blockers."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from raw_studio import thumbnails
from test_api import image_bytes, make_client
from test_folders import register


def linked_image(tmp_path):
    root = tmp_path / "Drive"
    root.mkdir()
    photo = root / "photo.png"
    photo.write_bytes(image_bytes(color=(40, 80, 120)))
    storage = tmp_path / "managed"
    client = make_client(storage)
    registration = register(client, root)
    url = f"/api/folders/{registration['id']}"
    return client, storage, photo, url


def test_old_thumbnail_cannot_publish_after_same_id_delete_reindex(tmp_path, monkeypatch):
    client, storage, photo, url = linked_image(tmp_path)
    old = client.post(url + "/open", json={"path": photo.name}).json()
    image_url = f"/api/images/{old['id']}"
    started, release = Event(), Event()
    render = thumbnails.render_thumbnail
    old_pixels = []

    def pause(folder, record):
        content = render(folder, record)
        if not old_pixels:
            old_pixels.append(content)
            started.set()
            assert release.wait(5)
        return content

    monkeypatch.setattr(thumbnails, "render_thumbnail", pause)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(client.get, image_url + "/thumbnail")
        try:
            assert started.wait(3)
            assert client.delete(image_url).status_code == 204
            photo.write_bytes(image_bytes(color=(200, 120, 40)))
            reopened = client.post(url + "/open", json={"path": photo.name})
            assert reopened.status_code == 200, reopened.text
            new = reopened.json()
            assert new["id"] == old["id"]
        finally:
            release.set()
        response = pending.result(timeout=5)
    assert response.status_code in {200, 409, 503}, response.text
    fresh = client.get(url + "/thumbnail", params={"path": photo.name})
    assert fresh.status_code == 200, fresh.text
    assert fresh.content != old_pixels[0], "Old generation poisoned the replacement cache"
    assert new["source"]["generation"] != old["source"]["generation"]
    # ICC profile creation timestamps can differ across render calls. Force
    # that boundary deterministically rather than relying on wall-clock timing.
    from io import BytesIO

    import numpy as np
    from PIL import Image, ImageCms

    profile_bytes = ImageCms.ImageCmsProfile.tobytes

    def different_profile_timestamp(profile):
        content = bytearray(profile_bytes(profile))
        content[24:26] = (2000).to_bytes(2, "big")
        return bytes(content)

    monkeypatch.setattr(ImageCms.ImageCmsProfile, "tobytes", different_profile_timestamp)
    expected = render(storage / new["id"], new)
    assert fresh.content != expected, "Fixture must exercise different ICC timestamps"
    with Image.open(BytesIO(fresh.content)) as actual_image, \
            Image.open(BytesIO(expected)) as expected_image, \
            Image.open(BytesIO(old_pixels[0])) as old_image:
        np.testing.assert_array_equal(np.asarray(actual_image), np.asarray(expected_image))
        assert not np.array_equal(np.asarray(actual_image), np.asarray(old_image))
        actual_icc = actual_image.info["icc_profile"]
        expected_icc = expected_image.info["icc_profile"]
        # Preserve exact profile assertions except the declared creation date.
        assert actual_icc[:24] + actual_icc[36:] == expected_icc[:24] + expected_icc[36:]


@pytest.mark.parametrize("consumer", ["metadata", "lens", "wb", "decode"])
def test_each_linked_reader_starts_at_zero_with_shared_descriptor_offset(
    tmp_path, monkeypatch, consumer
):
    import os
    from pathlib import Path

    import exifread
    import numpy as np
    import rawpy
    from raw_studio.exposure import capture_metadata
    from raw_studio.hdr_jobs import reference_camera_wb
    from raw_studio.imaging import decode
    from raw_studio.lens import capture_lens_metadata
    from raw_studio.sources import source_context
    from test_hdr_raw import synthetic_dng

    client, storage, photo, url = linked_image(tmp_path)
    raw_photo = photo.with_suffix(".dng")
    raw_photo.write_bytes(synthetic_dng(np.full((128, 128), 2000, dtype="u2")))
    response = client.post(url + "/open", json={"path": raw_photo.name})
    assert response.status_code == 200, response.text
    record = response.json()
    real_open = Path.open
    real_process = exifread.process_file
    native_raw = rawpy.RawPy
    observed = []

    # Emulate XNU /dev/fd dupfdopen: Python readers share the held file offset.
    def shared_open(path, *args, **kwargs):
        if str(path.parent) in {"/proc/self/fd", "/dev/fd"}:
            return os.fdopen(os.dup(int(path.name)), "rb")
        return real_open(path, *args, **kwargs)

    def read_metadata(stream, **kwargs):
        observed.append(stream.tell())
        return real_process(stream, **kwargs)

    class ObservedRaw:
        def __enter__(self):
            self.raw = native_raw()
            return self

        def open_file(self, path):
            observed.append(os.lseek(int(Path(path).name), 0, os.SEEK_CUR))
            return self.raw.open_file(path)

        def __getattr__(self, name):
            return getattr(self.raw, name)

        def __exit__(self, *args):
            self.raw.close()

    with source_context(storage / record["id"], record) as path:
        fd = int(Path(str(path)).name)
        os.lseek(fd, 17, os.SEEK_SET)  # Previous EXIF/native reader left an offset.
        monkeypatch.setattr(Path, "open", shared_open)
        monkeypatch.setattr(exifread, "process_file", read_metadata)
        monkeypatch.setattr(rawpy, "RawPy", ObservedRaw)
        if consumer == "metadata":
            capture_metadata(path)
        elif consumer == "lens":
            capture_lens_metadata(path)
        elif consumer == "wb":
            assert reference_camera_wb(path) is not None
        else:
            assert decode(path, True).shape == (128, 128, 3)
    assert observed == [0], "Native readers inherited a previous reader's offset"


@pytest.mark.parametrize("warm", [False, True], ids=["cold", "warm"])
def test_folder_thumbnail_holds_source_validation_through_render(tmp_path, monkeypatch, warm):
    import importlib

    app_module = importlib.import_module("raw_studio.app")
    client, _storage, photo, url = linked_image(tmp_path)
    # Saved-edit cold/warm caches require an explicitly indexed catalog record.
    assert client.post(url + "/open", json={"path": photo.name}).status_code == 200
    if warm:
        assert client.get(url + "/thumbnail", params={"path": photo.name}).status_code == 200
    render = app_module.get_thumbnail

    def changed_during_render(folder):
        content = render(folder)
        photo.write_bytes(image_bytes(color=(220, 80, 40)))
        return content

    monkeypatch.setattr(app_module, "get_thumbnail", changed_during_render)
    response = client.get(url + "/thumbnail", params={"path": photo.name})
    assert response.status_code == 409, response.text
    assert "changed" in response.json()["detail"].lower()


@pytest.mark.parametrize("when", ["before", "during"])
def test_generic_linked_thumbnail_rejects_changed_source_even_with_etag(
    tmp_path, monkeypatch, when
):
    import importlib

    app_module = importlib.import_module("raw_studio.app")
    client, _storage, photo, url = linked_image(tmp_path)
    record = client.post(url + "/open", json={"path": photo.name}).json()
    thumbnail_url = f"/api/images/{record['id']}/thumbnail"
    first = client.get(thumbnail_url)
    assert first.status_code == 200
    real = app_module.get_thumbnail

    def change():
        photo.write_bytes(image_bytes(color=(220, 80, 40)))

    def changed_during_render(folder):
        content = real(folder)
        change()
        return content

    if when == "before":
        change()
    else:
        monkeypatch.setattr(app_module, "get_thumbnail", changed_during_render)
    response = client.get(thumbnail_url, headers={"If-None-Match": first.headers["etag"]})
    assert response.status_code == 409
    assert response.headers["cache-control"] == "no-store"


def test_generic_linked_thumbnail_labels_offline_cached_derivative(tmp_path):
    client, _storage, photo, url = linked_image(tmp_path)
    record = client.post(url + "/open", json={"path": photo.name}).json()
    thumbnail_url = f"/api/images/{record['id']}/thumbnail"
    online = client.get(thumbnail_url)
    assert online.headers.get("x-source-status") == "online"
    photo.parent.rename(tmp_path / "Disconnected")
    offline = client.get(thumbnail_url)
    assert offline.status_code == 200
    assert offline.content == online.content
    assert offline.headers["x-source-status"] == "offline"
    conditional = client.get(thumbnail_url, headers={"If-None-Match": online.headers["etag"]})
    assert conditional.status_code == 304
    assert conditional.headers["x-source-status"] == "offline"


def test_index_sync_failure_after_rename_rolls_back_public_record(tmp_path, monkeypatch):
    from raw_studio import folders

    client, storage, photo, url = linked_image(tmp_path)
    original = photo.read_bytes()
    sync = folders.sync_directory
    published = []

    def fail_after_rename(directory):
        if directory == storage:
            published.extend(storage.glob("*/metadata.json"))
            assert len(published) == 1, "Failure must happen after public rename"
            raise OSError("Injected directory fsync failure")
        return sync(directory)

    monkeypatch.setattr(folders, "sync_directory", fail_after_rename)
    failed = client.post(url + "/open", json={"path": photo.name})
    assert failed.status_code == 500
    assert client.get("/api/images").json() == []
    assert not published[0].parent.exists()
    assert not list((storage / ".folders" / "indexing").iterdir())
    assert photo.read_bytes() == original
    monkeypatch.setattr(folders, "sync_directory", sync)
    retry = client.post(url + "/open", json={"path": photo.name})
    assert retry.status_code == 200, retry.text
    assert len(client.get("/api/images").json()) == 1


@pytest.mark.parametrize("native_name", [b"bad-\xff.png", b"a\\b.png"])
@pytest.mark.parametrize("kind", ["image", "directory"])
def test_listing_skips_and_discloses_unsupported_native_names(
    tmp_path, native_name, kind
):
    import os

    client, _storage, photo, url = linked_image(tmp_path)
    native_path = os.fsencode(photo.parent) + b"/" + native_name
    try:
        if kind == "image":
            with open(native_path, "wb") as stream:
                stream.write(image_bytes())
        else:
            os.mkdir(native_path)
    except OSError as exc:
        import errno

        # APFS rejects invalid UTF-8 at creation, before the app can list it.
        # Skip only that unsupported fixture; backslash/API validation still run.
        if native_name == b"bad-\xff.png" and exc.errno == errno.EILSEQ:
            pytest.skip("Filesystem rejects invalid UTF-8 filenames")
        raise
    response = client.get(url + "/entries")
    assert response.status_code == 200, response.text
    body = response.json()
    assert [entry["name"] for entry in body["entries"]] == [photo.name]
    assert body["total"] == 1
    assert body["skipped_unsupported_names"] == 1
    assert not body["truncated"]
    assert client.post(url + "/open", json={"path": photo.name}).status_code == 200
    photo.parent.rename(tmp_path / "Disconnected")
    cached = client.get(url + "/entries").json()
    assert cached["skipped_unsupported_names"] == 1
    assert cached["entries"] == body["entries"]


def test_surrogate_relative_path_is_rejected_before_id_encoding():
    from fastapi import HTTPException
    from raw_studio.sources import relative_parts

    with pytest.raises(HTTPException) as failure:
        relative_parts("bad-\udcff.png")
    assert failure.value.status_code == 400
