"""Radial exposure: ellipse bounds share the corrected-source coordinate frame."""
import numpy as np
import pytest
from pydantic import ValidationError
from raw_studio.imaging import correction_renderer, render, render_region
from raw_studio.local_masks import exposure_multiplier
from raw_studio.models import Adjustments
from test_local_masks import mask, settings


def radial(**changes):
    return mask(**{"kind": "radial", "start": {"x": .1, "y": .1}, "end": {"x": .9, "y": .9}, "feather": .5, **changes})


def test_radial_feather_center_boundary_outside_and_invert():
    source = np.full((5, 9, 3), .1, np.float32)
    item = radial()
    edits = settings(item)
    assert edits.model_dump()["local_masks"]["items"] == [item]
    framed = correction_renderer(source, edits)
    y, x = np.mgrid[:5, :9]
    distance = np.hypot(((x + .5) / 9 - .5) / .4, ((y + .5) / 5 - .5) / .4)
    weight = np.clip((1 - distance) / .5, 0, 1)
    actual = exposure_multiplier(framed, edits.local_masks, slice(0, 5), slice(0, 9))
    np.testing.assert_allclose(actual, 2**weight, rtol=1e-14)
    np.testing.assert_array_equal(render(source, edits), render(source * actual[..., None], Adjustments()))
    inverted = settings({**item, "inverted": True})
    np.testing.assert_allclose(exposure_multiplier(framed, inverted.local_masks, slice(0, 5), slice(0, 9)), 2**(1-weight), rtol=1e-14)


@pytest.mark.parametrize("change", [
    {"feather": -0.01}, {"feather": 1.01}, {"feather": True}, {"feather": "0.5"},
    {"feather": float("nan")}, {"feather": float("inf")}, {"feather": None},
    {"end": {"x": .1, "y": .9}}, {"end": {"x": .9, "y": .100999}},
    {"start": {"x": .95, "y": .1}}, {"start": {"x": True, "y": .1}},
])
def test_radial_rejects_invalid_bounds_and_feather(change):
    with pytest.raises(ValidationError):
        settings(radial(**change))


def test_radial_requires_feather_but_linear_rejects_it():
    item = radial()
    del item["feather"]
    with pytest.raises(ValidationError):
        settings(item)
    with pytest.raises(ValidationError):
        settings(mask(feather=.5))


@pytest.mark.parametrize("feather", [0, .01, .5, 1])
def test_exact_ellipse_boundary_center_and_feather(feather):
    source = np.zeros((1, 5, 3), np.float32)
    edits = settings(radial(start={"x": .1, "y": 0.}, end={"x": .9, "y": 1.}, feather=feather))
    framed = correction_renderer(source, edits)
    gain = exposure_multiplier(framed, edits.local_masks, slice(0,1), slice(0,5))
    expected_weight = [0, 1 if feather == 0 else min(1, .5 / feather), 1, 1 if feather == 0 else min(1, .5 / feather), 0]
    np.testing.assert_allclose(gain, [2**np.asarray(expected_weight)], atol=1e-14)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("feather", [0, .7, 1])
def test_radial_inverse_frame_centers_and_adjacent_tiles(rotation, feather):
    source = np.full((95,157,3),.1,np.float32)
    edits = settings(radial(feather=feather), frame={"rotation": rotation, "flip_horizontal": True, "flip_vertical": True, "straighten": 13, "crop": {"x": .11,"y": .07,"width": .63,"height": .81}})
    framed = correction_renderer(source, edits, full_size=(1571,953))
    expected = render(source, edits, full_size=(1571,953))
    assembled = np.empty_like(expected)
    for rr,cc,_ in framed.tiles(17):
        gain = exposure_multiplier(framed,edits.local_masks,rr,cc)
        for i,j in [(rr.start,cc.start),(rr.stop-1,cc.stop-1)]:
            sx,sy=framed.output_to_source((j+.5)*framed.output_width/framed.width,(i+.5)*framed.output_height/framed.height)
            radius=np.hypot((sx/1571-.5)/.4,(sy/953-.5)/.4)
            weight=float(radius<1) if feather==0 else np.clip((1-radius)/feather,0,1)
            assert gain[i-rr.start,j-cc.start] == pytest.approx(2**weight,rel=1e-13)
        assembled[rr,cc]=render_region(framed,edits,cc.start,rr.start,cc.stop-cc.start,rr.stop-rr.start)
    np.testing.assert_array_equal(assembled,expected)


@pytest.mark.parametrize("enabled,exposure", [(False,1),(True,0)])
def test_neutral_radial_remains_on_exact_legacy_path(enabled, exposure, monkeypatch):
    from raw_studio.frame import FrameRenderer
    source = np.random.default_rng(54).random((31,53,3), dtype=np.float32)
    expected = render(source, Adjustments())
    def forbidden(*args):
        raise AssertionError("Neutral masks must not allocate coordinates")
    monkeypatch.setattr(FrameRenderer, "output_to_source", forbidden)
    np.testing.assert_array_equal(render(source,settings(radial(enabled=enabled,exposure=exposure))),expected)


def test_mixed_masks_share_count_limit_order_independence_and_ev_clamp():
    source=np.zeros((11,17,3),np.float32)
    items=[radial(exposure=4) for _ in range(7)]+[mask(exposure=4)]
    edits=settings(*items)
    framed=correction_renderer(source,edits)
    gain=exposure_multiplier(framed,edits.local_masks,slice(0,11),slice(0,17))
    assert gain[5,8] == 256
    np.testing.assert_array_equal(gain,exposure_multiplier(framed,settings(*reversed(items)).local_masks,slice(0,11),slice(0,17)))
    with pytest.raises(ValidationError):
        settings(*items,radial())
