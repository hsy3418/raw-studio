"""Relative neutral-patch correction on the camera-decoded linear sRGB base."""

import math

import numpy as np
from fastapi import HTTPException

from .imaging import correction_renderer
from .models import Adjustments


def white_balance_payload(linear, request, record, *, lens_context=None):
    if linear.shape[:2] != (record["height"], record["width"]):
        raise HTTPException(409, "Image dimensions changed since import; reimport and retry sampling")
    framed = correction_renderer(linear, Adjustments(frame=request.frame, lens=request.lens),
                                 lens_context=lens_context)
    x = math.floor(request.x * framed.output_width)
    y = math.floor(request.y * framed.output_height)
    left, top = max(0, x - 4), max(0, y - 4)
    right, bottom = min(framed.output_width, x + 5), min(framed.output_height, y + 5)
    samples = np.concatenate([
        tile.reshape(-1, 3)
        for _, _, tile in framed.region_tiles(left, top, right - left, bottom - top)
    ])
    if len(samples) < 9:
        raise HTTPException(422, "Patch is too small; at least 9 output pixels are required")
    if not np.isfinite(samples).all():
        raise HTTPException(422, "Patch contains nonfinite channels; choose a different neutral patch")
    if np.any(samples <= 0.003) or np.any(samples >= 0.98):
        raise HTTPException(422, "Patch is too dark or bright/clipped; choose a midtone neutral patch")
    mean = samples.mean(axis=0, dtype=np.float64)
    if np.any(samples.std(axis=0, dtype=np.float64) > 0.2 * mean):
        raise HTTPException(422, "Patch is not uniform; choose a smooth neutral patch")
    gains = mean[1] / mean[[0, 2]]
    if np.any(gains < 0.25) or np.any(gains > 4):
        raise HTTPException(422, "Required correction gains exceed 0.25–4; choose another neutral patch")
    return {
        "white_balance_red": float(gains[0]),
        "white_balance_blue": float(gains[1]),
        "sample_rgb": mean.tolist(),
        "sample_count": len(samples),
        "basis": "decoded-linear-srgb",
    }
