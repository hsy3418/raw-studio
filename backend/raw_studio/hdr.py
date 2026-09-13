"""Linear-light HDR. Intermediates live on disk; arithmetic is row-tiled."""

import mmap

import cv2
import numpy as np


class HDRError(ValueError):
    """A deliberately user-safe processing rejection, never a native exception."""


def release_pages(array):
    """Drop clean mapped pages after a tile to avoid N full frames resident in RAM.

    Advisory on Unix (including Linux/macOS); non-mapped small test arrays are no-ops.
    Never close a map here: cropped views may still reference it.
    """
    mapping = getattr(array, "_mmap", None)
    if mapping is not None and hasattr(mapping, "madvise"):
        try:
            mapping.madvise(mmap.MADV_DONTNEED)
        except (OSError, ValueError):
            pass  # OS may decline advisory paging; frame/pixel caps still apply.


def alignment_signal(frame):
    """Reduced log-luminance high pass: exposure is an additive DC term."""
    h, w = frame.shape[:2]
    step = max(1, int(np.ceil(max(h, w) / 1280)))
    small = np.asarray(frame[::step, ::step], dtype="f4")
    gray = np.log(np.maximum(small @ np.array([0.2126, 0.7152, 0.0722], "f4"), 1e-4))
    signal = gray - cv2.GaussianBlur(gray, (0, 0), 3)
    release_pages(frame)
    return signal, step


def align_frames(frames, reference, check=lambda: None):
    """Bounded integer translations only; fail closed on texture/overlap failures.

    Estimate at <=1280px with phase correlation; round to full-resolution pixels.
    Limit shift to 10% of each edge and 256 pixels, and retain >=80% area.
    """
    h, w = frames[reference].shape[:2]
    ref, step = alignment_signal(frames[reference])
    shifts = []
    for index, frame in enumerate(frames):
        check()
        if frame.shape != frames[reference].shape:
            raise HDRError("HDR frames must have matching dimensions")
        if index == reference:
            shifts.append((0, 0))
            continue
        signal, _ = alignment_signal(frame)
        if min(float(signal.std()), float(ref.std())) < 1e-5:
            raise HDRError("HDR alignment failed: insufficient texture")
        (x, y), response = cv2.phaseCorrelate(ref, signal)
        if not np.isfinite([x, y, response]).all() or response < 0.12:
            raise HDRError("HDR alignment failed: frames do not match")
        dx, dy = -round(x * step), -round(y * step)
        if abs(dx) > min(w * 0.1, 256) or abs(dy) > min(h * 0.1, 256):
            raise HDRError("HDR alignment exceeds translation/overlap limits")
        # Verify the estimated transform, rejecting spurious phase peaks.
        sx, sy = round(dx / step), round(dy / step)
        sh, sw = ref.shape
        x0, y0, x1, y1 = max(0, sx), max(0, sy), min(sw, sw + sx), min(sh, sh + sy)
        a = ref[y0:y1, x0:x1].ravel()
        b = signal[y0 - sy : y1 - sy, x0 - sx : x1 - sx].ravel()
        if np.corrcoef(a, b)[0, 1] < 0.35:
            raise HDRError("HDR alignment failed: inconsistent image structure")
        shifts.append((dx, dy))
    x0, y0 = max(x for x, _ in shifts), max(y for _, y in shifts)
    x1, y1 = min(w + x for x, _ in shifts), min(h + y for _, y in shifts)
    if (x1 - x0) * (y1 - y0) < 0.8 * w * h:
        raise HDRError("HDR alignment has inadequate common overlap")
    crop = {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}
    return (
        [f[y0 - dy : y1 - dy, x0 - dx : x1 - dx] for f, (dx, dy) in zip(frames, shifts)],
        shifts,
        crop,
    )


def merge_radiance(frames, evs, reference, output, check=lambda: None, deghost="off"):
    """Weight each channel away from black/saturation; preserve reference EV units.

    An entirely unusable channel falls back to the least clipped/least dark
    observation. No output clipping: valid short exposures can recover values >1.
    """
    scales = np.exp2(np.asarray(evs) - evs[reference])
    master = np.lib.format.open_memmap(output, mode="w+", dtype="f4", shape=frames[0].shape)
    for row in range(0, master.shape[0], 128):
        check()
        shape = master[row : row + 128].shape
        total, weights = np.zeros(shape, "f4"), np.zeros(shape, "f4")
        fallback, best = np.zeros(shape, "f4"), np.full(shape, -np.inf, "f4")
        ref = np.asarray(frames[reference][row : row + 128], dtype="f4")
        ref_valid = np.all((ref > 0.01) & (ref < 0.97), axis=2)
        motion = np.zeros(shape[:2], dtype=bool)
        for frame, scale in zip(frames, scales, strict=True):
            sample = np.asarray(frame[row : row + 128], dtype="f4")
            if not np.isfinite(sample).all():
                raise HDRError("HDR input has non-finite decoded samples")
            radiance = sample / scale
            weight = np.maximum(0, np.minimum(sample - 0.005, 0.98 - sample))
            total += radiance * weight
            weights += weight
            if deghost == "reference":
                usable = np.all((sample > 0.005) & (sample < 0.98), axis=2)
                inconsistent = np.any(np.abs(radiance - ref) > 0.015 + 0.25 * ref, axis=2)
                motion |= ref_valid & usable & inconsistent
            score = np.minimum(sample, 1 - sample)
            # If all exposures clip, the shortest yields the strongest lower bound;
            # if all are black, prefer the longest (lower read-noise amplification).
            score = score - np.where(sample >= 0.98, scale * 1e-7, -scale * 1e-7)
            select = score > best
            fallback[select], best[select] = radiance[select], score[select]
            release_pages(frame)
        tile = np.divide(total, weights, out=fallback, where=weights > 0)
        tile[motion] = ref[motion]
        master[row : row + 128] = tile
        master.flush()
        release_pages(master)
    master.flush()
    return master
