"""Pinned, bundled-only Lensfun profiles in native (orientation 1) axes."""

import hashlib
import math
from functools import lru_cache

import exifread
from PIL import Image

ENGINE_VERSION = "lensfunpy-1.18.0-bundled-v1"
DISTANCE = 1000.0  # Explicit infinity approximation, not captured focus distance.


def capture_lens_metadata(path, *, tags=None):
    values = {
        "make": None,
        "camera": None,
        "lens": None,
        "focal_length": None,
        "aperture": None,
        "orientation": None,
    }
    try:
        if tags is None:
            with path.open("rb") as stream:
                tags = exifread.process_file(stream, details=False, extract_thumbnail=False)
        for key, name in {
            "make": "Image Make",
            "camera": "Image Model",
            "lens": "EXIF LensModel",
            "focal_length": "EXIF FocalLength",
            "aperture": "EXIF FNumber",
            "orientation": "Image Orientation",
        }.items():
            if name in tags:
                tag = tags[name]
                values[key] = (
                    str(tag) if key in {"make", "camera", "lens"} else float(tag.values[0])
                )
        # Pillow reads PNG eXIf too (exifread deliberately does not).
        with Image.open(path) as image:
            tags = image.getexif()
            extra = tags.get_ifd(34665)
            for key, number in {"make": 271, "camera": 272, "orientation": 274}.items():
                if number in tags:
                    values[key] = tags[number]
            for key, number in {"lens": 42036, "focal_length": 37386, "aperture": 33437}.items():
                if number in extra:
                    values[key] = extra[number]
    except (OSError, ValueError, TypeError, IndexError, ZeroDivisionError, OverflowError):
        pass
    for key in ("focal_length", "aperture", "orientation"):
        try:
            value = float(values[key])
            values[key] = value if math.isfinite(value) and value > 0 else None
        except (ValueError, TypeError, OverflowError):
            values[key] = None
    for key in ("make", "camera", "lens"):
        values[key] = str(values[key]).strip()[:200] if values[key] else None
    return values


@lru_cache(maxsize=1)
def database():
    import lensfunpy

    if lensfunpy.__version__ != "1.18.0":
        raise ValueError("Pinned local lens engine version is unavailable")
    return lensfunpy.Database(load_common=False, load_bundled=True)


def profile_id(profile):
    identity = repr((profile.maker, profile.model, profile.crop_factor, sorted(profile.mounts)))
    return ENGINE_VERSION + ":" + hashlib.sha256(identity.encode()).hexdigest()[:24]


def metadata(folder, record):
    from .sources import source_call

    if record.get("lens_metadata"):
        return record["lens_metadata"]
    return source_call(folder, record, capture_lens_metadata)


def profile_context(folder, record):
    capture = metadata(folder, record) if record.get("kind", "original") == "original" else {}
    result = {
        "status": "unsupported",
        "reason": None,
        **{key: capture.get(key) for key in ("camera", "lens", "focal_length", "aperture")},
        "matched_profile": None,
        "profiles": [],
    }
    reason = None
    if record.get("kind", "original") != "original":
        reason = "Derived stacking masters have no supported optical coordinates"
    elif capture.get("make") != "Canon" or capture.get("camera") != "Canon EOS 5D Mark III":
        reason = "Only Canon EOS 5D Mark III capture metadata is supported"
    elif capture.get("orientation") != 1:
        reason = "Lens correction requires verified EXIF orientation 1"
    elif not capture.get("focal_length"):
        reason = "Focal length metadata is missing"
    if reason:
        result["reason"] = reason
        return result, None, {}
    try:
        import lensfunpy

        db = database()
        cameras = db.find_cameras("Canon", "Canon EOS 5D Mark III")
        if len(cameras) != 1:
            raise ValueError("Pinned camera calibration is unavailable")
        camera = cameras[0]
        candidates = db.find_lenses(camera)
    except (ImportError, OSError, RuntimeError, ValueError) as exc:
        result["reason"] = f"Local lens engine/database unavailable: {exc}"
        return result, None, {}
    profiles = {}
    for profile in candidates:
        focal, aperture = capture["focal_length"], capture.get("aperture")
        if profile.type != lensfunpy.LensType.RECTILINEAR or not (
            profile.min_focal <= focal <= profile.max_focal
        ):
            continue
        vignette = profile.interpolate_vignetting(focal, aperture, DISTANCE) if aperture else None
        available = {
            "distortion": profile.interpolate_distortion(focal) is not None,
            "tca": profile.interpolate_tca(focal) is not None,
            "vignetting": bool(vignette and vignette.model == lensfunpy.VignettingModel.PA),
        }
        if any(available.values()):
            identifier = profile_id(profile)
            profiles[identifier] = profile
            result["profiles"].append({"id": identifier, "label": profile.model, **available})
    result["profiles"].sort(key=lambda p: (p["label"], p["id"]))
    detected = capture.get("lens")
    matches = [
        key
        for key, p in profiles.items()
        if detected
        and p.model.replace(" ", "")
        in {detected.replace(" ", ""), "Canon" + detected.replace(" ", "")}
    ]
    result["matched_profile"] = matches[0] if len(matches) == 1 else None
    result["status"] = "ready" if profiles else "unsupported"
    result["reason"] = None if profiles else "No compatible calibration for this capture"
    return result, camera, profiles


def enabled(settings):
    return settings.distortion or settings.tca or settings.vignetting


def validate_lens(folder, record, settings):
    from fastapi import HTTPException

    if not enabled(settings):
        return None
    info, camera, profiles = profile_context(folder, record)
    if info["status"] != "ready":
        raise HTTPException(422, "Lens profile unavailable: " + info["reason"])
    selected = next((p for p in info["profiles"] if p["id"] == settings.profile), None)
    if selected is None:
        raise HTTPException(
            422, "Lens profile is missing or unavailable; select a profile or reset lens"
        )
    for operation in ("distortion", "tca", "vignetting"):
        if getattr(settings, operation) and not selected[operation]:
            raise HTTPException(
                422, f"Lens profile has no {operation} calibration for this capture"
            )
    return camera, profiles[settings.profile], metadata(folder, record)


def lens_profiles(folder, record):
    return profile_context(folder, record)[0]
