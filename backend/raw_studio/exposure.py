"""Best-effort EXIF metadata; never invent a capture time, timezone or EV."""

import math
import re
from datetime import datetime

import exifread


def captured_at(tags):
    """Parse camera wall time; only the selected date's offset may qualify it."""
    # Presence, not truthiness: an invalid Original must not fall back to Digitized.
    source = "Original" if "EXIF DateTimeOriginal" in tags else "Digitized"
    value = tags.get(f"EXIF DateTime{source}")
    text = str(value)
    if not re.fullmatch(r"[0-9]{4}:[0-9]{2}:[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}", text):
        return None
    try:
        # Deliberately naive until a valid matching EXIF offset is known.
        timestamp = datetime.strptime(text, "%Y:%m:%d %H:%M:%S").isoformat()  # noqa: DTZ007
    except ValueError:
        return None
    offset = str(tags.get(f"EXIF OffsetTime{source}"))
    if re.fullmatch(r"[+-](?:[01][0-9]|2[0-3]):[0-5][0-9]", offset):
        return timestamp + offset
    return timestamp


def capture_metadata(path, *, include_lens=False):
    values = {"captured_at": None}
    tags = {}
    try:
        with path.open("rb") as stream:
            tags = exifread.process_file(stream, details=False, extract_thumbnail=False)
        values["captured_at"] = captured_at(tags)
        for field, names in {
            "seconds": ("ExposureTime",),
            "aperture": ("FNumber",),
            "iso": ("ISOSpeedRatings", "PhotographicSensitivity"),
            "camera": ("Model",),
        }.items():
            tag = next((v for k, v in tags.items() if k.split()[-1] in names), None)
            if tag is None:
                continue
            if field == "camera":
                values[field] = str(tag)[:100]
            else:
                value = tag.values[0]
                if isinstance(value, (list, tuple)):
                    value = value[0]
                number = float(value)
                if math.isfinite(number) and number > 0:
                    values[field] = number
    except (OSError, ValueError, TypeError, IndexError, OverflowError, ZeroDivisionError):
        pass
    values["exposure_ev"] = None
    if all(k in values for k in ("seconds", "iso", "aperture")):
        ev = (
            math.log2(values["seconds"])
            + math.log2(values["iso"])
            - 2 * math.log2(values["aperture"])
        )
        if math.isfinite(ev):
            values["exposure_ev"] = ev
    if include_lens:
        from .lens import capture_lens_metadata

        values["lens_metadata"] = capture_lens_metadata(path, tags=tags)
    return values
