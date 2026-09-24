"""Small saved-edit derivatives, rendered only from the immutable preview."""

import hashlib
import json
import os
from io import BytesIO

import numpy as np
from fastapi import HTTPException
from PIL import Image, ImageCms

from .imaging import render
from .lens import ENGINE_VERSION, validate_lens
from .models import Adjustments
from .storage import image_lock, load_record, record_token, sync_directory


def render_thumbnail(folder, record):
    linear = np.load(folder / "preview.npy", allow_pickle=False)
    settings = Adjustments(**record["adjustments"])
    context = validate_lens(folder, record, settings.lens)
    image = Image.fromarray(
        render(
            linear,
            Adjustments(**record["adjustments"]),
            full_size=(record["width"], record["height"]),
            **({"lens_context": context} if context else {}),
        )
    )
    image.thumbnail((320, 320), Image.Resampling.LANCZOS)
    stream = BytesIO()
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    image.save(stream, "JPEG", quality=85, subsampling=0, icc_profile=profile)
    return stream.getvalue()


def cache_key(record):
    # Linked IDs are path-stable, but delete/reindex replaces their preview.
    edits = Adjustments(**record["adjustments"]).model_dump()
    version = ["thumbnail-v5-single-frame-detail", ENGINE_VERSION, record["id"], edits, record_token(record)]
    if record.get("source", {}).get("kind") == "linked":
        version.append(record["source"])
    return hashlib.sha256(json.dumps(version, sort_keys=True).encode()).hexdigest().encode()


def get_thumbnail(folder):
    cache = folder / "thumbnail.cache"
    for _ in range(2):
        record = load_record(folder)
        validate_lens(folder, record, Adjustments(**record["adjustments"]).lens)
        key = cache_key(record)
        if cache.exists():
            cached_key, _, content = cache.read_bytes().partition(b"\n")
            if cached_key == key:
                if cache_key(load_record(folder)) == key:
                    return content
                continue
        content = render_thumbnail(folder, record)
        with image_lock(folder):
            if cache_key(load_record(folder)) != key:
                continue
            # Never mkdir here: a removed image must stay removed.
            temporary = folder / "thumbnail.tmp"
            temporary.unlink(missing_ok=True)
            try:
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "wb") as stream:
                    stream.write(key + b"\n" + content)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, cache)
                sync_directory(folder)
            finally:
                temporary.unlink(missing_ok=True)
        return content
    raise HTTPException(
        503,
        "Image edits changed; retry thumbnail",
        headers={"Retry-After": "1", "Cache-Control": "no-store"},
    )
