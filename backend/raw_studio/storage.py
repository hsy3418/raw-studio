import json
import os
import threading

# Fixed stripes bound synchronization state regardless of catalog size. Only
# publication/deletion takes these locks, never rendering or heavy stacking.
_IMAGE_LOCKS = tuple(threading.Lock() for _ in range(64))


def image_lock(folder):
    return _IMAGE_LOCKS[hash(folder) % len(_IMAGE_LOCKS)]


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save_record(folder, record):
    temporary = folder / "metadata.tmp"
    try:
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(record, stream, allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, folder / "metadata.json")
        sync_directory(folder)
    finally:
        temporary.unlink(missing_ok=True)


def load_record(folder, *, hydrate_adjustments=True):
    from .models import Adjustments, Review

    record = json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
    # Hydrate legacy metadata in memory; reads must not rewrite published files.
    # Review writes preserve even the original legacy adjustment representation.
    if hydrate_adjustments:
        record["adjustments"] = Adjustments(**record["adjustments"]).model_dump()
    record["review"] = Review.model_validate(record.get("review", {})).model_dump()
    return record
