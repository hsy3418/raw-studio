from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from test_api import image_bytes, make_client
from test_folders import register


def setup_photo(tmp_path, name="photo.png", content=None):
    root = tmp_path / "Photos"
    root.mkdir()
    (root / name).write_bytes(content or image_bytes(size=(640, 400)))
    storage = tmp_path / "managed"
    client = make_client(storage)
    folder = register(client, root)
    url = f"/api/folders/{folder['id']}"
    return client, root, storage, url


def test_cache_warm_hits_hash_twice_without_render_and_offline_is_labelled(tmp_path, monkeypatch):
    from raw_studio import browsing_previews, sources

    client, root, _, url = setup_photo(tmp_path)
    renders, hashes = [], []
    render, fingerprint = browsing_previews.render_browsing_preview, sources.fingerprint_fd

    def counted_render(*args):
        renders.append(1)
        return render(*args)

    def counted_hash(fd):
        hashes.append(1)
        return fingerprint(fd)

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", counted_render)
    monkeypatch.setattr(sources, "fingerprint_fd", counted_hash)
    first = client.get(url + "/thumbnail", params={"path": "photo.png"})
    second = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert second.content == first.content
    assert len(renders) == 1 and len(hashes) == 4
    root.rename(root.with_name("Offline"))
    offline = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert offline.status_code == 200 and offline.content == first.content
    assert offline.headers["x-source-status"] == "offline"
    assert client.get(url + "/thumbnail", params={"path": "unseen.png"}).status_code == 409


def test_changed_unindexed_source_replaces_preview_never_inherits_pixels(tmp_path):
    client, root, _, url = setup_photo(tmp_path)
    first = client.get(url + "/thumbnail", params={"path": "photo.png"})
    (root / "photo.png").write_bytes(image_bytes(color=(220, 30, 10)))
    second = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert second.status_code == 200 and second.content != first.content
    assert client.get("/api/images").json() == []


def test_cache_entry_and_byte_budgets_evict_lru(tmp_path, monkeypatch):
    from raw_studio import browsing_previews

    client, root, _, url = setup_photo(tmp_path)
    cache = client.app.state.browsing_cache
    assert cache.max_entries == 256 and cache.max_bytes == 64 * 1024 * 1024
    cache.max_entries = 2
    renders = []
    render = browsing_previews.render_browsing_preview

    def counted(source, relative):
        renders.append(relative)
        return render(source, relative)

    monkeypatch.setattr(browsing_previews, "render_browsing_preview", counted)
    for name in ["a.png", "b.png", "c.png"]:
        (root / name).write_bytes(image_bytes())
        assert client.get(url + "/thumbnail", params={"path": name}).status_code == 200
    assert len(cache.entries) == 2
    assert cache.byte_count == sum(len(entry[1]) for entry in cache.entries.values())
    assert client.get(url + "/thumbnail", params={"path": "a.png"}).status_code == 200
    assert renders == ["a.png", "b.png", "c.png", "a.png"]
    cache.max_bytes = 1
    assert client.get(url + "/thumbnail", params={"path": "c.png"}).status_code == 200
    assert cache.byte_count <= 1 and len(cache.entries) == 0


def test_actual_cr2_preview_uses_embedded_thumbnail_without_full_decode(tmp_path, monkeypatch):
    import rawpy

    fixture = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not fixture.exists():
        pytest.skip("supplied CR2 not installed")
    monkeypatch.setattr(rawpy, "RawPy", lambda: pytest.fail("parent RAW parsing forbidden"))
    client = make_client(tmp_path / "managed")
    folder = register(client, fixture.parent)
    response = client.get(f"/api/folders/{folder['id']}/thumbnail", params={"path": fixture.name})
    assert response.status_code == 200, response.text
    assert Image.open(BytesIO(response.content)).size == (320, 213)
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize("kind", ["missing", "bitmap"])
def test_no_jpeg_placeholder_does_not_prevent_explicit_add(tmp_path, monkeypatch, kind):
    import numpy as np
    import rawpy
    from raw_studio import folders

    content = BytesIO()
    Image.new("RGB", (40, 30)).save(content, "TIFF")
    data = content.getvalue() if kind == "bitmap" else b"RAW without preview"
    client, root, _, url = setup_photo(tmp_path, "photo.cr2", data)
    monkeypatch.setattr(rawpy, "RawPy", lambda: pytest.fail("native browsing allocation"))
    decodes = []

    def explicit_decode(path, is_raw):
        decodes.append(is_raw)
        return np.zeros((30, 40, 3), dtype=np.float32)

    # Explicit add uses its separate Develop decoder, not a browsing fallback.
    monkeypatch.setattr(folders, "decode", explicit_decode)
    response = client.get(url + "/thumbnail", params={"path": "photo.cr2"})
    assert response.status_code == 422 and "add photo" in response.json()["detail"].lower()
    assert decodes == [] and client.get("/api/images").json() == []
    assert not client.app.state.browsing_cache.entries
    entry = client.get(url + "/entries").json()["entries"][0]
    assert entry["relative_path"] == "photo.cr2"
    opened = client.post(url + "/open", json={"path": "photo.cr2"})
    assert opened.status_code == 200, opened.text
    assert decodes == [True]
    assert opened.json()["id"] == entry["image_id"]
    assert (root / "photo.cr2").read_bytes() == data


def test_unindexed_thumbnail_never_prepares_or_creates_catalog(tmp_path, monkeypatch):
    from raw_studio.folders import FolderRegistry

    client, _, storage, url = setup_photo(tmp_path)

    def forbidden(*args, **kwargs):
        raise AssertionError("browsing must not prepare Develop")

    monkeypatch.setattr(FolderRegistry, "prepare", forbidden)
    response = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert response.status_code == 200, response.text
    assert response.headers["x-thumbnail-kind"] == "browsing-preview"
    assert response.headers["x-source-status"] == "online"
    assert Image.open(BytesIO(response.content)).size == (320, 200)
    assert client.get("/api/images").json() == []
    assert not list(storage.glob("*/preview.npy"))
