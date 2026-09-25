import json
import os
import threading

# Fixed stripes bound synchronization state regardless of catalog size. Only
# publication/deletion takes these locks, never rendering or heavy stacking.
_IMAGE_LOCKS = tuple(threading.Lock() for _ in range(64))


def record_token(record):
    """Legacy tokens are derived, never persisted by a read."""
    token = record.get("record_token")
    if token is None:
        token = (record.get("source") or {}).get("generation")
    return record["id"] if token is None else token


def check_record_token(record, expected):
    # None is omitted legacy behavior; an explicitly empty guard is not omitted.
    if expected is not None and expected != record_token(record):
        from fastapi import HTTPException

        raise HTTPException(
            409,
            {
                "code": "record_changed",
                "message": "The photograph was replaced; preserve your draft and select the current record",
            },
            headers={"Cache-Control": "no-store"},
        )


def image_lock(folder):
    return _IMAGE_LOCKS[hash(folder) % len(_IMAGE_LOCKS)]


def lexists(path):
    """Only ENOENT means absent; offline/unreadable is an error, not emptiness."""
    try:
        os.lstat(path)
    except FileNotFoundError:
        return False
    return True


def master_library_bytes(storage):
    """Caller holds HEAVY_LOCK. Include even partial/invalid trash operations.

    Accounting reads file sizes, not manifests: a purge may already have removed
    metadata while retaining the expensive master. Never follow private links.
    """
    import stat

    def real_dir(path):
        if not stat.S_ISDIR(path.lstat().st_mode):
            raise OSError("Unsafe master accounting directory")

    def size(folder):
        path = folder / "master.tif"
        try:
            info = path.lstat()
        except FileNotFoundError:
            return 0
        if not stat.S_ISREG(info.st_mode):
            raise OSError("Unsafe master accounting file")
        return info.st_size

    total = 0
    for folder in storage.iterdir():
        if folder.name.startswith("."):
            continue
        # Loose regular files are not managed image directories. Preserve the
        # previous */master.tif accounting behavior without following symlinks.
        if stat.S_ISREG(folder.lstat().st_mode):
            continue
        real_dir(folder)
        total += size(folder)
    root = storage / ".trash"
    if lexists(root):
        real_dir(root)
        for operation in root.iterdir():
            real_dir(operation)
            payload = operation / "record"
            if lexists(payload):
                real_dir(payload)
                total += size(payload)
    return total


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
