"""Real API generated-pixel geometry, persistence and source-preservation checks."""

import base64
import hashlib
from io import BytesIO

import numpy as np
import pytest
from PIL import Image
from test_api import make_client, upload


def ramp_bytes(size):
    width, height = size
    y, x = np.mgrid[:height, :width]
    pixels = np.stack(
        [30 + x * 170 / width, 40 + y * 160 / height, 50 + (x / width + y / height) * 60], axis=-1
    ).astype(np.uint8)
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, "PNG")
    return stream.getvalue()


@pytest.mark.parametrize("size", [(1603, 911), (911, 1603)])
@pytest.mark.parametrize("angle", [-23.7, 0, 23.7])
def test_preview_thumbnail_export_share_canonical_fov(tmp_path, size, angle):
    import math

    client = make_client(tmp_path)
    original = ramp_bytes(size)
    record = upload(client, original).json()
    folder = tmp_path / record["id"]
    hashes = {
        name: hashlib.sha256((folder / name).read_bytes()).hexdigest()
        for name in ("original", "preview.npy")
    }
    url = f"/api/images/{record['id']}"
    adjustments = {
        "frame": {
            "rotation": 90,
            "flip_horizontal": True,
            "flip_vertical": True,
            "straighten": angle,
            "crop": {"x": 0.173, "y": 0.241, "width": 0.503, "height": 0.537},
        }
    }
    preview_response = client.post(url + "/preview", json=adjustments)
    assert preview_response.status_code == 200, preview_response.text
    preview = preview_response.json()
    w, h = size[::-1]
    c, s = math.cos(math.radians(angle)), abs(math.sin(math.radians(angle)))
    scale = min(w / (w * c + h * s), h / (w * s + h * c))
    sw, sh = math.floor(w * scale), math.floor(h * scale)
    expected = (
        math.ceil(sw * 0.676 - 1e-9) - math.floor(sw * 0.173 + 1e-9),
        math.ceil(sh * 0.778 - 1e-9) - math.floor(sh * 0.241 + 1e-9),
    )
    assert (preview.get("output_width"), preview.get("output_height")) == expected
    reduced = Image.open(BytesIO(base64.b64decode(preview["image"].split(",")[1])))
    assert reduced.size == (preview["width"], preview["height"])
    assert max(reduced.size) < max(expected)
    assert max(reduced.size) <= 1280
    exported = client.post(url + "/export", json={"adjustments": adjustments, "format": "png"})
    assert exported.status_code == 200, exported.text
    full = Image.open(BytesIO(exported.content))
    assert full.size == expected
    # JPEG alone changes up to four codes on this fixture. Separately check
    # pre-encoding geometry so codec error cannot conceal a framing mismatch.
    from raw_studio.imaging import render
    from raw_studio.models import Adjustments

    reference = np.asarray(full.resize(reduced.size, Image.Resampling.LANCZOS))
    pre_jpeg = render(np.load(folder / "preview.npy"), Adjustments(**adjustments), full_size=size)
    np.testing.assert_allclose(pre_jpeg, reference, atol=2)
    np.testing.assert_allclose(np.asarray(reduced), reference, atol=4)
    client.put(url + "/adjustments", json=adjustments).raise_for_status()
    thumbnail = client.get(url + "/thumbnail")
    assert thumbnail.status_code == 200
    thumb = Image.open(BytesIO(thumbnail.content))
    assert max(thumb.size) <= 320
    assert abs(thumb.width / thumb.height - full.width / full.height) < 0.015
    np.testing.assert_allclose(
        np.asarray(thumb), np.asarray(full.resize(thumb.size, Image.Resampling.LANCZOS)), atol=4
    )
    pixels = np.asarray(reduced)
    for i, name in enumerate(("red", "green", "blue")):
        assert (
            preview["histogram"][name]
            == np.bincount(pixels[:, :, i].ravel(), minlength=256).tolist()
        )
    assert {
        name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in hashes
    } == hashes


def test_legacy_load_hydrates_frame_without_rewriting_metadata(tmp_path):
    import json

    from test_frame import IDENTITY

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    record["adjustments"].pop("frame")
    (folder / "metadata.json").write_text(json.dumps(record))
    before = (folder / "metadata.json").read_bytes()
    restarted = make_client(tmp_path)
    restored = restarted.get("/api/images").json()[0]
    assert restored["adjustments"].get("frame") == IDENTITY
    assert (folder / "metadata.json").read_bytes() == before
    url = f"/api/images/{record['id']}"
    edits = {
        "exposure": 0.5,
        "frame": {
            "rotation": 270,
            "straighten": -8,
            "flip_vertical": True,
            "aspect": "3:2",
            "crop": {"x": 0.1, "y": 0.2, "width": 0.7, "height": 0.6},
        },
    }
    saved = restarted.put(url + "/adjustments", json=edits)
    assert saved.status_code == 200
    saved_record = saved.json()
    assert json.loads((folder / "metadata.json").read_text()) == saved_record
    assert make_client(tmp_path).get("/api/images").json()[0] == saved_record
    before = restarted.post(url + "/preview", json={}).json()
    after = restarted.post(url + "/preview", json=edits).json()
    assert before["image"] != after["image"]
    assert make_client(tmp_path).get("/api/images").json()[0] == saved_record


def test_frame_renderer_invalidates_prior_thumbnail_version(tmp_path):
    import json

    from raw_studio.thumbnails import cache_key

    client = make_client(tmp_path)
    record = upload(client).json()
    folder = tmp_path / record["id"]
    version = ["thumbnail-v1", record["id"], record["adjustments"]]
    old_key = hashlib.sha256(json.dumps(version, sort_keys=True).encode()).hexdigest().encode()
    assert cache_key(record) != old_key
    (folder / "thumbnail.cache").write_bytes(old_key + b"\nobsolete thumbnail")
    response = client.get(f"/api/images/{record['id']}/thumbnail")
    assert response.status_code == 200
    assert Image.open(BytesIO(response.content)).size == (12, 8)
    assert (folder / "thumbnail.cache").read_bytes().partition(b"\n")[0] == cache_key(record)


@pytest.mark.parametrize("orientation", range(1, 9))
def test_frame_uses_once_oriented_exif_pixels(tmp_path, orientation):
    import math

    pixels = np.arange(9 * 7 * 3, dtype=np.uint8).reshape(7, 9, 3)
    exif = Image.Exif()
    exif[274] = orientation
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, "PNG", exif=exif)
    original = stream.getvalue()
    upright = {
        1: pixels,
        2: pixels[:, ::-1],
        3: pixels[::-1, ::-1],
        4: pixels[::-1],
        5: pixels.transpose(1, 0, 2),
        6: np.rot90(pixels, -1),
        7: pixels.transpose(1, 0, 2)[::-1, ::-1],
        8: np.rot90(pixels),
    }[orientation]
    client = make_client(tmp_path)
    record = upload(client, original).json()
    assert (record["width"], record["height"]) == (upright.shape[1], upright.shape[0])
    expected = np.rot90(upright, -1)[:, ::-1]
    h, w = expected.shape[:2]
    expected = expected[
        math.floor(h * 0.2 + 1e-9) : math.ceil(h * 0.9 - 1e-9),
        math.floor(w * 0.1 + 1e-9) : math.ceil(w * 0.7 - 1e-9),
    ]
    response = client.post(
        f"/api/images/{record['id']}/export",
        json={
            "format": "png",
            "adjustments": {
                "frame": {
                    "rotation": 90,
                    "flip_horizontal": True,
                    "crop": {"x": 0.1, "y": 0.2, "width": 0.6, "height": 0.7},
                }
            },
        },
    )
    assert response.status_code == 200
    np.testing.assert_array_equal(np.asarray(Image.open(BytesIO(response.content))), expected)
    assert (tmp_path / record["id"] / "original").read_bytes() == original


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
def test_derived_master_remains_unframed_while_export_bakes_geometry(tmp_path, kind):
    import tifffile
    from raw_studio.imaging import render
    from raw_studio.models import Adjustments
    from raw_studio.storage import save_record

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((31, 21))).json()
    folder = tmp_path / record["id"]
    source = np.random.default_rng(8).uniform(0.1, 2, (21, 31, 3)).astype(np.float32)
    tifffile.imwrite(folder / "master.tif", source, photometric="rgb")
    np.save(folder / "preview.npy", source)
    record["kind"] = kind
    edits = Adjustments(
        tone_mapping="reinhard",
        frame={
            "rotation": 270,
            "straighten": 15,
            "crop": {"x": 0.2, "y": 0.3, "width": 0.7, "height": 0.5},
        },
    )
    record["adjustments"] = edits.model_dump()
    save_record(folder, record)
    url = f"/api/images/{record['id']}"
    master = (folder / "master.tif").read_bytes()
    original = (folder / "original").read_bytes()
    response = client.post(
        url + "/export", json={"format": "png", "adjustments": edits.model_dump()}
    )
    assert response.status_code == 200
    expected = render(source, edits)
    np.testing.assert_array_equal(np.asarray(Image.open(BytesIO(response.content))), expected)
    downloaded = client.get(url + f"/{kind}-master")
    assert downloaded.status_code == 200
    assert downloaded.content == master
    np.testing.assert_array_equal(tifffile.imread(BytesIO(downloaded.content)), source)
    assert (folder / "original").read_bytes() == original
    assert (folder / "master.tif").read_bytes() == master


@pytest.mark.parametrize(
    "method,endpoint", [("post", "preview"), ("put", "adjustments"), ("post", "export")]
)
@pytest.mark.parametrize(
    "frame",
    [
        {"crop": {"x": 0.1}},
        {"crop": {"height": 0}},
        {"rotation": True},
        {"straighten": float("nan")},
        {"crop": {"width": float("inf")}},
        {"crop": {"y": -0.1}},
        {"flip_vertical": "true"},
        {"extra": 0},
    ],
)
def test_invalid_geometry_has_safe_422_and_never_saves(tmp_path, method, endpoint, frame):
    import json

    client = make_client(tmp_path)
    record = upload(client).json()
    body = {"frame": frame}
    if endpoint == "export":
        body = {"format": "png", "adjustments": body}
    response = client.request(
        method,
        f"/api/images/{record['id']}/{endpoint}",
        content=json.dumps(body),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert str(tmp_path) not in response.text
    assert client.get("/api/images").json()[0] == record
