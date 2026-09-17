"""Independent native references and resource/compatibility verification."""

import base64
import json
from io import BytesIO
from pathlib import Path

import lensfunpy as lf
import numpy as np
import pytest
from PIL import Image
from raw_studio.frame import FrameRenderer, _bilinear
from raw_studio.imaging import correction_renderer, decode, render
from raw_studio.lens import database, profile_context, validate_lens
from raw_studio.lens_sampler import MAP_TILE, LensSampler
from raw_studio.models import Adjustments
from raw_studio.storage import load_record, save_record
from test_api import make_client, upload
from test_lens import lens_image


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_all_corrections_match_native_then_creative_frame(tmp_path, rotation):
    client = make_client(tmp_path)
    record = upload(client, lens_image(size=(271, 181))).json()
    folder = tmp_path / record["id"]
    info, camera, profiles = profile_context(folder, record)
    settings = Adjustments(
        lens={
            "profile": info["matched_profile"],
            "distortion": True,
            "tca": True,
            "vignetting": True,
        },
        frame={
            "rotation": rotation,
            "flip_horizontal": True,
            "flip_vertical": True,
            "straighten": -7,
            "crop": {"x": 0.1, "y": 0.1, "width": 0.8, "height": 0.8},
        },
    )
    linear = decode(folder / "original")
    profile = profiles[settings.lens.profile]
    modifier = lf.Modifier(profile, camera.crop_factor, 271, 181)
    modifier.initialize(
        35,
        4,
        1000,
        scale=1,
        pixel_format=np.float32,
        flags=lf.ModifyFlags.DISTORTION | lf.ModifyFlags.TCA | lf.ModifyFlags.VIGNETTING,
    )
    reference = linear.copy()
    assert modifier.apply_color_modification(reference)
    whole_map = modifier.apply_subpixel_geometry_distortion()
    coordinates = np.empty_like(whole_map)
    for top in range(0, 181, MAP_TILE):
        for left in range(0, 271, MAP_TILE):
            height, width = min(MAP_TILE, 181 - top), min(MAP_TILE, 271 - left)
            coordinates[top : top + height, left : left + width] = (
                modifier.apply_subpixel_geometry_distortion(left, top, width, height)
            )
    # Native-vs-native diagnostic only, not production render/region parity.
    # Lensfun 0.3.4 (lensfunpy 1.18.0) steps float32 coordinates in mod-subpix.cpp;
    # its PTLens kernel in mod-coord-sse.cpp also switches SIMD/scalar paths with
    # row alignment and scalar tails. Different block widths/origins need not
    # agree to 1e-3 px: this 271x181 fixture reached 0.04277587 px on x86 CI
    # (run 35173463713), versus 0.00048828125 px on ARM. Keep an empirical
    # 0.05-source-pixel bound here, not a general native accuracy guarantee.
    # The render reference below uses the same globally anchored native tiles
    # as production; its tight bound and exact output-tile equality stay strict.
    np.testing.assert_allclose(coordinates, whole_map, atol=0.05, rtol=0)
    corrected = np.stack(
        [
            _bilinear(reference, coordinates[..., channel, 0], coordinates[..., channel, 1])[
                ..., channel
            ]
            for channel in range(3)
        ],
        -1,
    )
    expected = FrameRenderer(corrected, settings.frame)
    actual = correction_renderer(
        linear, settings, lens_context=validate_lens(folder, record, settings.lens)
    )

    def assemble(renderer, tile_size):
        output = np.empty((renderer.height, renderer.width, 3), np.float32)
        for rows, columns, tile in renderer.tiles(tile_size):
            output[rows, columns] = tile
        return output

    # Native SIMD reciprocal and global-origin float arithmetic have tiny errors.
    np.testing.assert_allclose(assemble(actual, 29), assemble(expected, 47), atol=6e-5, rtol=1e-4)
    np.testing.assert_array_equal(assemble(actual, 31), assemble(actual, 256))


def test_detail_only_allocates_bounded_global_tiles(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    original = lens_image(size=(1700, 1100))
    record = upload(client, original).json()
    url = f"/api/images/{record['id']}"
    info = client.get(url + "/lens-profiles").json()
    edits = {
        "lens": {
            "profile": info["matched_profile"],
            "distortion": True,
            "tca": True,
            "vignetting": True,
        },
        "frame": {"rotation": 90, "straighten": 5},
    }
    sizes = []
    native_tile = LensSampler._tile

    def bounded(self, left, top):
        assert left % MAP_TILE == top % MAP_TILE == 0
        result = native_tile(self, left, top)
        sizes.append(result.shape)
        assert len(self.cache) <= 8
        assert result.shape[0] <= MAP_TILE and result.shape[1] <= MAP_TILE
        return result

    monkeypatch.setattr(LensSampler, "_tile", bounded)
    response = client.post(
        url + "/detail", json={"adjustments": edits, "x": 400, "y": 700, "width": 27, "height": 19}
    )
    assert response.status_code == 200, response.text
    assert sizes and len(sizes) < 25
    region = np.asarray(
        Image.open(BytesIO(base64.b64decode(response.json()["image"].split(",")[1])))
    )
    exported = client.post(url + "/export", json={"adjustments": edits, "format": "png"})
    assert exported.status_code == 200
    np.testing.assert_array_equal(
        region, np.asarray(Image.open(BytesIO(exported.content)))[700:719, 400:427]
    )
    assert (tmp_path / record["id"] / "original").read_bytes() == original


@pytest.mark.parametrize("orientation", [2, 3, 4, 5, 6, 7, 8])
def test_unverified_exif_axes_reject_explicitly(tmp_path, orientation):
    client = make_client(tmp_path)
    record = upload(client, lens_image(orientation=orientation)).json()
    url = f"/api/images/{record['id']}"
    info = client.get(url + "/lens-profiles").json()
    assert info["status"] == "unsupported"
    assert "orientation" in info["reason"]
    assert client.post(url + "/preview", json={"lens": {"distortion": True}}).status_code == 422
    assert client.post(url + "/preview", json={}).status_code == 200


def test_legacy_original_metadata_manual_selection_and_source_immutability(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, lens_image(lens="")).json()
    folder = tmp_path / record["id"]
    record.pop("lens_metadata")
    record["adjustments"].pop("lens")
    save_record(folder, record)
    original, preview, saved = [
        (folder / p).read_bytes() for p in ("original", "preview.npy", "metadata.json")
    ]
    url = f"/api/images/{record['id']}"
    info = client.get(url + "/lens-profiles").json()
    assert info["status"] == "ready" and info["matched_profile"] is None
    assert info["lens"] is None
    assert info["profiles"]
    profile = next(p for p in info["profiles"] if p["distortion"])
    edits = {"lens": {"profile": profile["id"], "distortion": True}}
    assert client.post(url + "/preview", json=edits).status_code == 200
    assert (folder / "metadata.json").read_bytes() == saved
    assert client.put(url + "/adjustments", json=edits).status_code == 200
    assert load_record(folder)["adjustments"]["lens"]["profile"] == profile["id"]
    assert (folder / "original").read_bytes() == original
    assert (folder / "preview.npy").read_bytes() == preview


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
def test_masters_never_claim_optical_identity(tmp_path, kind):
    client = make_client(tmp_path)
    record = upload(client, lens_image()).json()
    record["kind"] = kind
    save_record(tmp_path / record["id"], record)
    url = f"/api/images/{record['id']}"
    info = client.get(url + "/lens-profiles").json()
    assert info["status"] == "unsupported" and not info["profiles"]
    assert "masters" in info["reason"]
    assert client.put(url + "/adjustments", json={"lens": {"distortion": True}}).status_code == 422


def test_disabled_lens_is_exact_legacy_identity(tmp_path):
    linear = np.random.default_rng(42).random((171, 233, 3), dtype=np.float32)
    settings = Adjustments(frame={"rotation": 270, "straighten": 6}, exposure=0.2)
    before = render(linear, settings)
    settings.lens.profile = "obsolete-version"
    np.testing.assert_array_equal(render(linear, settings), before)


def test_supplied_canon_raw_distortion_only(tmp_path):
    path = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not path.exists():
        pytest.skip("supplied Canon RAW fixture is not installed")
    client = make_client(tmp_path)
    record = upload(client, path.read_bytes(), path.name).json()
    url = f"/api/images/{record['id']}"
    info = client.get(url + "/lens-profiles").json()
    assert info["camera"] == "Canon EOS 5D Mark III"
    assert info["lens"] == "EF17-40mm f/4L USM"
    assert info["focal_length"] == 29 and info["aperture"] == 4
    selected = next(p for p in info["profiles"] if p["id"] == info["matched_profile"])
    assert selected["distortion"] and not selected["tca"] and not selected["vignetting"]
    settings = {"lens": {"profile": selected["id"], "distortion": True}}
    corrected = client.post(url + "/preview", json=settings)
    plain = client.post(url + "/preview", json={})
    assert corrected.status_code == 200
    assert corrected.json()["image"] != plain.json()["image"]
    assert (
        client.post(
            url + "/detail",
            json={"adjustments": settings, "x": 700, "y": 500, "width": 31, "height": 23},
        ).status_code
        == 200
    )
    for operation in ("tca", "vignetting"):
        invalid = {"lens": {"profile": selected["id"], operation: True}}
        response = client.put(url + "/adjustments", json=invalid)
        assert response.status_code == 422 and operation in response.json()["detail"]
    assert (tmp_path / record["id"] / "original").read_bytes() == path.read_bytes()
    client.app.state.source_cache.discard(remove=True)


def test_database_ignores_mutable_host_paths(monkeypatch):
    database.cache_clear()
    original = lf.Database
    calls = []

    def observe(*args, **kwargs):
        calls.append(kwargs)
        return original(*args, **kwargs)

    monkeypatch.setattr(lf, "Database", observe)
    assert database().cameras
    assert calls == [{"load_common": False, "load_bundled": True}]
    database.cache_clear()


def test_profile_id_survives_restart(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, lens_image()).json()
    url = f"/api/images/{record['id']}/lens-profiles"
    first = client.get(url).json()
    database.cache_clear()
    assert make_client(tmp_path).get(url).json() == first
    assert "1.18.0-bundled-v1" in first["matched_profile"]
    json.dumps(first, allow_nan=False)


def test_reduced_preview_and_thumbnail_follow_corrected_full_field_of_view(tmp_path):
    """Smooth spatial landmarks separate geometry drift from JPEG/high-frequency aliasing."""
    width, height = 1700, 1100
    y, x = np.indices((height, width))
    spot = np.exp(-((x - 450) ** 2 + (y - 350) ** 2) / 25000)
    pixels = np.stack([40 + x * 110 / width + 40 * spot,
                       50 + y * 90 / height, 60 + 80 * spot], axis=-1).astype(np.uint8)
    header = Image.open(BytesIO(lens_image())).getexif()
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, 'PNG', exif=header)
    client = make_client(tmp_path)
    record = upload(client, stream.getvalue()).json()
    folder = tmp_path / record['id']
    url = f"/api/images/{record['id']}"
    selected = client.get(url + '/lens-profiles').json()['matched_profile']
    edits = Adjustments(lens={'profile': selected, 'distortion': True, 'tca': True,
                              'vignetting': True}, frame={'rotation': 90, 'straighten': 5,
                              'crop': {'x': .1, 'y': .15, 'width': .7, 'height': .7}})
    full = render(decode(folder / 'original'), edits,
                  lens_context=validate_lens(folder, record, edits.lens))
    preview = client.post(url + '/preview', json=edits.model_dump()).json()
    assert [preview['output_width'], preview['output_height']] == [full.shape[1], full.shape[0]]
    shown = np.asarray(Image.open(BytesIO(base64.b64decode(preview['image'].split(',')[1]))))
    assert max(shown.shape[:2]) < max(full.shape[:2])
    reference = np.asarray(Image.fromarray(full).resize(
        (shown.shape[1], shown.shape[0]), Image.Resampling.LANCZOS))
    difference = np.abs(shown.astype(float) - reference.astype(float))
    assert difference.mean() < 1
    assert np.quantile(difference, .99) <= 3
    assert client.put(url + '/adjustments', json=edits.model_dump()).status_code == 200
    thumbnail = np.asarray(Image.open(BytesIO(client.get(url + '/thumbnail').content)))
    thumb_reference = np.asarray(Image.fromarray(full).resize(
        (thumbnail.shape[1], thumbnail.shape[0]), Image.Resampling.LANCZOS))
    thumb_error = np.abs(thumbnail.astype(float) - thumb_reference.astype(float))
    assert thumb_error.mean() < 1.5
    assert np.quantile(thumb_error, .99) <= 4
    # Confirm the source actually used a reduced immutable preview, not a full-source shortcut.
    cached = np.load(folder / 'preview.npy', mmap_mode='r')
    assert max(cached.shape[:2]) == 1280
    assert cached.shape[0] < height and cached.shape[1] < width
