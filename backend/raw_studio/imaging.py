import base64
from io import BytesIO

import numpy as np
import rawpy
from fastapi import HTTPException
from PIL import Image, ImageCms, ImageOps

from .frame import FrameRenderer
from .local_masks import exposure_multiplier
from .single_frame import filtered_tiles

MAX_PIXELS = 50_000_000


def check_pixels(width, height):
    if width * height > MAX_PIXELS or max(width, height) > 32768 or min(width, height) < 1:
        raise HTTPException(413, "Image exceeds the 50 million pixel or 32768 edge limit")


def srgb_to_linear(pixels):
    pixels = np.asarray(pixels)
    output = np.empty(pixels.shape, dtype=np.float32)
    for start in range(0, pixels.shape[0], 128):
        tile = pixels[start : start + 128].astype(np.float32) / 255
        output[start : start + 128] = np.where(
            tile <= 0.04045, tile / 12.92, ((tile + 0.055) / 1.055) ** 2.4
        )
    return output


def decode(path, is_raw=False, camera_wb=None, *, hdr=False):
    try:
        if is_raw:
            with rawpy.RawPy() as raw:
                raw.open_file(str(path))
                check_pixels(raw.sizes.raw_width, raw.sizes.raw_height)
                raw.unpack()
                pixels = raw.postprocess(
                    use_camera_wb=camera_wb is None,
                    **({"user_wb": camera_wb} if camera_wb is not None else {}),
                    no_auto_bright=True,
                    # Auto-bright and maximum adjustment are independent in LibRaw.
                    # HDR must use the declared white level, not a frame's peak.
                    **({"adjust_maximum_thr": 0} if hdr else {}),
                    output_bps=16,
                    gamma=(1, 1),
                    output_color=rawpy.ColorSpace.sRGB,
                )
                check_pixels(pixels.shape[1], pixels.shape[0])
                linear = pixels.astype(np.float32)
                linear /= 65535
                return linear
        with Image.open(path) as image:
            check_pixels(*image.size)
            image = ImageOps.exif_transpose(image)
            profile = image.info.get("icc_profile")
            if profile:
                try:
                    source = ImageCms.ImageCmsProfile(BytesIO(profile))
                    if image.mode not in {"RGB", "RGBA", "CMYK", "LAB", "L"}:
                        image = image.convert("RGB")
                    image = ImageCms.profileToProfile(
                        image, source, ImageCms.createProfile("sRGB"), outputMode="RGB"
                    )
                except (ImageCms.PyCMSError, OSError, ValueError) as exc:
                    raise HTTPException(400, "Cannot convert embedded ICC profile to sRGB") from exc
            return srgb_to_linear(image.convert("RGB"))
    except Image.DecompressionBombError as exc:
        raise HTTPException(413, "Image exceeds the 50 million pixel limit") from exc
    except (rawpy.LibRawError, OSError, ValueError) as exc:
        kind = "RAW" if is_raw else "image"
        raise HTTPException(400, f"Cannot decode {kind}; file is damaged or unsupported") from exc


def correction_renderer(linear, adjustments, *, full_size=None, lens_context=None):
    from .lens import enabled
    from .lens_sampler import LensSampler

    sampler = None
    if enabled(adjustments.lens):
        if lens_context is None:
            raise HTTPException(422, "Lens profile must be validated for this image")
        sampler = LensSampler(linear, adjustments.lens, lens_context)
    return FrameRenderer(linear, adjustments.frame, full_size=full_size, sampler=sampler)


def render(linear, adjustments, *, full_size=None, lens_context=None, check=None):
    framed = correction_renderer(linear, adjustments, full_size=full_size, lens_context=lens_context)
    output = np.empty((framed.height, framed.width, 3), dtype=np.uint8)
    for rows, columns, tile in _rendered_tiles(framed, adjustments, check=check):
        output[rows, columns] = tile
    return output


def render_region(framed, adjustments, x, y, width, height):
    """Render only one output rectangle, tile by tile, never the whole frame."""
    output = np.empty((height, width, 3), dtype=np.uint8)
    for rows, columns, tile in _rendered_tiles(framed, adjustments, x, y, width, height):
        output[rows.start - y : rows.stop - y, columns.start - x : columns.stop - x] = tile
    return output


def _rendered_tiles(framed, adjustments, x=0, y=0, width=None, height=None, *, check=None):
    """Shared full/region path: spatial detail, then local/global tone rendering."""
    for rows, columns, tile in filtered_tiles(framed, adjustments.detail, x, y, width, height):
        if check is not None:
            check()
        gain = exposure_multiplier(framed, adjustments.local_masks, rows, columns)
        yield rows, columns, _render_tile(tile, adjustments, local_gain=gain)


def _render_tile(linear, adjustments, *, local_gain=None):
    a = adjustments
    pixels = np.maximum(linear, 0)
    if a.white_balance_red != 1 or a.white_balance_blue != 1:
        pixels *= np.array([a.white_balance_red, 1, a.white_balance_blue], dtype=np.float32)
    pixels *= 2**a.exposure
    if local_gain is not None:
        pixels *= local_gain[..., None]
    if a.tone_mapping == "reinhard":
        luminance = pixels @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        pixels *= ((1 + luminance / a.hdr_white_point**2) / (1 + luminance))[..., None]
    pixels = np.where(pixels <= 0.0031308, pixels * 12.92, 1.055 * pixels ** (1 / 2.4) - 0.055)
    if a.highlights != 0 or a.shadows != 0:
        luminance = pixels @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        t = np.clip(luminance, 0, 1)
        pixels *= (
            1 + 0.8 * (a.shadows / 100) * (1 - t)**2
            + 0.8 * (a.highlights / 100) * t * (1 - t)
        )[..., None]
    pixels = np.maximum((pixels - a.black_point) / (a.white_point - a.black_point), 0)
    pixels **= 1 / a.gamma
    contrast = 1 + a.contrast / 100 * (1.5 if a.contrast >= 0 else 1)
    pixels = (pixels - 0.5) * contrast + 0.5
    warmth, tint = a.temperature / 100, a.tint / 100
    pixels *= np.array([1 + 0.2 * warmth, 1, 1 - 0.2 * warmth], dtype=np.float32)
    pixels *= np.array([1 + 0.1 * tint, 1 - 0.2 * tint, 1 + 0.1 * tint], dtype=np.float32)
    luminance = (pixels @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32))[:, :, None]
    pixels = luminance + (pixels - luminance) * (1 + a.saturation / 100)
    pixels = np.interp(pixels, [p.x for p in a.curve], [p.y for p in a.curve])
    return np.rint(np.clip(pixels, 0, 1) * 255).astype(np.uint8)


def encode_export(linear, adjustments, settings, stream, *, lens_context=None, check=None):
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    if check is not None:
        check()
    with Image.fromarray(render(linear, adjustments, lens_context=lens_context, check=check)) as image:
        from .export_models import resized_dimensions
        resize = getattr(settings, "resize", None)
        size = resized_dimensions(*image.size, resize) if resize is not None else image.size
        if check is not None:
            check()
        resized = image.resize(size, Image.Resampling.LANCZOS) if size != image.size else image
        try:
            if check is not None:
                check()
            resized.save(stream, settings.format.upper(), quality=settings.quality,
                         subsampling=0, icc_profile=profile)
        finally:
            if resized is not image:
                resized.close()
    if check is not None:
        check()


def export_image(linear, request, *, lens_context=None):
    stream = BytesIO()
    encode_export(linear, request.adjustments, request, stream, lens_context=lens_context)
    return stream.getvalue()


def preview_payload(linear, adjustments, *, full_size=None, lens_context=None):
    stream = BytesIO()
    Image.fromarray(render(linear, adjustments, full_size=full_size, lens_context=lens_context)).save(
        stream, "JPEG", quality=95, subsampling=0
    )
    encoded = stream.getvalue()
    # JPEG is lossy: measure the actual displayed, decoded JPEG, not its input.
    pixels = np.asarray(Image.open(BytesIO(encoded)))
    histogram = {
        name: np.bincount(pixels[:, :, i].ravel(), minlength=256).tolist()
        for i, name in enumerate(("red", "green", "blue"))
    }
    luminance = np.rint(pixels @ np.array([0.2126, 0.7152, 0.0722])).astype(np.uint8)
    histogram["luminance"] = np.bincount(luminance.ravel(), minlength=256).tolist()
    geometry = FrameRenderer(linear, adjustments.frame, full_size=full_size)
    return {
        **(
            {"output_width": geometry.output_width, "output_height": geometry.output_height}
            if full_size is not None
            else {}
        ),
        "image": "data:image/jpeg;base64," + base64.b64encode(encoded).decode(),
        "width": pixels.shape[1],
        "height": pixels.shape[0],
        "histogram": histogram,
        "clipping": {
            "shadows": float(np.any(pixels == 0, axis=2).mean()),
            "highlights": float(np.any(pixels == 255, axis=2).mean()),
        },
    }


def downsample(linear):
    height, width = linear.shape[:2]
    scale = min(1, 1280 / max(height, width))
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    return np.stack(
        [
            np.asarray(Image.fromarray(linear[:, :, i]).resize(size, Image.Resampling.LANCZOS))
            for i in range(3)
        ],
        axis=-1,
    ).astype(np.float32)
