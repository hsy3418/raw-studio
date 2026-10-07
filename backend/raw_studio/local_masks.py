"""Analytic exposure on the upright corrected pre-Frame source canvas.

Only existing output tiles carry coordinate/weight arrays; there is no mask
raster, source mutation, resampling of exposure, or added spatial-filter halo.
"""

import numpy as np


def brush_weight(item, x, y, width, height):
    """Exact capsule samples on an existing bounded output tile, no mask raster."""
    weight = np.zeros(np.broadcast_shapes(x.shape, y.shape), dtype=np.float64)
    xmin, xmax, ymin, ymax = x.min(), x.max(), y.min(), y.max()
    for stroke in item.strokes:
        coverage = np.zeros_like(weight)
        points = [(p.x / 1000000 * width, p.y / 1000000 * height) for p in stroke.points]
        for a, b in zip(points, points[1:] or points):
            ax, ay = a
            bx, by = b
            r = stroke.radius
            if xmax < min(ax, bx) - r or xmin > max(ax, bx) + r or ymax < min(ay, by) - r or ymin > max(ay, by) + r:
                continue
            dx, dy = bx - ax, by - ay
            length = dx * dx + dy * dy
            t = np.clip(((x - ax) * dx + (y - ay) * dy) / length, 0, 1) if length else 0
            distance = np.hypot(x - ax - t * dx, y - ay - t * dy)
            if stroke.feather == 0:
                segment = (distance <= r).astype(np.float64)
            else:
                # Normalize before feathering: r*feather can underflow for a
                # valid positive subnormal. Divide only in the open transition
                # band, keeping the exterior/edge exactly zero and interior one.
                gap = (r - distance) / r
                segment = (gap >= stroke.feather).astype(np.float64)
                np.divide(gap, stroke.feather, out=segment,
                          where=(gap > 0) & (gap < stroke.feather))
            np.maximum(coverage, segment, out=coverage)
        if stroke.operation == "erase":
            weight *= 1 - coverage
        else:
            np.maximum(weight, coverage, out=weight)
    return 1 - weight if item.inverted and item.strokes else weight


def exposure_multiplier(framed, masks, rows, columns):
    active = [item for item in masks.items if item.enabled and item.exposure != 0
              and (item.kind != "brush" or item.strokes)]
    if not active:
        return None
    for span, limit in ((rows, framed.height), (columns, framed.width)):
        if (not isinstance(span, slice) or span.step not in (None, 1)
                or type(span.start) is not int or type(span.stop) is not int
                or not 0 <= span.start < span.stop <= limit
                or span.stop - span.start > 256):
            raise ValueError("Mask coordinates require a bounded 256×256 output tile")
    # Fixed summation order makes reordering metadata exactly pixel-neutral.
    # Sort a separate list, never the stored array; IDs do not affect weights.
    active.sort(key=lambda item: item.id.lower())
    ox = ((np.arange(columns.start, columns.stop) + .5)
          * framed.output_width / framed.width)[None, :]
    oy = ((np.arange(rows.start, rows.stop) + .5)
          * framed.output_height / framed.height)[:, None]
    x, y = framed.output_to_source(ox, oy)
    width, height = framed.canonical_width, framed.canonical_height
    scale = max(width, height)
    x, y = x / scale, y / scale
    ev = np.zeros((rows.stop - rows.start, columns.stop - columns.start), dtype=np.float64)
    for item in active:
        if item.kind == "brush":
            weight = brush_weight(item, x, y, width / scale, height / scale)
            ev += item.exposure * weight
            continue
        ax, ay = item.start.x * width / scale, item.start.y * height / scale
        dx = item.end.x * width / scale - ax
        dy = item.end.y * height / scale - ay
        if item.kind == "radial":
            radius = np.hypot((x - ax - dx / 2) / (dx / 2), (y - ay - dy / 2) / (dy / 2))
            # Zero feather is a hard edge; its exact boundary has zero weight.
            weight = (radius < 1).astype(np.float64) if item.feather == 0 else np.clip((1 - radius) / item.feather, 0, 1)
        else:
            weight = np.clip(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1)
        if item.inverted:
            weight = 1 - weight
        ev += item.exposure * weight
    return np.exp2(np.clip(ev, -8, 8))
