"""Quantitative SYNTHETIC brackets; not evidence of real camera bracket quality."""

import importlib.util

import numpy as np
import pytest


def hdr_module():
    assert importlib.util.find_spec("raw_studio.hdr"), "HDR radiance merge is not implemented"
    from raw_studio import hdr

    return hdr


def test_synthetic_recovers_highlights_shadows_and_reference_scale(tmp_path):
    hdr = hdr_module()
    scene = np.broadcast_to(np.geomspace(0.002, 6, 180)[None, :, None], (32, 180, 3)).astype("f4")
    evs = [-3, 0, 3]
    frames = [np.clip(scene * 2.0**ev, 0, 1) for ev in evs]
    result = hdr.merge_radiance(frames, evs, 1, tmp_path / "master.npy")
    np.testing.assert_allclose(result, scene, rtol=1e-5, atol=1e-6)
    assert result.dtype == np.float32
    assert float(result.max()) > 5
    shifted = hdr.merge_radiance(frames, [e + 10 for e in evs], 1, tmp_path / "other.npy")
    np.testing.assert_array_equal(result, shifted)


def test_synthetic_translation_and_common_crop():
    hdr = hdr_module()
    assert hasattr(hdr, "align_frames"), "Translation alignment is missing"
    rng = np.random.default_rng(42)
    import cv2

    scene = cv2.GaussianBlur(rng.uniform(0.03, 0.45, (160, 192, 3)).astype("f4"), (5, 5), 0)
    shifted = np.roll(scene * 2, (-4, 7), axis=(0, 1))
    aligned, shifts, crop = hdr.align_frames([scene, shifted], 0)
    assert shifts == [(0, 0), (-7, 4)]
    assert crop == {"x": 0, "y": 4, "width": 185, "height": 156}
    np.testing.assert_allclose(aligned[0] * 2, aligned[1], atol=1e-6)


@pytest.mark.parametrize("case", ["blank", "unrelated", "too_far"])
def test_synthetic_alignment_rejects_failure_and_inadequate_overlap(case):
    hdr = hdr_module()
    assert hasattr(hdr, "align_frames"), "Translation alignment is missing"
    rng = np.random.default_rng(31)
    frame = rng.uniform(0.1, 0.8, (128, 128, 3)).astype("f4")
    other = {
        "blank": np.ones_like(frame),
        "unrelated": rng.random(frame.shape).astype("f4"),
        "too_far": np.roll(frame, 48, axis=1),
    }[case]
    with pytest.raises(ValueError, match="alignment|overlap"):
        hdr.align_frames([frame, other], 0)


def test_synthetic_reference_deghost_suppresses_moving_patch(tmp_path):
    hdr = hdr_module()
    ref = np.full((32, 64, 3), 0.2, "f4")
    other = ref.copy() / 2
    other[8:20, 10:25] = 0.35
    merged = hdr.merge_radiance([ref, other], [0, -1], 0, tmp_path / "off.npy")
    deghosted = hdr.merge_radiance(
        [ref, other], [0, -1], 0, tmp_path / "on.npy", deghost="reference"
    )
    assert float(merged[12, 15, 0]) > 0.3
    np.testing.assert_allclose(deghosted, ref, atol=1e-6)


def test_extended_reinhard_luminance_before_display_and_exposure():
    from raw_studio.imaging import render
    from raw_studio.models import Adjustments

    assert "tone_mapping" in Adjustments.model_fields, "HDR tone mapping missing"
    linear = np.array([[[0.1, 0.4, 0.8], [1, 1, 1], [4, 4, 4]]], dtype="f4")
    a = Adjustments(tone_mapping="reinhard", hdr_white_point=4, exposure=-1)
    source = linear * 0.5
    lum = source @ np.array([0.2126, 0.7152, 0.0722], "f4")
    mapped = source * ((1 + lum / 16) / (1 + lum))[..., None]
    expected = render(mapped, Adjustments())
    np.testing.assert_array_equal(render(linear, a), expected)
    assert render(linear, a)[0, 1, 0] < render(linear, a)[0, 2, 0] < 255


@pytest.mark.parametrize(
    "params",
    [
        {"hdr_white_point": 0.9},
        {"hdr_white_point": 65},
        {"tone_mapping": "local"},
        {"hdr_white_point": "NaN"},
    ],
)
def test_invalid_hdr_tone_mapping(params):
    from pydantic import ValidationError
    from raw_studio.models import Adjustments

    with pytest.raises(ValidationError):
        Adjustments(**params)


def test_merge_checks_cancellation_between_tiles_and_releases_mapped_pages(tmp_path, monkeypatch):
    hdr = hdr_module()
    assert hasattr(hdr, "release_pages"), "Mapped resident memory needs to be bounded"
    arrays = []
    for i in range(3):
        array = np.lib.format.open_memmap(
            tmp_path / f"{i}.npy", mode="w+", dtype="f4", shape=(512, 160, 3)
        )
        array[:] = 0.1 * 2**i
        array.flush()
        arrays.append(array)
    released, checks = [], []
    real_release = hdr.release_pages

    def release(array):
        released.append(array)
        real_release(array)

    def cancel():
        checks.append(True)
        if len(checks) == 3:
            raise RuntimeError("cancelled between tiles")

    monkeypatch.setattr(hdr, "release_pages", release)
    with pytest.raises(RuntimeError, match="cancelled"):
        hdr.merge_radiance(arrays, [0, 1, 2], 0, tmp_path / "master.npy", cancel)
    assert len(released) >= 6


def test_merge_rejects_nonfinite_decoded_samples(tmp_path):
    hdr = hdr_module()
    frame = np.full((10, 12, 3), 0.2, "f4")
    damaged = frame.copy()
    damaged[0, 0] = np.nan
    with pytest.raises(ValueError, match="non-finite"):
        hdr.merge_radiance([frame, damaged], [0, 1], 0, tmp_path / "bad.npy")
