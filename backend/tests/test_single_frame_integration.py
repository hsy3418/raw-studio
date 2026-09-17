"""Unified single-frame filters through real storage, lens, Frame and API paths."""

import hashlib
import json
from io import BytesIO

import numpy as np
import pytest
from PIL import Image
from raw_studio.models import Adjustments
from test_api import make_client, upload
from test_detail_api import export_pixels, pattern_bytes, region_pixels

ALL = {"luminance": 100, "color": 100, "sharpening": 100}
FRAME = {
    "rotation": 90,
    "straighten": -7.5,
    "flip_horizontal": True,
    "crop": {"x": 0.07, "y": 0.11, "width": 0.81, "height": 0.73},
}


def test_thumbnail_renderer_version_invalidates_normalized_old_key(tmp_path):
    from raw_studio.lens import ENGINE_VERSION
    from raw_studio.thumbnails import cache_key

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (70, 50))).json()
    record["adjustments"] = Adjustments(**record["adjustments"]).model_dump()
    old = ["thumbnail-v4-lens", ENGINE_VERSION, record["id"], record["adjustments"]]
    old_key = hashlib.sha256(json.dumps(old, sort_keys=True).encode()).hexdigest().encode()
    assert cache_key(record) != old_key
    folder = tmp_path / record["id"]
    (folder / "thumbnail.cache").write_bytes(old_key + b"\nstale")
    response = client.get(f"/api/images/{record['id']}/thumbnail")
    assert response.status_code == 200
    assert Image.open(BytesIO(response.content)).size == (70, 50)
    assert (folder / "thumbnail.cache").read_bytes().startswith(cache_key(record) + b"\n")


@pytest.mark.parametrize("control", ["luminance", "color", "sharpening"])
def test_each_control_changes_preview_thumbnail_export_and_uses_current_snapshot(tmp_path, control):
    client = make_client(tmp_path)
    original = pattern_bytes("noise", (190, 140))
    record = upload(client, original).json()
    url = f"/api/images/{record['id']}"
    folder = tmp_path / record["id"]
    preview_source = (folder / "preview.npy").read_bytes()
    base = export_pixels(client, record["id"], {})
    old_preview = client.post(url + "/preview", json={}).json()
    old_thumb = client.get(url + "/thumbnail")
    edits = {"detail": {control: 100}}
    # No save: exporting current edits must not fall back to persisted defaults.
    changed = export_pixels(client, record["id"], edits)
    assert np.any(base != changed)
    preview = client.post(url + "/preview", json=edits)
    assert preview.status_code == 200
    assert preview.json()["image"] != old_preview["image"]
    assert client.put(url + "/adjustments", json=edits).status_code == 200
    restored = make_client(tmp_path).get("/api/images").json()[0]["adjustments"]
    assert restored["detail"][control] == 100
    np.testing.assert_array_equal(export_pixels(client, record["id"], restored), changed)
    thumb = client.get(url + "/thumbnail", headers={"If-None-Match": old_thumb.headers["etag"]})
    assert thumb.status_code == 200
    assert thumb.headers["etag"] != old_thumb.headers["etag"]
    assert thumb.content != old_thumb.content
    assert (folder / "original").read_bytes() == original
    assert (folder / "preview.npy").read_bytes() == preview_source
    client.app.state.source_cache.discard(remove=True)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_lens_frame_combined_detail_exact_regions_export_and_float_halos(tmp_path, rotation):
    from raw_studio.imaging import correction_renderer, decode
    from raw_studio.lens import validate_lens
    from raw_studio.single_frame import apply_detail, filtered_tiles
    from test_lens import lens_image

    client = make_client(tmp_path)
    record = upload(client, lens_image(size=(631, 479))).json()
    url = f"/api/images/{record['id']}"
    folder = tmp_path / record["id"]
    selected = client.get(url + "/lens-profiles").json()["matched_profile"]
    settings = Adjustments(
        detail=ALL,
        frame={**FRAME, "rotation": rotation},
        lens={"profile": selected, "distortion": True, "tca": True, "vignetting": True},
        exposure=0.3,
        white_balance_red=1.1,
    )
    full = export_pixels(client, record["id"], settings.model_dump())
    h, w = full.shape[:2]
    assembled = np.empty_like(full)
    for y in range(0, h, 139):
        for x in range(0, w, 137):
            response = client.post(
                url + "/detail",
                json={
                    "adjustments": settings.model_dump(),
                    "x": x,
                    "y": y,
                    "width": min(137, w - x),
                    "height": min(139, h - y),
                },
            )
            assert response.status_code == 200, response.text
            assembled[y : y + 139, x : x + 137] = region_pixels(response.json())
    np.testing.assert_array_equal(assembled, full)
    framed = correction_renderer(
        decode(folder / "original"),
        settings,
        lens_context=validate_lens(folder, record, settings.lens),
    )
    unfiltered = np.empty((h, w, 3), np.float32)
    for rr, cc, tile in framed.tiles():
        unfiltered[rr, cc] = tile
    expected = apply_detail(unfiltered, settings.detail)
    for size in (31, 127, 256):
        actual = np.empty_like(expected)
        for rr, cc, tile in filtered_tiles(framed, settings.detail, tile_size=size):
            actual[rr, cc] = tile
        np.testing.assert_array_equal(actual, expected)
    client.app.state.source_cache.discard(remove=True)


def test_small_detail_allocations_are_only_region_plus_finite_halo(tmp_path, monkeypatch):
    import raw_studio.single_frame as module

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (1100, 900))).json()
    observed = []
    original = module.apply_detail

    def observe(linear, settings):
        observed.append(linear.shape)
        assert max(linear.shape[:2]) <= 262
        return original(linear, settings)

    monkeypatch.setattr(module, "apply_detail", observe)
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={
            "adjustments": {"detail": ALL, "frame": FRAME},
            "x": 99,
            "y": 107,
            "width": 13,
            "height": 11,
        },
    )
    assert response.status_code == 200, response.text
    assert observed == [(17, 19, 3)]
    client.app.state.source_cache.discard(remove=True)


@pytest.mark.parametrize("kind", ["original", "hdr", "focus", "noise"])
@pytest.mark.parametrize("before", [False, True])
def test_originals_and_masters_detail_before_defaults_and_immutable_payloads(
    tmp_path, kind, before
):
    from test_detail_api import make_master

    client = make_client(tmp_path)
    if kind == "original":
        record = upload(client, pattern_bytes("noise", (211, 157))).json()
    else:
        record, _ = make_master(client, tmp_path, kind)
    folder = tmp_path / record["id"]
    source = folder / ("original" if kind == "original" else "master.tif")
    digest = hashlib.sha256(source.read_bytes()).digest()
    edits = {"detail": ALL, "frame": FRAME, "tone_mapping": "reinhard", "exposure": -0.5}
    effective = ({"tone_mapping": "reinhard"} if kind == "hdr" else {}) if before else edits
    full = export_pixels(client, record["id"], effective)
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": edits, "before": before, "x": 3, "y": 5, "width": 57, "height": 49},
    )
    assert response.status_code == 200, response.text
    np.testing.assert_array_equal(region_pixels(response.json()), full[5:54, 3:60])
    assert hashlib.sha256(source.read_bytes()).digest() == digest
    client.app.state.source_cache.discard(remove=True)


def test_legacy_detail_hydrates_read_only_and_zero_render_is_exact_old_path(tmp_path, monkeypatch):
    import raw_studio.single_frame as module
    from raw_studio.imaging import _render_tile, correction_renderer, decode, render
    from raw_studio.storage import load_record, save_record

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise")).json()
    folder = tmp_path / record["id"]
    saved = load_record(folder)
    del saved["adjustments"]["detail"]
    save_record(folder, saved)
    metadata = (folder / "metadata.json").read_bytes()
    assert client.get("/api/images").json()[0]["adjustments"]["detail"] == {
        "luminance": 0,
        "color": 0,
        "sharpening": 0,
    }
    assert (folder / "metadata.json").read_bytes() == metadata
    linear = decode(folder / "original")
    settings = Adjustments(frame=FRAME, exposure=0.2, white_balance_red=1.3)
    framed = correction_renderer(linear, settings)
    expected = np.empty((framed.height, framed.width, 3), np.uint8)
    for rr, cc, tile in framed.tiles():
        expected[rr, cc] = _render_tile(tile, settings)

    def forbidden(*args):
        raise AssertionError("all-zero must not filter or round-trip color space")

    monkeypatch.setattr(module, "apply_detail", forbidden)
    np.testing.assert_array_equal(render(linear, settings), expected)
    assert module.apply_detail is forbidden


def test_saved_detail_never_changes_neutral_sampler(tmp_path):
    from test_white_balance_api import cast_bytes

    client = make_client(tmp_path)
    record = upload(client, cast_bytes((200, 160))).json()
    url = f"/api/images/{record['id']}"
    body = {"frame": FRAME, "x": 0.5, "y": 0.5}
    before = client.post(url + "/white-balance", json=body)
    assert before.status_code == 200, before.text
    assert (
        client.put(
            url + "/adjustments",
            json={"detail": ALL, "white_balance_red": 3, "frame": FRAME, "exposure": 3},
        ).status_code
        == 200
    )
    after = client.post(url + "/white-balance", json=body)
    assert after.status_code == 200, after.text
    assert after.json() == before.json()
    client.app.state.source_cache.discard(remove=True)


@pytest.mark.parametrize("mode", ["hdr", "focus", "noise"])
def test_actual_stacking_worker_ignores_all_single_frame_source_edits(tmp_path, mode):
    import importlib

    import tifffile

    helper = importlib.import_module(f"test_{mode}_api")
    client = make_client(tmp_path)
    request = helper.bracket(client)
    sources = {
        image_id: (tmp_path / image_id / "original").read_bytes()
        for image_id in request["image_ids"]
    }
    results = []
    for edited in (False, True):
        if edited:
            for image_id in request["image_ids"]:
                response = client.put(
                    f"/api/images/{image_id}/adjustments",
                    json={"detail": ALL, "frame": FRAME, "exposure": -3},
                )
                assert response.status_code == 200
        response = client.post(f"/api/{mode}/jobs", json=request)
        assert response.status_code == 202, response.text
        job = helper.wait_job(client, response.json()["id"])
        assert job["status"] == "succeeded", job
        master = client.get(f"/api/images/{job['result_id']}/{mode}-master")
        assert master.status_code == 200
        results.append(tifffile.imread(BytesIO(master.content)))
    np.testing.assert_array_equal(*results)
    for image_id, source in sources.items():
        assert (tmp_path / image_id / "original").read_bytes() == source


def test_reduced_preview_uses_same_canonical_field_without_full_decode(tmp_path, monkeypatch):
    import raw_studio.app as module
    import raw_studio.single_frame as filters
    from raw_studio.frame import FrameRenderer
    from raw_studio.imaging import render

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("halo", (1700, 1100))).json()
    folder = tmp_path / record["id"]
    source = np.load(folder / "preview.npy")
    assert source.shape[1] == 1280
    settings = Adjustments(detail=ALL, frame=FRAME)
    expected = render(source, settings, full_size=(1700, 1100))
    geometry = FrameRenderer(source, settings.frame, full_size=(1700, 1100))

    def forbidden(*args, **kwargs):
        raise AssertionError("Fit and thumbnails must not decode the original")

    monkeypatch.setattr(module, "decode", forbidden)
    shapes = []
    original = filters.apply_detail

    def bounded(linear, detail):
        shapes.append(linear.shape)
        assert max(linear.shape[:2]) <= 262
        return original(linear, detail)

    monkeypatch.setattr(filters, "apply_detail", bounded)
    response = client.post(f"/api/images/{record['id']}/preview", json=settings.model_dump())
    assert response.status_code == 200, response.text
    payload = response.json()
    assert (payload["output_width"], payload["output_height"]) == (
        geometry.output_width,
        geometry.output_height,
    )
    assert (payload["width"], payload["height"]) == (expected.shape[1], expected.shape[0])
    assert payload["width"] < payload["output_width"]
    assert (
        client.put(
            f"/api/images/{record['id']}/adjustments", json=settings.model_dump()
        ).status_code
        == 200
    )
    assert client.get(f"/api/images/{record['id']}/thumbnail").status_code == 200
    assert shapes
