"""Scene-linear temporal noise reduction with bounded disk-backed output."""

from pathlib import Path

import cv2
import numpy as np

from .hdr import release_pages

ALGORITHM = (
    "Reference-gated temporal mean in linear RGB. Per-pair bounded-sample MAD noise; "
    "5x5 signed mean differences above 4 sigma/5 + 0.002 flag coherent motion, "
    "5x5 mask dilation protects edges; point differences above 5 sigma + 0.01 rejected. "
    "Reference always retained; no spatial blur, EV normalization or tone mapping."
)


class NoiseError(ValueError):
    """User-safe burst compatibility rejection."""


def merge_noise(frames, reference, output, check=lambda: None, *, tile_rows=128):
    if not 2 <= len(frames) <= 12 or not 0 <= reference < len(frames):
        raise NoiseError("Noise requires 2–12 frames and a selected reference")
    shape = frames[reference].shape
    if len(shape) != 3 or shape[2] != 3 or min(shape[:2]) < 1:
        raise NoiseError("Noise requires nonempty RGB frames")
    if any(f.shape != shape for f in frames):
        raise NoiseError("Noise requires matching oriented dimensions")
    if tile_rows < 1:
        raise NoiseError("Noise tile size must be positive")
    # Validate every pixel, including ones not used by the noise estimator.
    for frame in frames:
        for row in range(0, shape[0], tile_rows):
            check()
            tile = frame[row : row + tile_rows]
            if not np.isfinite(tile).all() or np.any(tile < 0) or np.any(tile > 65536):
                raise NoiseError("Noise input has invalid/non-finite decoded samples")
            release_pages(frame)
    return _merge(frames, reference, output, check, tile_rows)


def _merge(frames, reference, output, check, tile_rows):
    shape = frames[reference].shape
    h, w = shape[:2]
    # Sample at most 512x512 pixels: noise scale never needs a full-frame stack.
    step = max(1, int(np.ceil(max(h, w) / 512)))
    ref_small = np.asarray(frames[reference][::step, ::step], dtype="f4")
    sigmas = []
    for frame in frames:
        check()
        sample = np.asarray(frame[::step, ::step], dtype="f4")
        # Conservative global brightness test; never normalize a detected bracket.
        # Dark/clipped or nonuniform changes cannot establish exposure from pixels.
        a = cv2.blur(ref_small.mean(axis=2), (5, 5))
        b = cv2.blur(sample.mean(axis=2), (5, 5))
        valid = (a > 0.01) & (b > 0.01) & (a < 0.95) & (b < 0.95)
        if np.count_nonzero(valid) >= max(64, a.size // 4):
            stops = np.log2(b[valid] / a[valid])
            offset = np.median(stops)
            if abs(offset) > 0.20 and np.median(np.abs(stops - offset)) < 0.15:
                raise NoiseError(
                    "Noise detected incompatible exposure/brightness; use identical captures "
                    "or HDR for exposure brackets"
                )
        difference = sample - ref_small
        center = np.median(difference, axis=(0, 1))
        sigmas.append(np.median(np.abs(difference - center), axis=(0, 1)) / 0.67449)
        release_pages(frame)
    master = np.lib.format.open_memmap(output, mode="w+", dtype="f4", shape=shape)
    try:
        for row in range(0, h, tile_rows):
            check()
            # Two pixels for the mean and two for dilation: finite, tile-invariant halo.
            y0, y1 = max(0, row - 4), min(h, row + tile_rows + 4)
            ref = np.asarray(frames[reference][y0:y1], dtype="f4")
            total = ref.copy()
            weights = np.ones(ref.shape[:2], "f4")
            for index, frame in enumerate(frames):
                if index == reference:
                    continue
                check()
                sample = np.asarray(frame[y0:y1], dtype="f4")
                difference = sample - ref
                coherent = cv2.blur(difference, (5, 5))
                moving = np.any(np.abs(coherent) > (4 * sigmas[index] / 5 + 0.002), axis=2)
                moving = cv2.dilate(moving.astype("u1"), np.ones((5, 5), "u1")) != 0
                outlier = np.any(np.abs(difference) > (5 * sigmas[index] + 0.01), axis=2)
                use = ~(moving | outlier)
                total += sample * use[..., None]
                weights += use
                release_pages(frame)
            end = min(row + tile_rows, h)
            master[row:end] = (total / weights[..., None])[row - y0 : end - y0]
            master.flush()
            release_pages(master)
    except Exception:
        master._mmap.close()
        Path(output).unlink(missing_ok=True)
        raise
    return master
