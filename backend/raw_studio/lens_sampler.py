"""Bounded correction tiles; no full corrected source or full native maps."""

from collections import OrderedDict

import numpy as np
from fastapi import HTTPException

from .lens import DISTANCE

MAP_TILE = 128


class LensSampler:
    def __init__(self, source, settings, context):
        import lensfunpy as lf

        camera, profile, capture = context
        self.source = source
        self.height, self.width = source.shape[:2]
        if min(self.height, self.width) < 2:
            raise HTTPException(422, "Lens correction requires at least two pixels per axis")
        self.profile, self.crop = profile, camera.crop_factor
        self.modifier = lf.Modifier(profile, camera.crop_factor, self.width, self.height)
        flags = 0
        if settings.distortion:
            flags |= lf.ModifyFlags.DISTORTION
        if settings.tca:
            flags |= lf.ModifyFlags.TCA
        self.geometry = bool(flags)
        self.modifier.initialize(
            capture["focal_length"],
            capture.get("aperture") or 4,
            distance=DISTANCE,
            scale=1,
            pixel_format=np.float32,
            flags=flags,
        )
        self.vignette = (
            profile.interpolate_vignetting(capture["focal_length"], capture["aperture"], DISTANCE)
            if settings.vignetting
            else None
        )
        self.cache = OrderedDict()

    def gains(self, x, y):
        if self.vignette is None:
            return 1.0
        # Lensfun PA uses radius relative to the image half-diagonal and
        # calibration/camera crop ratio, with the profile optical center offset.
        scale = 2 / np.hypot(self.width - 1, self.height - 1)
        cx = (self.width - 1) / 2 + self.profile.center_x * min(self.width - 1, self.height - 1) / 2
        cy = (self.height - 1) / 2 + self.profile.center_y * min(
            self.width - 1, self.height - 1
        ) / 2
        r2 = ((x - cx) ** 2 + (y - cy) ** 2) * (scale * self.profile.crop_factor / self.crop) ** 2
        a, b, c = self.vignette.terms
        denominator = 1 + r2 * (a + r2 * (b + r2 * c))
        if np.any(denominator <= 0) or not np.isfinite(denominator).all():
            raise HTTPException(422, "Lens vignetting calibration produced invalid gains")
        return 1 / denominator

    def _source_sample(self, x, y, channel):
        x, y = np.clip(x, 0, self.width - 1), np.clip(y, 0, self.height - 1)
        x0, y0 = x.astype(np.intp), y.astype(np.intp)
        x1, y1 = np.minimum(x0 + 1, self.width - 1), np.minimum(y0 + 1, self.height - 1)
        wx, wy = x - x0, y - y0

        def at(xx, yy):
            return self.source[yy, xx, channel] * self.gains(xx, yy)

        return (at(x0, y0) * (1 - wx) + at(x1, y0) * wx) * (1 - wy) + (
            at(x0, y1) * (1 - wx) + at(x1, y1) * wx
        ) * wy

    def _tile(self, left, top):
        key = left, top
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]
        width, height = min(MAP_TILE, self.width - left), min(MAP_TILE, self.height - top)
        if self.geometry:
            coordinates = self.modifier.apply_subpixel_geometry_distortion(left, top, width, height)
            if coordinates is None or not np.isfinite(coordinates).all():
                raise HTTPException(
                    422, "Lens profile could not produce the requested correction map"
                )
            tile = np.stack(
                [
                    self._source_sample(coordinates[:, :, k, 0], coordinates[:, :, k, 1], k)
                    for k in range(3)
                ],
                axis=-1,
            ).astype(np.float32)
        else:
            y, x = np.mgrid[top : top + height, left : left + width]
            tile = (
                self.source[top : top + height, left : left + width] * self.gains(x, y)[..., None]
            ).astype(np.float32)
        self.cache[key] = tile
        if len(self.cache) > 8:
            self.cache.popitem(last=False)
        return tile

    def _pixels(self, x, y):
        x, y = np.broadcast_arrays(x, y)
        output = np.empty(x.shape + (3,), dtype=np.float32)
        keys = (y // MAP_TILE) * ((self.width + MAP_TILE - 1) // MAP_TILE) + x // MAP_TILE
        for key in np.unique(keys):
            chosen = keys == key
            xx, yy = x[chosen], y[chosen]
            left, top = int(xx[0] // MAP_TILE * MAP_TILE), int(yy[0] // MAP_TILE * MAP_TILE)
            output[chosen] = self._tile(left, top)[yy - top, xx - left]
        return output

    def sample(self, x, y):
        x, y = np.clip(x, 0, self.width - 1), np.clip(y, 0, self.height - 1)
        x0, y0 = x.astype(np.intp), y.astype(np.intp)
        x1, y1 = np.minimum(x0 + 1, self.width - 1), np.minimum(y0 + 1, self.height - 1)
        wx, wy = (x - x0)[..., None], (y - y0)[..., None]
        upper = self._pixels(x0, y0) * (1 - wx) + self._pixels(x1, y0) * wx
        lower = self._pixels(x0, y1) * (1 - wx) + self._pixels(x1, y1) * wx
        return (upper * (1 - wy) + lower * wy).astype(np.float32)
