"""Scene-linear sharp-region fusion; disk-backed output and bounded row tiles."""

import cv2
import numpy as np

from .hdr import release_pages


class FocusError(ValueError):
    """User-safe focus compatibility/quality rejection."""


ALGORITHM = (
    "Multiscale luminance Laplacian energy (sigma 0.7/1.4), local 9x9 energy smoothing; "
    "winner selection and 9x9 Gaussian-smoothed masks; reference wins flat/tied regions. "
    "Linear RGB blending, no exposure normalization or HDR tone mapping."
)


def merge_focus(frames, reference, output, check=lambda: None, *, tile_rows=128):
    """Select local detail, then soften selection borders without averaging detail.

    Fixed finite kernels and a 20-row halo make results independent of tile size.
    Only one frame tile and scalar winner/score maps are held at a time. Noise can
    look like detail; occlusion/subject movement may create halos, not a depth map.
    """
    if not 2 <= len(frames) <= 12 or not 0 <= reference < len(frames):
        raise FocusError("Focus requires 2–12 frames and a selected reference")
    shape = frames[reference].shape
    if len(shape) != 3 or shape[2] != 3 or min(shape[:2]) < 1:
        raise FocusError("Focus requires nonempty RGB frames")
    if any(f.shape != shape for f in frames):
        raise FocusError("Focus requires matching oriented dimensions")
    if tile_rows < 1:
        raise FocusError("Focus tile size must be positive")
    h, w = shape[:2]
    master = np.lib.format.open_memmap(output, mode="w+", dtype="f4", shape=(h, w, 3))
    order = [reference, *(i for i in range(len(frames)) if i != reference)]
    for row in range(0, h, tile_rows):
        check()
        y0, y1 = max(0, row - 20), min(h, row + tile_rows + 20)
        best = np.full((y1 - y0, w), 1e-10, "f4")
        winner = np.full(best.shape, reference, "u1")
        for index in order:
            sample = np.asarray(frames[index][y0:y1], dtype="f4")
            if not np.isfinite(sample).all() or np.any(sample < 0) or np.any(sample > 65536):
                raise FocusError("Focus input has invalid/non-finite decoded samples")
            gray = sample @ np.array([0.2126, 0.7152, 0.0722], "f4")
            score = np.zeros_like(gray)
            for size, sigma in [(5, 0.7), (9, 1.4)]:
                smooth = cv2.GaussianBlur(gray, (size, size), sigma)
                lap = cv2.Laplacian(smooth, cv2.CV_32F, ksize=3)
                score += cv2.GaussianBlur(lap * lap, (9, 9), 2)
            select = score > best
            best[select], winner[select] = score[select], index
            release_pages(frames[index])
        total = np.zeros((y1 - y0, w, 3), "f4")
        weights = np.zeros(best.shape, "f4")
        for index in order:
            weight = cv2.GaussianBlur((winner == index).astype("f4"), (9, 9), 2)
            total += np.asarray(frames[index][y0:y1]) * weight[..., None]
            weights += weight
            release_pages(frames[index])
        end = min(row + tile_rows, h)
        master[row:end] = (total / weights[..., None])[row - y0 : end - y0]
        master.flush()
        release_pages(master)
    return master


ALIGNMENT = (
    "SIFT at <=1280px, ratio matches and RANSAC inliers; constrained uniform scale + "
    "translation fit, no rotation/perspective. Scale 0.95–1.05; center displacement "
    "<=5% per edge and <=128px; >=80% common crop; bilinear resampling."
)


def _features(frame):
    h, w = frame.shape[:2]
    step = max(1, int(np.ceil(max(h, w) / 1280)))
    small = np.asarray(frame[::step, ::step], dtype="f4")
    if not np.isfinite(small).all():
        raise FocusError("Focus alignment input has non-finite samples")
    gray = small @ np.array([0.2126, 0.7152, 0.0722], "f4")
    low, high = np.percentile(gray, [1, 99])
    if high - low < 1e-5:
        raise FocusError(
            "Focus alignment failed: insufficient texture. "
            "Turn alignment off only for already registered images."
        )
    image = np.rint(np.clip((gray - low) / (high - low), 0, 1) * 255).astype("u1")
    points, descriptors = cv2.SIFT_create(nfeatures=2500, contrastThreshold=0.015).detectAndCompute(
        image, None
    )
    release_pages(frame)
    return points, descriptors, image, step


def align_focus(frames, reference, work, check=lambda: None):
    """Fail closed on unreliable matches; map source coordinates to reference.

    Warps are row-tiled to disk, never N full-resolution native warp buffers.
    Crop is the intersection of exact axis-aligned valid rectangles. Rejected
    alignment can only be disabled safely for already registered captures.
    """
    h, w = frames[reference].shape[:2]
    ref_points, ref_desc, ref_image, step = _features(frames[reference])
    transforms = []
    for index, frame in enumerate(frames):
        check()
        if frame.shape != frames[reference].shape:
            raise FocusError("Focus alignment requires matching dimensions")
        if index == reference:
            transforms.append({"scale": 1.0, "tx": 0.0, "ty": 0.0})
            continue
        points, desc, image, _ = _features(frame)
        failure = (
            "Focus alignment failed: insufficient matching structure or bounds exceeded. "
            "Turn alignment off only for already registered images."
        )
        if desc is None or ref_desc is None or min(len(desc), len(ref_desc)) < 12:
            raise FocusError(failure)
        pairs = cv2.BFMatcher().knnMatch(desc, ref_desc, k=2)
        matches = [a for a, b in pairs if a.distance < 0.75 * b.distance]
        if len(matches) < 12:
            raise FocusError(failure)
        src = np.array([points[m.queryIdx].pt for m in matches], "f4")
        dst = np.array([ref_points[m.trainIdx].pt for m in matches], "f4")
        affine, mask = cv2.estimateAffinePartial2D(
            src, dst, method=cv2.RANSAC, ransacReprojThreshold=1.5, maxIters=2000
        )
        if affine is None or mask.sum() < 12 or mask.mean() < 0.4:
            raise FocusError(failure)
        # Reject rotation instead of silently projecting a rotated capture.
        if abs(np.arctan2(affine[1, 0], affine[0, 0])) > np.deg2rad(0.2):
            raise FocusError(failure)
        src, dst = src[mask.ravel() != 0], dst[mask.ravel() != 0]
        a, b = src - src.mean(axis=0), dst - dst.mean(axis=0)
        scale = float(np.sum(a * b) / np.sum(a * a))
        translation = dst.mean(axis=0) - scale * src.mean(axis=0)
        tx, ty = (float(v * step) for v in translation)
        residual = np.linalg.norm(src * scale + translation - dst, axis=1)
        if (
            not np.isfinite([scale, tx, ty]).all()
            or not 0.95 <= scale <= 1.05
            or abs((scale - 1) * w / 2 + tx) > min(w * 0.05, 128)
            or abs((scale - 1) * h / 2 + ty) > min(h * 0.05, 128)
            or np.median(residual) > 0.8
        ):
            raise FocusError(failure)
        # Independent image-structure check rejects accidental feature fits.
        matrix = np.array([[scale, 0, tx / step], [0, scale, ty / step]], "f4")
        sh, sw = ref_image.shape
        warped = cv2.warpAffine(image, matrix, (sw, sh))
        valid = cv2.warpAffine(np.ones_like(image), matrix, (sw, sh)) > 0
        if np.corrcoef(ref_image[valid], warped[valid])[0, 1] < 0.55:
            raise FocusError(failure)
        transforms.append({"scale": scale, "tx": tx, "ty": ty})
    x0 = int(np.ceil(max(t["tx"] for t in transforms)))
    y0 = int(np.ceil(max(t["ty"] for t in transforms)))
    x1 = int(np.floor(min(t["scale"] * (w - 1) + t["tx"] for t in transforms))) + 1
    y1 = int(np.floor(min(t["scale"] * (h - 1) + t["ty"] for t in transforms))) + 1
    if (x1 - x0) * (y1 - y0) < 0.8 * w * h:
        raise FocusError("Focus alignment has insufficient common overlap")
    crop = {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}
    aligned, created = [], []
    try:
        for index, (frame, t) in enumerate(zip(frames, transforms, strict=True)):
            check()
            if index == reference:
                aligned.append(frame[y0:y1, x0:x1])
                continue
            target = np.lib.format.open_memmap(
                work / f"aligned-{index}.npy", mode="w+", dtype="f4", shape=(y1 - y0, x1 - x0, 3)
            )
            aligned.append(target)
            created.append(target)
            xs = ((np.arange(x0, x1, dtype="f4") - t["tx"]) / t["scale"])[None, :]
            for row in range(y0, y1, 128):
                check()
                end = min(row + 128, y1)
                ys = (np.arange(row, end, dtype="f4") - t["ty"]) / t["scale"]
                start, stop = max(0, int(np.floor(ys.min()))), min(h, int(np.ceil(ys.max())) + 1)
                xx = np.broadcast_to(xs, (end - row, x1 - x0)).copy()
                yy = np.broadcast_to((ys - start)[:, None], xx.shape).copy()
                target[row - y0 : end - y0] = cv2.remap(
                    np.asarray(frame[start:stop]),
                    xx,
                    yy,
                    cv2.INTER_LINEAR,
                    borderMode=cv2.BORDER_REPLICATE,
                )
                target.flush()
                release_pages(target)
                release_pages(frame)
        return aligned, transforms, crop
    except Exception:
        for array in created:
            array._mmap.close()
        raise
