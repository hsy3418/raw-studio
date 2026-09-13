"""Numerical acceptance using synthetic independent-noise bursts, not camera fixtures."""

import numpy as np


def burst(count=8):
    y, x = np.indices((192, 224))
    truth = np.repeat((0.35 + 0.15 * ((x // 3 + y // 5) % 2))[..., None], 3, axis=2).astype("f4")
    rng = np.random.default_rng(775)
    frames = [truth + rng.normal(0, 0.025, truth.shape).astype("f4") for _ in range(count)]
    return truth, frames


def test_independent_noise_reduced_against_clean_truth_without_blurring_detail(tmp_path):
    from raw_studio import noise

    truth, frames = burst()
    result = noise.merge_noise(frames, 0, tmp_path / "master.npy")
    mse = np.mean((result - truth) ** 2)
    baseline = np.mean((frames[0] - truth) ** 2)
    assert mse < baseline * 0.20
    # A spatial smoother loses these narrow high-contrast details.
    contrast = result[truth[..., 0] > 0.4].mean() - result[truth[..., 0] < 0.4].mean()
    assert abs(contrast - 0.15) < 0.002
    assert isinstance(result, np.memmap) and result.dtype == np.float32


def test_reference_only_and_nonreference_objects_are_not_ghosted(tmp_path):
    from raw_studio.noise import merge_noise

    truth, frames = burst()
    frames[0][40:72, 40:76] = [0.9, 0.2, 0.1]  # absent in seven other frames
    frames[3][105:145, 110:156] = [0.1, 0.8, 0.2]
    result = merge_noise(frames, 0, tmp_path / "motion.npy", tile_rows=23)
    np.testing.assert_allclose(result[40:72, 40:76], frames[0][40:72, 40:76], atol=1e-7)
    assert np.mean((result[108:142, 113:153] - truth[108:142, 113:153]) ** 2) < 0.0002
    static = np.s_[5:30, 5:200, :]
    assert np.mean((result[static] - truth[static]) ** 2) < 0.00015


import pytest


@pytest.mark.parametrize(
    "case",
    ["one", "thirteen", "reference", "shape", "empty", "rgb", "tile", "nan", "negative", "huge"],
)
def test_invalid_inputs_are_rejected_without_partial_master(tmp_path, case):
    from raw_studio import noise

    _, frames = burst(2)
    reference, tile_rows = 0, 32
    if case == "one":
        frames = frames[:1]
    elif case == "thirteen":
        frames = frames * 7
    elif case == "reference":
        reference = -1
    elif case == "shape":
        frames[1] = frames[1][:-1]
    elif case == "empty":
        frames = [f[:0] for f in frames]
    elif case == "rgb":
        frames = [f[..., 0] for f in frames]
    elif case == "tile":
        tile_rows = 0
    else:
        frames[1][-1, -1, 0] = {"nan": np.nan, "negative": -1, "huge": 70000}[case]
    path = tmp_path / "invalid.npy"
    with pytest.raises(ValueError, match="Noise"):
        noise.merge_noise(frames, reference, path, tile_rows=tile_rows)
    assert not path.exists()


def test_cancel_removes_partial_map_and_preserves_sources(tmp_path):
    from raw_studio.noise import merge_noise

    _, frames = burst(2)
    copies = [f.copy() for f in frames]
    calls = 0

    def check():
        nonlocal calls
        calls += int(path.exists())
        if calls == 7:
            raise InterruptedError("cancelled")

    path = tmp_path / "cancel.npy"
    with pytest.raises(InterruptedError):
        merge_noise(frames, 0, path, check, tile_rows=17)
    assert not path.exists()
    for original, current in zip(copies, frames):
        np.testing.assert_array_equal(original, current)


@pytest.mark.parametrize("ratio", [0.5, 2])
def test_detectable_unlabelled_exposure_bracket_rejected(tmp_path, ratio):
    from raw_studio.noise import merge_noise

    _, frames = burst(2)
    frames[1] *= ratio
    with pytest.raises(ValueError, match="exposure"):
        merge_noise(frames, 0, tmp_path / "bracket.npy")
    assert not (tmp_path / "bracket.npy").exists()


@pytest.mark.parametrize("color", [[0, 0, 0], [1, 1, 1], [0.1, 0.5, 0.9], [2, 3, 4]])
def test_identical_flat_colors_remain_exact(tmp_path, color):
    from raw_studio.noise import merge_noise

    frame = np.empty((29, 41, 3), "f4")
    frame[:] = color
    output = merge_noise([frame] * 12, 5, tmp_path / "flat.npy", tile_rows=1)
    np.testing.assert_allclose(output, frame, atol=5e-7)


def test_tile_seams_permutation_and_reference_selection(tmp_path):
    from raw_studio.noise import merge_noise

    truth, frames = burst(5)
    frames[2][28:60, 30:80] = [0.8, 0.2, 0.7]
    baseline = merge_noise(frames, 2, tmp_path / "base.npy", tile_rows=192)
    tiled = merge_noise(frames, 2, tmp_path / "tiled.npy", tile_rows=11)
    np.testing.assert_array_equal(tiled, baseline)
    order = [4, 2, 0, 3, 1]
    permuted = merge_noise([frames[i] for i in order], 1, tmp_path / "permuted.npy", tile_rows=31)
    np.testing.assert_allclose(permuted, baseline, atol=1e-7)
    np.testing.assert_array_equal(baseline[28:60, 30:80], frames[2][28:60, 30:80])
    different = merge_noise(frames, 0, tmp_path / "different.npy")
    assert np.mean((different[30:58, 32:78] - truth[30:58, 32:78]) ** 2) < 0.0003


def test_disk_backed_frames_are_only_read_as_bounded_tiles_or_samples(tmp_path):
    from raw_studio.noise import merge_noise

    class GuardedFrame:
        def __init__(self, path):
            self.data = np.lib.format.open_memmap(path, mode="w+", dtype="f4", shape=(800, 960, 3))
            self.data[:] = 0.4
            self.shape = self.data.shape
            self._mmap = self.data._mmap
            self.reads = []

        def __array__(self, *args, **kwargs):
            raise AssertionError("Full-frame materialization is forbidden")

        def __getitem__(self, key):
            tile = self.data[key]
            # Fixed sampled estimator or row tile with the finite 4-pixel halo.
            assert tile.shape[0] <= 39 or max(tile.shape[:2]) <= 512
            self.reads.append(tile.shape)
            return tile

    frames = [GuardedFrame(tmp_path / f"input-{i}.npy") for i in range(3)]
    result = merge_noise(frames, 1, tmp_path / "bounded.npy", tile_rows=31)
    assert isinstance(result, np.memmap)
    assert all(frame.reads for frame in frames)
    np.testing.assert_allclose(result, 0.4, atol=1e-7)
