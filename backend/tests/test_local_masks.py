"""Frozen v1 linear local exposure contract: wire, geometry and numerics."""

from uuid import uuid4

import numpy as np
import pytest
from pydantic import ValidationError
from raw_studio.models import Adjustments


def mask(**changes):
    return {"id": str(uuid4()), "name": "Gradient 1", "kind": "linear",
            "enabled": True, "inverted": False, "start": {"x": 0., "y": 0.5},
            "end": {"x": 1., "y": 0.5}, "exposure": 1., **changes}


def settings(*items, **changes):
    return Adjustments(local_masks={"version": 1, "items": list(items)}, **changes)


def test_independent_legacy_defaults_and_wire_round_trip():
    first, second = Adjustments(), Adjustments()
    assert first.model_dump().get("local_masks") == {"version": 1, "items": []}
    assert first.local_masks is not second.local_masks
    item = mask()
    edited = settings(item)
    assert edited.model_dump()["local_masks"] == {"version": 1, "items": [item]}
    assert Adjustments.model_validate_json(edited.model_dump_json()) == edited


@pytest.mark.parametrize("change", [
    {"enabled": 1}, {"enabled": "true"}, {"inverted": 0},
    {"exposure": True}, {"exposure": "1"}, {"exposure": -4.01}, {"exposure": 4.01},
    {"exposure": float("nan")}, {"exposure": float("inf")},
    {"start": {"x": True, "y": 0}}, {"start": {"x": "0", "y": 0}},
    {"start": {"x": -0.01, "y": 0}}, {"end": {"x": 1.01, "y": 0}},
    {"start": {"x": 0, "y": float("inf")}}, {"start": {"x": 0, "y": 0, "z": 0}},
    {"name": " "}, {"name": "a" * 81}, {"name": "a\nb"}, {"name": "\ta"},
    {"name": "a\x7fb"}, {"name": "a\x85b"}, {"name": "a\ud800b"}, {"name": 7},
    {"id": "../../photo"}, {"id": "123"}, {"id": 1},
    {"kind": "radial"}, {"brush": []},
    {"end": {"x": 0, "y": 0.5}}, {"end": {"x": 0.000999999999, "y": 0.5}},
])
def test_rejects_invalid_mask(change):
    with pytest.raises(ValidationError):
        settings(mask(**change))


@pytest.mark.parametrize("group", [
    {"version": True, "items": []}, {"version": 1.0, "items": []},
    {"version": "1", "items": []}, {"version": 2, "items": []},
    {}, {"version": 1}, {"items": []},
    {"version": 1, "items": [], "other": 1},
    {"version": 1, "items": [mask() for _ in range(9)]},
])
def test_rejects_invalid_group(group):
    with pytest.raises(ValidationError):
        Adjustments(local_masks=group)


def test_unique_uuid_identity_and_name_codepoints_and_exact_separation():
    item = mask(name="  🌅" + "x" * 79 + "  ", end={"x": 0.001, "y": 0.5})
    assert settings(item).local_masks.items[0].name == "🌅" + "x" * 79
    assert len(settings(*(mask() for _ in range(8))).local_masks.items) == 8
    with pytest.raises(ValidationError):
        settings(item, {**item, "id": item["id"].upper()})


def test_frame_output_to_source_matches_frontend_detail_geometry_fixtures():
    from raw_studio.frame import FrameRenderer
    from raw_studio.models import Frame

    source = np.zeros((480, 720, 3), np.float32)
    identity = FrameRenderer(source, Frame())
    assert callable(getattr(identity, "output_to_source", None))
    assert identity.output_to_source(30, 20) == (30, 20)
    turned = FrameRenderer(source, Frame(rotation=90))
    assert turned.output_to_source(30, 20) == (20, 450)
    # Same fixture/forward equations as frontend/detail-geometry.test.ts.
    frame = Frame(rotation=270, flip_vertical=True, straighten=12,
                  crop={"x": .2, "y": .1, "width": .5, "height": .6})
    renderer = FrameRenderer(source, frame)
    angle = np.deg2rad(frame.straighten)
    c, s = np.cos(angle), np.sin(angle)
    for px, py in [(0, 0), (137, 249), (300.5, 12.25)]:
        sx, sy = renderer.output_to_source(px, py)
        x, y = sy, sx  # 270 turn followed by vertical flip
        dx, dy = x - 480 / 2, y - 720 / 2
        back = (c * dx - s * dy + renderer.safe_width / 2 - renderer.left,
                s * dx + c * dy + renderer.safe_height / 2 - renderer.top)
        np.testing.assert_allclose(back, (px, py), atol=1e-12)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("horizontal,vertical", [(False, False), (True, False), (False, True), (True, True)])
@pytest.mark.parametrize("angle", [0, -17.5, 12])
def test_canonical_mapping_agrees_with_sampled_source_ramp(rotation, horizontal, vertical, angle):
    from raw_studio.frame import FrameRenderer
    from raw_studio.models import Frame

    # Linear source-coordinate planes independently reveal the sampling location.
    y, x = np.mgrid[:71, :109]
    source = np.stack((x + .5, y + .5, x * 0), axis=-1).astype(np.float32)
    frame = Frame(rotation=rotation, flip_horizontal=horizontal, flip_vertical=vertical,
                  straighten=angle, crop={"x": .1, "y": .13, "width": .71, "height": .69})
    renderer = FrameRenderer(source, frame, full_size=(1090, 710))
    assert callable(getattr(renderer, "output_to_source", None))
    for rr, cc, tile in renderer.tiles(17):
        ox = (np.arange(cc.start, cc.stop) + .5)[None, :] * renderer.output_width / renderer.width
        oy = (np.arange(rr.start, rr.stop) + .5)[:, None] * renderer.output_height / renderer.height
        sx, sy = renderer.output_to_source(ox, oy)
        np.testing.assert_allclose(tile[..., 0], np.broadcast_to(sx / 10, tile.shape[:2]), atol=1e-5)
        np.testing.assert_allclose(tile[..., 1], np.broadcast_to(sy / 10, tile.shape[:2]), atol=1e-5)


def test_linear_ramp_start_midpoint_end_full_and_region_are_linear_light():
    from raw_studio.imaging import correction_renderer, render, render_region

    linear = np.full((3, 5, 3), .1, np.float32)
    original = linear.copy()
    item = mask(start={"x": .1, "y": .5}, end={"x": .9, "y": .5})
    edits = settings(item)
    expected = render(linear * np.exp2(np.linspace(0, 1, 5))[None, :, None], Adjustments())
    actual = render(linear, edits)
    np.testing.assert_array_equal(actual, expected)
    framed = correction_renderer(linear, edits)
    np.testing.assert_array_equal(render_region(framed, edits, 1, 1, 3, 2), expected[1:3, 1:4])
    np.testing.assert_array_equal(linear, original)
    assert edits.local_masks.model_dump() == {"version": 1, "items": [item]}


@pytest.mark.parametrize("ev", [-4, 4])
def test_inverted_overlapping_masks_clip_combined_ev_before_global_exposure(ev):
    from raw_studio.imaging import correction_renderer, render
    from raw_studio.local_masks import exposure_multiplier

    source = np.full((7, 11, 3), .0001, np.float32)
    edits = settings(*(mask(exposure=ev, inverted=True) for _ in range(8)), exposure=2)
    framed = correction_renderer(source, edits)
    gain = exposure_multiplier(framed, edits.local_masks, slice(0, 7), slice(0, 11))
    weights = 1 - (np.arange(11) + .5) / 11
    expected_gain = np.broadcast_to(np.exp2(np.clip(8 * ev * weights, -8, 8)), (7, 11))
    np.testing.assert_allclose(gain, expected_gain, rtol=1e-14)
    expected = render(source * expected_gain[..., None], Adjustments(exposure=2))
    np.testing.assert_array_equal(render(source, edits), expected)


def test_nonsquare_diagonal_uses_isotropic_metric_not_normalized_square():
    from raw_studio.imaging import correction_renderer
    from raw_studio.local_masks import exposure_multiplier

    source = np.zeros((3, 9, 3), np.float32)
    edits = settings(mask(start={"x": 0, "y": 0}, end={"x": 1, "y": 1}))
    framed = correction_renderer(source, edits)
    gain = exposure_multiplier(framed, edits.local_masks, slice(0, 3), slice(0, 9))
    y, x = np.mgrid[:3, :9]
    expected = np.exp2(((x + .5) * 9 + (y + .5) * 3) / (9**2 + 3**2))
    np.testing.assert_allclose(gain, expected, rtol=1e-14)


def test_mask_sum_is_order_independent_without_reordering_saved_items():
    from raw_studio.imaging import correction_renderer
    from raw_studio.local_masks import exposure_multiplier

    rng = np.random.default_rng(123)
    source = np.zeros((47, 83, 3), np.float32)
    items = [mask(exposure=float(rng.uniform(-4, 4)),
                  start={"x": float(rng.random()), "y": float(rng.random())},
                  end={"x": float(rng.random()), "y": float(rng.random())}) for _ in range(8)]
    first, second = settings(*items), settings(*reversed(items))
    framed = correction_renderer(source, first)
    a = exposure_multiplier(framed, first.local_masks, slice(0, 47), slice(0, 83))
    b = exposure_multiplier(framed, second.local_masks, slice(0, 47), slice(0, 83))
    np.testing.assert_array_equal(a, b)
    assert [m.id for m in first.local_masks.items] == [m["id"] for m in items]
    assert [m.id for m in second.local_masks.items] == [m["id"] for m in reversed(items)]


@pytest.mark.parametrize("rr,cc", [
    (slice(0, 257), slice(0, 256)), (slice(0, 256), slice(0, 257)),
    (slice(-1, 1), slice(0, 2)), (slice(0, 0), slice(0, 2)),
    (slice(0, 2, 2), slice(0, 2)), (slice(999, 1001), slice(0, 2)),
])
def test_mask_coordinates_reject_unbounded_or_invalid_tiles_before_allocation(rr, cc, monkeypatch):
    import raw_studio.local_masks as module
    from raw_studio.imaging import correction_renderer

    edits = settings(mask())
    framed = correction_renderer(np.zeros((1000, 1000, 3), np.float32), edits)
    def forbidden(*args, **kwargs):
        raise AssertionError("Invalid tile must be rejected before coordinate allocation")
    monkeypatch.setattr(module.np, "arange", forbidden)
    with pytest.raises(ValueError):
        module.exposure_multiplier(framed, edits.local_masks, rr, cc)


@pytest.mark.parametrize("items", [[], [mask(enabled=False)], [mask(exposure=0)],
                                  [mask(enabled=False), mask(exposure=0)]])
def test_empty_disabled_zero_masks_exact_legacy_pixels_without_coordinate_allocation(items, monkeypatch):
    from raw_studio.frame import FrameRenderer
    from raw_studio.imaging import _render_tile, correction_renderer, render
    from raw_studio.single_frame import filtered_tiles

    source = np.random.default_rng(10).uniform(-.2, 2, (89, 137, 3)).astype(np.float32)
    source.setflags(write=False)
    edits = settings(*items, frame={"rotation": 270, "straighten": 11},
                     detail={"luminance": 43, "color": 68, "sharpening": 57},
                     exposure=.7, white_balance_red=1.3, tone_mapping="reinhard")
    framed = correction_renderer(source, edits)
    expected = np.empty((framed.height, framed.width, 3), np.uint8)
    for rr, cc, tile in filtered_tiles(framed, edits.detail):
        expected[rr, cc] = _render_tile(tile, edits)
    def forbidden(*args, **kwargs):
        raise AssertionError("Neutral masks must not allocate mapping coordinates")
    monkeypatch.setattr(FrameRenderer, "output_to_source", forbidden)
    np.testing.assert_array_equal(render(source, edits), expected)


def test_exposure_is_after_spatial_detail_and_wb_global_ev_but_before_hdr():
    from raw_studio.imaging import _render_tile, correction_renderer, render
    from raw_studio.local_masks import exposure_multiplier
    from raw_studio.single_frame import apply_detail

    source = np.random.default_rng(91).uniform(-.2, 3, (47, 83, 3)).astype(np.float32)
    edits = settings(mask(exposure=-3), detail={"luminance": 80, "color": 60, "sharpening": 90},
                     white_balance_red=1.7, white_balance_blue=.6, exposure=.7,
                     tone_mapping="reinhard", hdr_white_point=3)
    gain = exposure_multiplier(correction_renderer(source, edits), edits.local_masks, slice(0, 47), slice(0, 83))
    filtered = apply_detail(source, edits.detail)
    expected_linear = np.maximum(filtered, 0)
    expected_linear *= np.array([edits.white_balance_red, 1, edits.white_balance_blue], np.float32)
    expected_linear *= 2**edits.exposure
    expected_linear *= gain[..., None]
    tone = edits.model_copy(update={"white_balance_red": 1, "white_balance_blue": 1, "exposure": 0})
    np.testing.assert_array_equal(render(source, edits), _render_tile(expected_linear, tone))
    # Spatial filtering an already-exposed source is explicitly a different pipeline.
    early = render(source * gain[..., None], edits.model_copy(update={"local_masks": Adjustments().local_masks}))
    assert np.any(early != render(source, edits))


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_mask_tile_partition_and_reduced_coordinates_are_canonical(rotation):
    from raw_studio.imaging import correction_renderer, render, render_region
    from raw_studio.local_masks import exposure_multiplier

    source = np.full((95, 157, 3), .2, np.float32)
    edits = settings(mask(exposure=-2.3, start={"x": .1, "y": .7}, end={"x": .8, "y": .2}),
                     frame={"rotation": rotation, "flip_horizontal": True, "straighten": 13,
                            "crop": {"x": .11, "y": .07, "width": .63, "height": .81}})
    framed = correction_renderer(source, edits, full_size=(1571, 953))
    full = render(source, edits, full_size=(1571, 953))
    for size in (7, 31, 256, 999):
        assembled = np.empty_like(full)
        for rr, cc, _ in framed.tiles(size):
            assert max(rr.stop - rr.start, cc.stop - cc.start) <= 256
            assembled[rr, cc] = render_region(framed, edits, cc.start, rr.start,
                                             cc.stop - cc.start, rr.stop - rr.start)
            gain = exposure_multiplier(framed, edits.local_masks, rr, cc)
            # Independent absolute-position scalar projection, including offsets.
            for i, j in [(rr.start, cc.start), (rr.stop - 1, cc.stop - 1)]:
                sx, sy = framed.output_to_source((j + .5) * framed.output_width / framed.width,
                                                (i + .5) * framed.output_height / framed.height)
                item = edits.local_masks.items[0]
                a = np.array([item.start.x * 1571, item.start.y * 953])
                b = np.array([item.end.x * 1571, item.end.y * 953])
                t = np.clip(np.dot(np.array([sx, sy]) - a, b - a) / np.dot(b - a, b - a), 0, 1)
                assert gain[i - rr.start, j - cc.start] == pytest.approx(2**(t * item.exposure), rel=1e-13)
        np.testing.assert_array_equal(assembled, full)
