"""Best-effort capture metadata. Missing or malformed EXIF never invents an EV."""

import math

import exifread


def capture_metadata(path):
    values = {}
    try:
        with path.open("rb") as stream:
            tags = exifread.process_file(stream, details=False, extract_thumbnail=False)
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
    return values
