"""Full-resolution detail regions rendered without materializing the whole frame."""

import base64
import re
from io import BytesIO

from fastapi import HTTPException
from PIL import Image
from starlette.datastructures import MutableHeaders
from starlette.middleware.errors import ServerErrorMiddleware

from .imaging import correction_renderer, render_region
from .models import Adjustments


class DetailNoStoreMiddleware:
    """Cover the entire detail route, including validation and security errors."""

    def __init__(self, app):
        self.app = app
        # FastAPI's outer error handler would bypass our send wrapper. Handle
        # unexpected detail failures inside it, preserving Starlette's sanitized
        # 500 response and exception re-raise for server logging/test clients.
        self.detail_app = ServerErrorMiddleware(app)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not re.fullmatch(
            r"/api/images/[^/]+/(?:detail|white-balance)/?", scope["path"]
        ):
            return await self.app(scope, receive, send)

        async def no_store_send(message):
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        await self.detail_app(scope, receive, no_store_send)


def effective_adjustments(request, record):
    """Edited uses the requested edits; Before substitutes kind-specific defaults."""
    if not request.before:
        return request.adjustments
    kind = record.get("kind", "original")
    return Adjustments(tone_mapping="reinhard") if kind == "hdr" else Adjustments()


def detail_payload(linear, request, record, *, lens_context=None):
    adjustments = effective_adjustments(request, record)
    full_size = (record["width"], record["height"])
    # FrameRenderer also accepts reduced preview sources. Detail must not use
    # that resampling path if an external replacement changed the true shape,
    # including when the replacement is already in the decoded-source cache.
    if linear.shape[:2] != (full_size[1], full_size[0]):
        raise HTTPException(
            409,
            "Image dimensions changed since import; reimport the image and retry detail",
            headers={"Cache-Control": "no-store"},
        )
    framed = correction_renderer(linear, adjustments, full_size=full_size, lens_context=lens_context)
    if request.x + request.width > framed.output_width or (
        request.y + request.height > framed.output_height
    ):
        # Never silently clamp: the client must ask for a rectangle that exists.
        raise HTTPException(
            422,
            "Requested region exceeds the effective framed output of "
            f"{framed.output_width}x{framed.output_height} pixels",
            headers={"Cache-Control": "no-store"},
        )
    pixels = render_region(
        framed, adjustments, request.x, request.y, request.width, request.height
    )
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, "PNG")
    return {
        "image": "data:image/png;base64," + base64.b64encode(stream.getvalue()).decode(),
        "x": request.x,
        "y": request.y,
        "width": request.width,
        "height": request.height,
        "output_width": framed.output_width,
        "output_height": framed.output_height,
        "source_width": full_size[0],
        "source_height": full_size[1],
        "representation": "before" if request.before else "edited",
    }
