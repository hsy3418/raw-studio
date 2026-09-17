"""Bounded single-frame detail in signed, compressed RGB (not sensor denoising).

Operate after lens/Frame and before WB/exposure/tone. RGB is transformed by
asinh(4 * RGB) / asinh(4), retaining negative and HDR data without [0, 1]
clipping. Y uses Rec.709 weights in this compressed space, C = RGB - Y.
Float64 pointwise arithmetic and explicit ordered taps avoid tile-width/SIMD
reduction differences. Spatial units are pixels of the current render source:
reduced previews are approximate, never upscaled to judge sensor noise.

Denoise uses ordered 5x5 bilateral taps (spatial sigma 1.2 pixels). Luma
range sigma is 0.045; chroma uses Euclidean C-distance sigma 0.065 plus
that same original-luma guide. Each control linearly blends by value/100.
Sharpen denoised Y with a 3x3 [1,2,1] outer-product /16 kernel; subtract
0.003 from residual magnitude, cap it at 0.025, scale by value/100 and
clamp to the pre-sharpen 3x3 Y extrema. C is not sharpened. Replicate only
true output edges; composite support is at most radius3 (denoise+sharpen).
Float64 reconstruction avoids float32 overflow without imposing unit clipping.
This is conservative local processing, not a calibrated sensor/noise model:
strong denoise can lose texture and sharpening cannot recover missing detail.
"""

import math

import numpy as np

COMPRESS = math.asinh(4)
DENOISE_RADIUS = 2


def enabled(settings):
    return bool(settings.luminance or settings.color or settings.sharpening)


def _luminance(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def _neighbors(plane, radius):
    height, width = plane.shape[:2]
    padding = ((radius, radius), (radius, radius)) + ((0, 0),) * (plane.ndim - 2)
    padded = np.pad(plane, padding, mode="edge")
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            yield (
                dx,
                dy,
                padded[radius + dy : radius + dy + height, radius + dx : radius + dx + width],
            )


@np.errstate(under="ignore")
def apply_detail(linear, settings):
    if not enabled(settings):
        return linear
    # Invalid source components contribute black, not NaNs across a neighborhood.
    safe = np.nan_to_num(linear.astype(np.float64), nan=0, posinf=0, neginf=0)
    rgb = np.arcsinh(4 * safe) / COMPRESS
    luma = _luminance(rgb)
    chroma = rgb - luma[..., None]
    result = luma
    if settings.luminance:
        total, weights = np.zeros_like(luma), np.zeros_like(luma)
        for dx, dy, neighbor in _neighbors(luma, DENOISE_RADIUS):
            weight = np.exp(
                -(dx * dx + dy * dy) / (2 * 1.2**2) - (neighbor - luma) ** 2 / (2 * 0.045**2)
            )
            total += neighbor * weight
            weights += weight
        result = luma + (settings.luminance / 100) * (total / weights - luma)
    if settings.color:
        total, weights = np.zeros_like(chroma), np.zeros_like(luma)
        for (dx, dy, neighbor), (_, _, guide) in zip(
            _neighbors(chroma, DENOISE_RADIUS), _neighbors(luma, DENOISE_RADIUS), strict=True
        ):
            delta = neighbor - chroma
            distance = delta[..., 0] ** 2 + delta[..., 1] ** 2 + delta[..., 2] ** 2
            weight = np.exp(
                -(dx * dx + dy * dy) / (2 * 1.2**2)
                - distance / (2 * 0.065**2)
                - (guide - luma) ** 2 / (2 * 0.045**2)
            )
            total += neighbor * weight[..., None]
            weights += weight
        chroma += (settings.color / 100) * (total / weights[..., None] - chroma)
    if settings.sharpening:
        blurred = np.zeros_like(result)
        low, high = result.copy(), result.copy()
        for dx, dy, neighbor in _neighbors(result, 1):
            blurred += neighbor * ((2 if dx == 0 else 1) * (2 if dy == 0 else 1) / 16)
            np.minimum(low, neighbor, out=low)
            np.maximum(high, neighbor, out=high)
        residual = result - blurred
        delta = np.sign(residual) * np.minimum(np.maximum(np.abs(residual) - 0.003, 0), 0.025)
        result = np.clip(result + (settings.sharpening / 100) * delta, low, high)
    return np.sinh((result[..., None] + chroma) * COMPRESS) / 4


def filtered_tiles(framed, settings, x=0, y=0, width=None, height=None, tile_size=256):
    """Sample only output tiles plus true-output-clipped finite neighborhoods."""
    width = framed.width if width is None else width
    height = framed.height if height is None else height
    if not enabled(settings):
        yield from framed.region_tiles(x, y, width, height, tile_size)
        return
    # Reuse the frame's strict bounds validation and canonical sampling arithmetic.
    for rows, columns, _ in framed.region_tiles(x, y, width, height, tile_size):
        radius = max(
            DENOISE_RADIUS if settings.color else 0,
            (DENOISE_RADIUS if settings.luminance else 0) + (1 if settings.sharpening else 0),
        )
        left, top = max(0, columns.start - radius), max(0, rows.start - radius)
        right = min(framed.width, columns.stop + radius)
        bottom = min(framed.height, rows.stop + radius)
        neighborhood = np.empty((bottom - top, right - left, 3), dtype=np.float32)
        for rr, cc, tile in framed.region_tiles(left, top, right - left, bottom - top):
            neighborhood[rr.start - top : rr.stop - top, cc.start - left : cc.stop - left] = tile
        filtered = apply_detail(neighborhood, settings)
        yield (
            rows,
            columns,
            filtered[
                rows.start - top : rows.stop - top, columns.start - left : columns.stop - left
            ],
        )
