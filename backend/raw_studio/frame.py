"""Non-destructive framing in upright decoded-source coordinates."""

import math

import numpy as np


def crop_edges(width, height, crop):
    """Integer safe-canvas edges shared by output sizing and sampling."""
    left = min(width - 1, max(0, math.floor(crop.x * width + 1e-9)))
    top = min(height - 1, max(0, math.floor(crop.y * height + 1e-9)))
    right = min(width, max(left + 1, math.ceil((crop.x + crop.width) * width - 1e-9)))
    bottom = min(height, max(top + 1, math.ceil((crop.y + crop.height) * height - 1e-9)))
    return left, top, right, bottom


def safe_size(width, height, angle):
    if angle == 0:
        return width, height
    a = math.radians(abs(angle))
    c, s = math.cos(a), math.sin(a)
    scale = min(width / (width * c + height * s), height / (width * s + height * c))
    return max(1, math.floor(width * scale)), max(1, math.floor(height * scale))


def _bilinear(source, x, y):
    """Sample one bounded tile, extending outermost pixel footprints at edges."""
    height, width = source.shape[:2]
    x = np.clip(x, 0, width - 1)
    y = np.clip(y, 0, height - 1)
    x0, y0 = x.astype(np.intp), y.astype(np.intp)
    x1, y1 = np.minimum(x0 + 1, width - 1), np.minimum(y0 + 1, height - 1)
    wx, wy = (x - x0)[..., None], (y - y0)[..., None]
    upper = source[y0, x0] * (1 - wx) + source[y0, x1] * wx
    lower = source[y1, x0] * (1 - wx) + source[y1, x1] * wx
    return (upper * (1 - wy) + lower * wy).astype(np.float32)


class FrameRenderer:
    """Yield bounded linear RGB tiles without copying the rotated source."""

    def __init__(self, linear, frame, *, full_size=None, sampler=None):
        self.sampler = sampler
        self.frame = frame
        self.native_height, self.native_width = linear.shape[:2]
        if linear.ndim != 3 or linear.shape[2] != 3 or min(linear.shape[:2]) < 1:
            raise ValueError("Frame source must be a nonempty RGB array")
        if full_size is not None and (
            len(full_size) != 2 or any(type(value) is not int or value < 1 for value in full_size)
        ):
            raise ValueError("Canonical dimensions must be two positive integers")
        source = np.rot90(linear, -(frame.rotation // 90))
        if frame.flip_horizontal:
            source = source[:, ::-1]
        if frame.flip_vertical:
            source = source[::-1]
        self.source = source
        height, width = source.shape[:2]
        canonical = full_size if full_size is not None else (linear.shape[1], linear.shape[0])
        self.canonical_width, self.canonical_height = canonical
        self.full_width, self.full_height = canonical[::-1] if frame.rotation % 180 else canonical
        self.safe_width, self.safe_height = safe_size(
            self.full_width, self.full_height, frame.straighten
        )
        self.left, self.top, right, bottom = crop_edges(
            self.safe_width, self.safe_height, frame.crop
        )
        self.output_width, self.output_height = right - self.left, bottom - self.top
        # Sample the canonical field of view at source density, never at full
        # export resolution. Rounding costs at most half a reduced pixel/axis.
        scale = min(1, width / self.full_width, height / self.full_height)
        self.width = max(1, round(self.output_width * scale))
        self.height = max(1, round(self.output_height * scale))
        self.angle = frame.straighten
        self.direct = self.angle == 0 and (width, height) == (self.full_width, self.full_height)
        if self.angle == 0 and (self.left, self.top, right, bottom) == (
            0,
            0,
            self.full_width,
            self.full_height,
        ):
            # Identity and exact turns/flips retain every reduced source pixel.
            self.width, self.height = width, height
            self.direct = True

    def _output_to_canvas(self, x, y):
        """Canonical output edges to the rotated/flipped source canvas edges."""
        c, s = math.cos(math.radians(self.angle)), math.sin(math.radians(self.angle))
        dx, dy = x + self.left - self.safe_width / 2, y + self.top - self.safe_height / 2
        return c * dx + s * dy + self.full_width / 2, -s * dx + c * dy + self.full_height / 2

    def output_to_source(self, x, y):
        """Canonical output edges → upright corrected pre-Frame source edges.

        This deliberately does not invert lens correction: masks are anchored to
        positions on its source-sized corrected canvas, not tracked scene points.
        Scalars and bounded broadcast coordinate arrays use the same transform.
        """
        x, y = self._output_to_canvas(x, y)
        if self.frame.flip_horizontal:
            x = self.full_width - x
        if self.frame.flip_vertical:
            y = self.full_height - y
        rotation = self.frame.rotation
        if rotation == 90:
            return y, self.canonical_height - x
        if rotation == 180:
            return self.canonical_width - x, self.canonical_height - y
        if rotation == 270:
            return self.canonical_width - y, x
        return x, y

    def _sample(self, x, y):
        if self.sampler is None:
            return _bilinear(self.source, x, y)
        height, width = self.source.shape[:2]
        if self.frame.flip_horizontal:
            x = width - 1 - x
        if self.frame.flip_vertical:
            y = height - 1 - y
        rotation = self.frame.rotation
        if rotation == 90:
            x, y = y, self.native_height - 1 - x
        elif rotation == 180:
            x, y = self.native_width - 1 - x, self.native_height - 1 - y
        elif rotation == 270:
            x, y = self.native_width - 1 - y, x
        return self.sampler.sample(x, y)

    def tiles(self, tile_size=256):
        yield from self.region_tiles(0, 0, self.width, self.height, tile_size)

    def region_tiles(self, region_x, region_y, region_width, region_height, tile_size=256):
        """Yield tiles covering one output rectangle in absolute output coordinates.

        Sampling positions come from the same global expressions the whole-image
        walk uses, so independently requested adjoining regions cannot seam.
        """
        if type(tile_size) is not int or tile_size < 1:
            raise ValueError("Tile size must be a positive integer")
        bounds = (region_x, region_y, region_width, region_height)
        if any(type(value) is not int or isinstance(value, bool) for value in bounds):
            raise ValueError("Region bounds must be integers")
        if (
            min(region_width, region_height) < 1
            or min(region_x, region_y) < 0
            or region_x + region_width > self.width
            or region_y + region_height > self.height
        ):
            raise ValueError("Region must be a nonempty rectangle inside the output")
        tile_size = min(tile_size, 256)
        height, width = self.source.shape[:2]
        for top in range(region_y, region_y + region_height, tile_size):
            for left in range(region_x, region_x + region_width, tile_size):
                rows = slice(top, min(region_y + region_height, top + tile_size))
                columns = slice(left, min(region_x + region_width, left + tile_size))
                if self.direct and self.sampler is not None:
                    x = np.arange(self.left + columns.start, self.left + columns.stop)[None, :]
                    y = np.arange(self.top + rows.start, self.top + rows.stop)[:, None]
                    tile = self._sample(x, y)
                elif self.direct:
                    tile = self.source[
                        self.top + rows.start : self.top + rows.stop,
                        self.left + columns.start : self.left + columns.stop,
                    ]
                else:
                    ox = (
                        (np.arange(columns.start, columns.stop) + 0.5)
                        * self.output_width / self.width
                    )[None, :]
                    oy = (
                        (np.arange(rows.start, rows.stop) + 0.5) * self.output_height / self.height
                    )[:, None]
                    x, y = self._output_to_canvas(ox, oy)
                    x = x * width / self.full_width - 0.5
                    y = y * height / self.full_height - 0.5
                    tile = self._sample(x, y)
                yield rows, columns, tile
