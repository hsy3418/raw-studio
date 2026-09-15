"""Numerical Frame contract checks; these are generated, not camera-quality fixtures."""

import numpy as np
import pytest
from pydantic import ValidationError
from raw_studio.models import Adjustments

IDENTITY = {
    "rotation": 0,
    "flip_horizontal": False,
    "flip_vertical": False,
    "straighten": 0,
    "crop": {"x": 0, "y": 0, "width": 1, "height": 1},
    "aspect": "free",
}


def test_legacy_adjustments_hydrate_independent_identity_frames():
    first = Adjustments(exposure=1)
    second = Adjustments()
    assert first.model_dump().get("frame") == IDENTITY
    first.frame.crop.x = 0.2
    assert second.model_dump()["frame"] == IDENTITY


@pytest.mark.parametrize(
    "invalid",
    [
        {"rotation": 45},
        {"rotation": True},
        {"rotation": 90.0},
        {"rotation": "90"},
        {"flip_horizontal": 1},
        {"flip_vertical": "false"},
        {"straighten": 45.01},
        {"straighten": -45.01},
        {"straighten": float("nan")},
        {"straighten": float("inf")},
        {"straighten": "1"},
        {"straighten": True},
        {"aspect": "5:4"},
        {"unknown": 1},
        {"crop": {"unknown": 0}},
        {"crop": {"x": -0.1}},
        {"crop": {"width": 0}},
        {"crop": {"height": 0.0009}},
        {"crop": {"x": 0.2, "width": 0.80000000001}},
        {"crop": {"y": 0.2, "height": 0.80000000001}},
        {"crop": {"width": float("inf")}},
        {"crop": {"x": float("nan")}},
        {"crop": {"x": "0"}},
        {"crop": {"height": True}},
    ],
)
def test_frame_rejects_invalid_geometry(invalid):
    with pytest.raises(ValidationError):
        Adjustments(frame=invalid)


@pytest.mark.parametrize("angle", [-45, 0, 45])
def test_valid_frame_accepts_numeric_edges_and_all_aspects(angle):
    for aspect in ["free", "original", "1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"]:
        settings = Adjustments(
            frame={
                "straighten": angle,
                "aspect": aspect,
                "crop": {"x": 0.1, "y": 0.2, "width": 0.9, "height": 0.8},
            }
        )
        assert settings.frame.straighten == angle
        assert settings.frame.aspect == aspect


@pytest.mark.parametrize("size", [(11, 7), (7, 11)])
@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize(
    "horizontal,vertical", [(False, False), (True, False), (False, True), (True, True)]
)
def test_exact_rotated_axis_flips_and_crop(size, rotation, horizontal, vertical):
    from io import BytesIO

    from PIL import Image
    from raw_studio.imaging import export_image, render, srgb_to_linear
    from raw_studio.models import ExportRequest

    width, height = size
    source = np.arange(width * height * 3, dtype=np.uint8).reshape(height, width, 3)
    linear = srgb_to_linear(source)
    before = linear.copy()
    edits = Adjustments(
        frame={
            "rotation": rotation,
            "flip_horizontal": horizontal,
            "flip_vertical": vertical,
            "crop": {"x": 0.2, "y": 0.1, "width": 0.6, "height": 0.7},
        }
    )
    expected = np.rot90(source, -rotation // 90)
    if horizontal:
        expected = expected[:, ::-1]
    if vertical:
        expected = expected[::-1]
    h, w = expected.shape[:2]
    expected = expected[
        int(np.floor(h * 0.1 + 1e-9)) : int(np.ceil(h * 0.8 - 1e-9)),
        int(np.floor(w * 0.2 + 1e-9)) : int(np.ceil(w * 0.8 - 1e-9)),
    ]
    np.testing.assert_array_equal(render(linear, edits), expected)
    request = ExportRequest(adjustments=edits, format="png")
    np.testing.assert_array_equal(
        np.asarray(Image.open(BytesIO(export_image(linear, request)))), expected
    )
    np.testing.assert_array_equal(linear, before)


def test_identity_render_is_bit_exact_and_keeps_source():
    from raw_studio.imaging import _render_tile, render

    source = np.random.default_rng(8).uniform(-0.1, 4, (17, 23, 3)).astype(np.float32)
    original = source.copy()
    edits = Adjustments(exposure=0.25, temperature=20, tone_mapping="reinhard")
    np.testing.assert_array_equal(render(source, edits), _render_tile(source, edits))
    np.testing.assert_array_equal(source, original)


def collect_frame(renderer, tile_size=256):
    output = np.empty((renderer.height, renderer.width, 3), dtype=np.float32)
    covered = np.zeros(output.shape[:2], dtype=np.uint8)
    for rows, columns, tile in renderer.tiles(tile_size):
        assert tile.shape[0] <= min(tile_size, 256)
        assert tile.shape[1] <= min(tile_size, 256)
        output[rows, columns] = tile
        covered[rows, columns] += 1
    assert np.all(covered == 1)
    return output


@pytest.mark.parametrize("size", [(181, 103), (103, 181), (1, 71), (71, 1), (1, 1)])
@pytest.mark.parametrize("angle", [-45, -19.7, 0.01, 19.7, 45])
def test_straighten_safe_dimensions_landmarks_and_tile_invariance(size, angle):
    import math

    from raw_studio.frame import FrameRenderer

    width, height = size
    y, x = np.mgrid[:height, :width]
    source = np.stack([x, y, np.ones_like(x)], axis=-1).astype(np.float32)
    before = source.copy()
    frame = Adjustments(frame={"straighten": angle}).frame
    renderer = FrameRenderer(source, frame)
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    scale = min(width / (width * c + height * abs(s)), height / (width * abs(s) + height * c))
    safe_w, safe_h = max(1, math.floor(width * scale)), max(1, math.floor(height * scale))
    assert (renderer.width, renderer.height) == (safe_w, safe_h)
    actual = collect_frame(renderer, 7)
    np.testing.assert_array_equal(actual, collect_frame(renderer, 64))
    oy, ox = np.mgrid[:safe_h, :safe_w]
    dx, dy = ox + 0.5 - safe_w / 2, oy + 0.5 - safe_h / 2
    sx = c * dx + s * dy + width / 2 - 0.5
    sy = -s * dx + c * dy + height / 2 - 0.5
    assert sx.min() >= -0.5 and sx.max() <= width - 0.5
    assert sy.min() >= -0.5 and sy.max() <= height - 0.5
    expected = np.stack([sx.clip(0, width - 1), sy.clip(0, height - 1), np.ones_like(sx)], axis=-1)
    np.testing.assert_allclose(actual, expected, atol=2e-5)
    assert np.all(actual[:, :, 2] == 1), "No black/transparent wedges"
    np.testing.assert_array_equal(source, before)


def test_frame_tiles_are_bounded_even_when_larger_tiles_requested():
    from raw_studio.frame import FrameRenderer

    source = np.ones((517, 901, 3), dtype=np.float32)
    renderer = FrameRenderer(source, Adjustments(frame={"straighten": 7}).frame)
    np.testing.assert_allclose(collect_frame(renderer, 4096), 1, atol=1e-6)
    for invalid in (0, -1, 1.5, True):
        with pytest.raises(ValueError):
            list(renderer.tiles(invalid))


@pytest.mark.parametrize("angle", [0, -17.1, 45])
@pytest.mark.parametrize(
    "crop",
    [
        {"x": 0.173, "y": 0.241, "width": 0.503, "height": 0.537},
        {"x": 0.998, "y": 0.998, "width": 0.002, "height": 0.002},
    ],
)
def test_reduced_source_samples_full_canonical_pixel_edges(angle, crop):
    import math

    from raw_studio.frame import FrameRenderer

    # Analytic normalized coordinate ramp avoids filtering/JPEG uncertainty.
    full_w, full_h = 6001, 3997
    w, h = 119, 79
    y, x = np.mgrid[:h, :w]
    linear = np.stack([(x + 0.5) / w, (y + 0.5) / h, np.ones_like(x)], axis=-1).astype(np.float32)
    frame = Adjustments(frame={"straighten": angle, "crop": crop}).frame
    renderer = FrameRenderer(linear, frame, full_size=(full_w, full_h))
    actual = collect_frame(renderer)
    assert renderer.width <= w and renderer.height <= h
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    scale = min(full_w / (full_w * c + full_h * abs(s)), full_h / (full_w * abs(s) + full_h * c))
    sw, sh = math.floor(full_w * scale), math.floor(full_h * scale)
    left, top = math.floor(crop["x"] * sw + 1e-9), math.floor(crop["y"] * sh + 1e-9)
    right = math.ceil((crop["x"] + crop["width"]) * sw - 1e-9)
    bottom = math.ceil((crop["y"] + crop["height"]) * sh - 1e-9)
    oy, ox = np.mgrid[: renderer.height, : renderer.width]
    dx = (ox + 0.5) * (right - left) / renderer.width + left - sw / 2
    dy = (oy + 0.5) * (bottom - top) / renderer.height + top - sh / 2
    sx = ((c * dx + s * dy + full_w / 2) / full_w).clip(0.5 / w, 1 - 0.5 / w)
    sy = ((-s * dx + c * dy + full_h / 2) / full_h).clip(0.5 / h, 1 - 0.5 / h)
    np.testing.assert_allclose(actual, np.stack([sx, sy, np.ones_like(sx)], axis=-1), atol=1e-7)


@pytest.mark.parametrize(
    "size",
    [(0, 1), (-1, 1), (1.5, 2), (True, 2), (float("nan"), 2), (float("inf"), 2), (1,), (1, 2, 3)],
)
def test_renderer_rejects_invalid_canonical_dimensions(size):
    from raw_studio.frame import FrameRenderer

    with pytest.raises(ValueError, match="dimensions"):
        FrameRenderer(np.ones((2, 3, 3), dtype=np.float32), Adjustments().frame, full_size=size)


@pytest.mark.parametrize("shape", [(0, 2, 3), (2, 0, 3), (2, 3), (2, 3, 4)])
def test_renderer_rejects_empty_or_non_rgb_source(shape):
    from raw_studio.frame import FrameRenderer

    with pytest.raises(ValueError, match="RGB"):
        FrameRenderer(np.empty(shape, dtype=np.float32), Adjustments().frame)
