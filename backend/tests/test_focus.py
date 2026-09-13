"""Quantitative SYNTHETIC focus fixtures, not real-camera quality validation."""

import cv2
import numpy as np
import pytest


def focus_scene():
    rng = np.random.default_rng(725)
    sharp = cv2.GaussianBlur(rng.uniform(0.08, 0.85, (280, 320, 3)).astype("f4"), (3, 3), 0.5)
    blurred = cv2.GaussianBlur(sharp, (0, 0), 3)
    a, b = blurred.copy(), blurred.copy()
    a[:, :160] = sharp[:, :160]
    b[:, 160:] = sharp[:, 160:]
    return sharp, [a, b]


def test_focus_recovers_local_detail_instead_of_averaging(tmp_path):
    from raw_studio import focus

    sharp, frames = focus_scene()
    master = focus.merge_focus(frames, 0, tmp_path / "master.npy")
    regions = [np.s_[24:256, 24:130], np.s_[24:256, 190:296]]
    error = lambda image: sum(float(np.mean((image[r] - sharp[r]) ** 2)) for r in regions)
    assert error(master) < error(np.mean(frames, axis=0)) * 0.05
    for frame in frames:
        assert error(master) < error(frame) * 0.05
    for i, region in enumerate(regions):
        np.testing.assert_allclose(master[region], frames[i][region], atol=1e-6)
    assert master.dtype == np.float32 and np.isfinite(master).all()


def test_flat_colors_reference_fallback_and_tiled_boundaries(tmp_path):
    from raw_studio.focus import merge_focus

    sharp, frames = focus_scene()
    small = merge_focus(frames, 1, tmp_path / "small.npy", tile_rows=31)
    whole = merge_focus(frames, 1, tmp_path / "whole.npy", tile_rows=400)
    np.testing.assert_allclose(small, whole, atol=2e-7)
    # Transition/occlusion is not ground-truth recovery: constrain finite convex
    # blending, do not falsely claim halos are solved.
    assert np.all(small >= np.minimum(*frames) - 1e-7)
    assert np.all(small <= np.maximum(*frames) + 1e-7)
    flat = np.full_like(sharp, [0.15, 0.4, 0.7])
    result = merge_focus([flat * 0.9, flat], 1, tmp_path / "flat.npy")
    np.testing.assert_allclose(result, flat, atol=1e-7)


@pytest.mark.parametrize("bad", ["nan", "inf", "negative", "shape", "count", "reference"])
def test_rejects_invalid_focus_samples(tmp_path, bad):
    from raw_studio.focus import FocusError, merge_focus

    frames = [np.full((32, 48, 3), 0.2, "f4") for _ in range(2)]
    reference = 0
    if bad in {"nan", "inf", "negative"}:
        frames[1][3, 4, 0] = {"nan": np.nan, "inf": np.inf, "negative": -0.1}[bad]
    elif bad == "shape":
        frames[1] = frames[1][:-1]
    elif bad == "count":
        frames.pop()
    else:
        reference = 2
    with pytest.raises(FocusError):
        merge_focus(frames, reference, tmp_path / "invalid.npy")


@pytest.mark.parametrize("scale,dx,dy", [(1, 5, -3), (1.025, 4, -2), (0.975, -3, 4)])
def test_breathing_alignment_recovers_translation_scale_and_valid_crop(tmp_path, scale, dx, dy):
    from raw_studio.focus import align_focus

    rng = np.random.default_rng(45)
    gray = cv2.GaussianBlur(rng.uniform(0.1, 0.9, (384, 480)).astype("f4"), (3, 3), 0.7)
    scene = np.repeat(gray[..., None], 3, axis=2)
    h, w = scene.shape[:2]
    matrix = np.array(
        [[scale, 0, (1 - scale) * w / 2 + dx], [0, scale, (1 - scale) * h / 2 + dy]], "f4"
    )
    moved = cv2.warpAffine(scene, matrix, (w, h))
    aligned, transforms, crop = align_focus([scene, moved], 0, tmp_path)
    transform = transforms[1]
    assert transform["scale"] == pytest.approx(1 / scale, abs=0.001)
    assert transform["tx"] == pytest.approx(-matrix[0, 2] / scale, abs=0.3)
    assert transform["ty"] == pytest.approx(-matrix[1, 2] / scale, abs=0.3)
    assert crop["width"] * crop["height"] >= 0.8 * w * h
    assert np.mean((aligned[0] - aligned[1]) ** 2) < 0.003
    assert aligned[1].min() > 0.07  # no black/padded border


@pytest.mark.parametrize("case", ["unrelated", "flat", "large_scale", "large_shift", "rotation"])
def test_alignment_fails_closed_on_unmatched_or_out_of_bounds(tmp_path, case):
    from raw_studio.focus import FocusError, align_focus

    rng = np.random.default_rng(46)
    scene = cv2.GaussianBlur(rng.uniform(0.1, 0.9, (384, 480, 3)).astype("f4"), (3, 3), 0.7)
    moved = scene.copy()
    if case == "flat":
        moved[:] = 0.5
    elif case == "unrelated":
        moved = rng.uniform(0.1, 0.9, scene.shape).astype("f4")
    else:
        matrix = cv2.getRotationMatrix2D(
            (240, 192), 3 if case == "rotation" else 0, 1.12 if case == "large_scale" else 1
        )
        if case == "large_shift":
            matrix[0, 2] += 55
        moved = cv2.warpAffine(scene, matrix, (480, 384))
    with pytest.raises(FocusError, match="alignment") as error:
        align_focus([scene, moved], 0, tmp_path)
    assert "already registered" in str(error.value)


def test_alignment_with_complementary_focus_regions(tmp_path):
    from raw_studio.focus import align_focus

    # Coarse scene structure stays recognizable when fine detail is defocused.
    rng = np.random.default_rng(934)
    gray = rng.uniform(0.1, 0.9, (384, 480)).astype("f4")
    coarse = cv2.resize(rng.uniform(0.1, 0.9, (32, 40)).astype("f4"), (480, 384))
    sharp = np.repeat((0.4 * gray + 0.6 * coarse)[..., None], 3, axis=2)
    blur = cv2.GaussianBlur(sharp, (0, 0), 2)
    a, b = blur.copy(), blur.copy()
    a[:, :240] = sharp[:, :240]
    b[:, 240:] = sharp[:, 240:]
    matrix = np.array([[1.02, 0, -2], [0, 1.02, -4]], "f4")
    moved = cv2.warpAffine(b, matrix, (480, 384))
    aligned, transforms, crop = align_focus([a, moved], 0, tmp_path)
    assert transforms[1]["scale"] == pytest.approx(1 / 1.02, abs=0.002)
    assert aligned[0].shape == aligned[1].shape
    assert crop["width"] > 450
