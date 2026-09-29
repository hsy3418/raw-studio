"""Local gradients through real API/storage/encoding (synthetic unless named CR2)."""

import base64
import hashlib
import json
from io import BytesIO

import numpy as np
import pytest
from PIL import Image
from raw_studio.models import Adjustments
from test_api import make_client, upload
from test_detail_api import export_pixels, make_master, pattern_bytes, region_pixels
from test_local_masks import mask, settings

FRAME = {"rotation": 90, "straighten": -7.5, "flip_horizontal": True,
         "crop": {"x": .07, "y": .11, "width": .81, "height": .73}}
DETAIL = {"luminance": 70, "color": 85, "sharpening": 55}


def preview_pixels(payload):
    return np.asarray(Image.open(BytesIO(base64.b64decode(payload["image"].split(",")[1]))))


def test_thumbnail_version_invalidates_normalized_v5_key(tmp_path):
    from raw_studio.lens import ENGINE_VERSION
    from raw_studio.storage import record_token
    from raw_studio.thumbnails import cache_key

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (70, 50))).json()
    edits = Adjustments(**record["adjustments"]).model_dump()
    old = ["thumbnail-v5-single-frame-detail", ENGINE_VERSION, record["id"], edits, record_token(record)]
    old_key = hashlib.sha256(json.dumps(old, sort_keys=True).encode()).hexdigest().encode()
    assert cache_key(record) != old_key
    cache = tmp_path / record["id"] / "thumbnail.cache"
    cache.write_bytes(old_key + b"\nstale")
    response = client.get(f"/api/images/{record['id']}/thumbnail")
    assert response.status_code == 200
    assert Image.open(BytesIO(response.content)).size == (70, 50)
    assert cache.read_bytes().startswith(cache_key(record) + b"\n")


def test_current_masks_preview_histogram_guarded_save_reopen_thumbnail(tmp_path):
    client = make_client(tmp_path)
    original = pattern_bytes("noise", (190, 140))
    record = upload(client, original).json()
    url, folder = f"/api/images/{record['id']}", tmp_path / record["id"]
    preview_source = (folder / "preview.npy").read_bytes()
    plain = export_pixels(client, record["id"], {})
    old_preview = client.post(url + "/preview", json={}).json()
    old_thumb = client.get(url + "/thumbnail")
    edits = settings(mask(exposure=-2), mask(inverted=True, exposure=.7)).model_dump()
    edited = export_pixels(client, record["id"], edits)
    assert np.any(edited != plain)
    assert client.get(url).json()["adjustments"]["local_masks"]["items"] == []
    response = client.post(url + "/preview", json=edits)
    assert response.status_code == 200, response.text
    preview = response.json()
    pixels = preview_pixels(preview)
    assert np.any(pixels != preview_pixels(old_preview))
    for channel, name in enumerate(("red", "green", "blue")):
        assert preview["histogram"][name] == np.bincount(pixels[..., channel].ravel(), minlength=256).tolist()
    save = {"adjustments": edits, "expected_adjustments": record["adjustments"], "expected_generation": None}
    assert client.put(url + "/adjustments", json=save).status_code == 200
    reopened = make_client(tmp_path).get(url).json()
    assert reopened["adjustments"]["local_masks"] == edits["local_masks"]
    # A stale pre-mask CAS cannot erase the saved gradient group.
    assert client.put(url + "/adjustments", json=save).status_code == 409
    assert client.get(url).json()["adjustments"]["local_masks"] == edits["local_masks"]
    np.testing.assert_array_equal(export_pixels(client, record["id"], reopened["adjustments"]), edited)
    thumb = client.get(url + "/thumbnail", headers={"If-None-Match": old_thumb.headers["etag"]})
    assert thumb.status_code == 200 and thumb.headers["etag"] != old_thumb.headers["etag"]
    assert np.any(np.asarray(Image.open(BytesIO(thumb.content))) != np.asarray(Image.open(BytesIO(old_thumb.content))))
    assert (folder / "original").read_bytes() == original
    assert (folder / "preview.npy").read_bytes() == preview_source
    client.app.state.source_cache.discard(remove=True)


def test_job_export_uses_current_mask_snapshot_without_saving(tmp_path):
    from test_export_jobs import payload, wait_job

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (190, 140))).json()
    edits = settings(mask(exposure=-2), mask(inverted=True, exposure=.7)).model_dump()
    edited = export_pixels(client, record["id"], edits)
    request = payload(record)
    request["items"][0]["adjustments"] = edits
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    attachment = client.get(job["items"][0]["download_url"])
    np.testing.assert_array_equal(np.asarray(Image.open(BytesIO(attachment.content))), edited)
    assert client.get(f"/api/images/{record['id']}").json()["adjustments"]["local_masks"]["items"] == []


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_lens_detail_mask_frame_export_equals_adjacent_regions(tmp_path, rotation):
    from test_lens import lens_image

    client = make_client(tmp_path)
    record = upload(client, lens_image(size=(631, 479))).json()
    url, folder = f"/api/images/{record['id']}", tmp_path / record["id"]
    source = (folder / "original").read_bytes()
    profile = client.get(url + "/lens-profiles").json()["matched_profile"]
    edits = settings(mask(exposure=-1.5), mask(inverted=True, exposure=.7,
                     start={"x": .2, "y": .7}, end={"x": .8, "y": .1}),
                     detail=DETAIL, frame={**FRAME, "rotation": rotation},
                     lens={"profile": profile, "distortion": True, "tca": True, "vignetting": True},
                     exposure=.3, white_balance_red=1.1).model_dump()
    full = export_pixels(client, record["id"], edits)
    plain = export_pixels(client, record["id"], {**edits, "local_masks": {"version": 1, "items": []}})
    assert np.any(full != plain)
    h, w = full.shape[:2]
    assembled = np.empty_like(full)
    for y in range(0, h, 139):
        for x in range(0, w, 137):
            response = client.post(url + "/detail", json={"adjustments": edits,
                "x": x, "y": y, "width": min(137, w - x), "height": min(139, h - y)})
            assert response.status_code == 200, response.text
            assembled[y:y + 139, x:x + 137] = region_pixels(response.json())
    np.testing.assert_array_equal(assembled, full)
    assert (folder / "original").read_bytes() == source
    client.app.state.source_cache.discard(remove=True)


@pytest.mark.parametrize("kind", ["original", "hdr", "focus", "noise"])
@pytest.mark.parametrize("before", [False, True])
def test_all_kinds_before_defaults_and_masked_regions_preserve_sources(tmp_path, kind, before):
    client = make_client(tmp_path)
    record = (upload(client, pattern_bytes("noise", (211, 157))).json() if kind == "original"
              else make_master(client, tmp_path, kind)[0])
    folder = tmp_path / record["id"]
    source = folder / ("original" if kind == "original" else "master.tif")
    digest = hashlib.sha256(source.read_bytes()).digest()
    preview_source = (folder / "preview.npy").read_bytes()
    edits = settings(mask(exposure=-3), detail=DETAIL, frame=FRAME,
                     tone_mapping="reinhard", exposure=-.5).model_dump()
    effective = ({"tone_mapping": "reinhard"} if kind == "hdr" else {}) if before else edits
    full = export_pixels(client, record["id"], effective)
    response = client.post(f"/api/images/{record['id']}/detail", json={"adjustments": edits,
                           "before": before, "x": 3, "y": 5, "width": 57, "height": 49})
    assert response.status_code == 200, response.text
    np.testing.assert_array_equal(region_pixels(response.json()), full[5:54, 3:60])
    if not before:
        plain = export_pixels(client, record["id"], {**edits, "local_masks": {"version": 1, "items": []}})
        assert np.any(full != plain)
    assert hashlib.sha256(source.read_bytes()).digest() == digest
    assert (folder / "preview.npy").read_bytes() == preview_source
    client.app.state.source_cache.discard(remove=True)


def test_legacy_mask_hydration_is_read_only_and_saved_masks_do_not_change_wb(tmp_path):
    from raw_studio.storage import load_record, save_record
    from test_white_balance_api import cast_bytes

    client = make_client(tmp_path)
    record = upload(client, cast_bytes((200, 160))).json()
    folder, url = tmp_path / record["id"], f"/api/images/{record['id']}"
    saved = load_record(folder)
    del saved["adjustments"]["local_masks"]
    save_record(folder, saved)
    metadata = (folder / "metadata.json").read_bytes()
    assert client.get(url).json()["adjustments"]["local_masks"] == {"version": 1, "items": []}
    assert (folder / "metadata.json").read_bytes() == metadata
    body = {"frame": FRAME, "x": .5, "y": .5}
    plain = client.post(url + "/white-balance", json=body)
    assert plain.status_code == 200
    edits = settings(mask(exposure=4), frame=FRAME, detail=DETAIL, exposure=3).model_dump()
    assert client.put(url + "/adjustments", json=edits).status_code == 200
    after = client.post(url + "/white-balance", json=body)
    assert after.status_code == 200 and after.json() == plain.json()
    # Neutral locating requests deliberately carry defaults, whereas the Frame
    # locating preview keeps masks but requests identity Frame (frontend-owned).
    assert client.post(url + "/preview", json={"frame": FRAME}).status_code == 200
    client.app.state.source_cache.discard(remove=True)


def test_global_transfer_preserves_exact_target_masks_and_presets_reject_mask_category(tmp_path):
    from test_edit_transfer import envelope, seed
    from test_presets import portable

    edits = settings(mask(enabled=False), mask(exposure=0)).model_dump()
    record = seed(tmp_path, adjustments=edits)
    client = make_client(tmp_path)
    url = f"/api/images/{record['id']}"
    response = client.post(url + "/apply-edits", json=envelope(record))
    assert response.status_code == 200, response.text
    actual = client.get(url).json()["adjustments"]
    assert actual["exposure"] == 1 and actual["local_masks"] == edits["local_masks"]
    preset = portable()
    assert client.post("/api/presets", json=preset).status_code == 201
    preset["transfer"]["categories"] = {"local_masks": {"local_masks": edits["local_masks"]}}
    assert client.post("/api/presets", json=preset).status_code == 422


@pytest.mark.parametrize("mode", ["hdr", "focus", "noise"])
def test_actual_stack_worker_ignores_source_local_masks(tmp_path, mode):
    import importlib

    import tifffile

    helper = importlib.import_module(f"test_{mode}_api")
    client = make_client(tmp_path)
    request = helper.bracket(client)
    sources = {image_id: (tmp_path / image_id / "original").read_bytes() for image_id in request["image_ids"]}
    results = []
    for edited in (False, True):
        if edited:
            for image_id in request["image_ids"]:
                response = client.put(f"/api/images/{image_id}/adjustments",
                                      json=settings(mask(exposure=-4), frame=FRAME).model_dump())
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


def test_actual_cr2_local_masks_lens_detail_frame_png_parity_and_source_hashes(tmp_path):
    import time
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not path.exists():
        pytest.skip("supplied Canon RAW fixture is not installed")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    client = make_client(tmp_path)
    start = time.monotonic()
    response = upload(client, path.read_bytes(), path.name)
    assert response.status_code == 201, response.text
    record = response.json()
    url, folder = f"/api/images/{record['id']}", tmp_path / record["id"]
    preview_digest = hashlib.sha256((folder / "preview.npy").read_bytes()).digest()
    profile = client.get(url + "/lens-profiles").json()["matched_profile"]
    assert profile is not None
    edits = settings(mask(exposure=-2), mask(inverted=True, exposure=.5,
                     start={"x": .1, "y": .8}, end={"x": .9, "y": .2}),
                     detail=DETAIL, lens={"profile": profile, "distortion": True},
                     frame={"rotation": 90, "straighten": 5, "flip_vertical": True,
                            "crop": {"x": .15, "y": .17, "width": .4, "height": .4}}).model_dump()
    baseline = client.post(url + "/preview", json={**edits, "local_masks": {"version": 1, "items": []}})
    preview = client.post(url + "/preview", json=edits)
    assert preview.status_code == baseline.status_code == 200
    assert np.any(preview_pixels(preview.json()) != preview_pixels(baseline.json()))
    assert client.put(url + "/adjustments", json=edits).status_code == 200
    assert make_client(tmp_path).get(url).json()["adjustments"]["local_masks"] == edits["local_masks"]
    assert client.get(url + "/thumbnail").status_code == 200
    regions = []
    for x in (100, 228):
        response = client.post(url + "/detail", json={"adjustments": edits,
            "x": x, "y": 200, "width": 128, "height": 96})
        assert response.status_code == 200, response.text
        regions.append(region_pixels(response.json()))
    full = export_pixels(client, record["id"], edits)
    assert full.shape[:2] == (preview.json()["output_height"], preview.json()["output_width"])
    for x, region in zip((100, 228), regions, strict=True):
        np.testing.assert_array_equal(region, full[200:296, x:x + 128])
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
    assert hashlib.sha256((folder / "original").read_bytes()).hexdigest() == digest
    assert hashlib.sha256((folder / "preview.npy").read_bytes()).digest() == preview_digest
    print({"fixture_sha256": digest, "source": [record["width"], record["height"]],
           "output": [full.shape[1], full.shape[0]], "elapsed_s": time.monotonic() - start})
    client.app.state.source_cache.discard(remove=True)
    assert client.delete(url).status_code == 204


@pytest.mark.parametrize("route", ["adjustments", "preview", "export", "detail"])
@pytest.mark.parametrize("change", [{"enabled": 1}, {"name": "a\ud800b"}, {"id": "../path"},
                                    {"end": {"x": 0.000999, "y": .5}}, {"exposure": 4.01}])
def test_invalid_masks_rejected_by_all_legacy_routes_without_saving(tmp_path, route, change):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (30, 20))).json()
    url, folder = f"/api/images/{record['id']}", tmp_path / record["id"]
    metadata = (folder / "metadata.json").read_bytes()
    edits = {"local_masks": {"version": 1, "items": [mask(**change)]}}
    body = edits
    if route == "export":
        body = {"format": "png", "adjustments": edits}
    elif route == "detail":
        body = {"adjustments": edits, "x": 0, "y": 0, "width": 10, "height": 10}
    response = getattr(client, "put" if route == "adjustments" else "post")(
        url + "/" + route, content=json.dumps(body), headers={"content-type": "application/json"})
    assert response.status_code == 422, response.text
    assert (folder / "metadata.json").read_bytes() == metadata


def test_reduced_mask_preview_and_thumbnail_use_bounded_tiles_without_full_decode(tmp_path, monkeypatch):
    import raw_studio.app as module
    from raw_studio import imaging
    from raw_studio.frame import FrameRenderer

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("halo", (1700, 1100))).json()
    folder, url = tmp_path / record["id"], f"/api/images/{record['id']}"
    source = np.load(folder / "preview.npy")
    assert source.shape[1] == 1280
    edits = settings(mask(exposure=-2), detail=DETAIL, frame=FRAME)
    geometry = FrameRenderer(source, edits.frame, full_size=(1700, 1100))
    expected = imaging.preview_payload(source, edits, full_size=(1700, 1100))
    observed = []
    real = imaging.exposure_multiplier
    def bounded(framed, masks, rr, cc):
        observed.append((rr.stop - rr.start, cc.stop - cc.start))
        assert max(observed[-1]) <= 256
        return real(framed, masks, rr, cc)
    def forbidden(*args, **kwargs):
        raise AssertionError("Reduced render must not decode original or allocate source-sized masks")
    monkeypatch.setattr(module, "decode", forbidden)
    monkeypatch.setattr(imaging, "exposure_multiplier", bounded)
    preview = client.post(url + "/preview", json=edits.model_dump())
    assert preview.status_code == 200, preview.text
    assert (preview.json()["output_width"], preview.json()["output_height"]) == (geometry.output_width, geometry.output_height)
    np.testing.assert_array_equal(preview_pixels(preview.json()), preview_pixels(expected))
    assert client.put(url + "/adjustments", json=edits.model_dump()).status_code == 200
    assert client.get(url + "/thumbnail").status_code == 200
    assert observed
