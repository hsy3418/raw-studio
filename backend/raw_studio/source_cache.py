"""Two decoded-original disk slots sharing one payload/staging budget.

Only float32 upright linear RGB decoded from an *original* is cached. Derived
masters already have a read-only float32 mapping and are never duplicated here.
Only one cache mapping stays open; callers must finish using it before load or
discard. Cache failure falls back to decoded pixels, never another photo's data.
"""

import json
import logging
import os
import shutil
import threading
from io import BytesIO

import numpy as np
from fastapi import HTTPException

from .imaging import MAX_PIXELS, decode
from .storage import sync_directory

logger = logging.getLogger(__name__)

DIRECTORY = ".inspection-cache"
SOURCE = "source.npy"
# Deliberately not metadata.json: catalog scanning globs */metadata.json.
DESCRIPTOR = "cache.json"
SOURCE_TEMP = "source.tmp.npy"
DESCRIPTOR_TEMP = "cache.tmp.json"
SLOTS = ((SOURCE, DESCRIPTOR), ("source-2.npy", "cache-2.json"))
MAX_PAYLOAD_BYTES = MAX_PIXELS * 3 * 4 + 4096
VERSION = "inspection-source-v1"
MAX_DESCRIPTOR_BYTES = 4096


def source_identity(path):
    """Stat identity that changes whenever the decoded original could differ."""
    info = path.stat()
    return [info.st_size, info.st_mtime_ns, info.st_ino, info.st_dev, info.st_ctime_ns]


class SourceCache:
    """Serialize all access; only the detail endpoint's single slot uses it."""

    def __init__(self, storage):
        self.storage = storage
        self.directory = storage / DIRECTORY
        self.lock = threading.Lock()
        self.mapping = None
        self.key = None
        self.payload_identity = None
        self.slot = None
        self.lru = list(range(len(SLOTS)))  # Fixed slots, least recently used first.
        # A previous process may have died mid-publication: never trust it.
        self.discard(remove=True)

    def _close(self):
        mapping = getattr(self.mapping, "_mmap", None)
        if mapping is not None:
            try:
                mapping.close()
            except (BufferError, ValueError):  # pragma: no cover - platform dependent
                pass
        self.mapping = None
        self.key = None
        self.payload_identity = None
        self.slot = None

    def discard(self, *, remove=False):
        """Close the active mapping; optionally remove both disk entries."""
        self._close()
        if remove:
            self.lru = list(range(len(SLOTS)))
            try:
                shutil.rmtree(self.directory, ignore_errors=True)
            except OSError:  # pragma: no cover - rmtree already ignores errors
                pass

    def _clear_temporaries(self, *, strict=False):
        for name in (SOURCE_TEMP, DESCRIPTOR_TEMP):
            try:
                (self.directory / name).unlink(missing_ok=True)
            except OSError:
                if strict:
                    raise

    def _descriptor(self, image_id, stat, shape):
        return {
            "version": VERSION,
            "image_id": image_id,
            "stat": stat,
            "shape": list(shape),
            "dtype": "float32",
            "bytes": None,
        }

    def _payload_identity(self, slot):
        if self.directory.is_symlink():
            return None
        try:
            return source_identity(self.directory / SLOTS[slot][0])
        except OSError:
            return None
        # ctime detects in-place writes even if old mtime is restored. This is
        # corruption detection, not protection against forging both files.

    def _load_published(self, slot, expected):
        payload = self.directory / SLOTS[slot][0]
        identity = self._payload_identity(slot)
        if identity is None or identity != expected.get("payload_stat"):
            return None
        # Exact size: mapping a truncated payload could fault with SIGBUS.
        if identity[0] > MAX_PAYLOAD_BYTES or identity[0] != expected.get("bytes"):
            return None
        try:
            array = np.load(payload, mmap_mode="r", allow_pickle=False)
        except (OSError, ValueError, EOFError):
            return None
        if array.dtype != np.float32 or array.ndim != 3 or list(array.shape) != expected["shape"]:
            mapping = getattr(array, "_mmap", None)
            if mapping is not None:
                mapping.close()
            return None
        self.payload_identity = identity
        return array

    def _touch(self, slot):
        self.lru.remove(slot)
        self.lru.append(slot)
        self.slot = slot

    def _evict(self, slot):
        # All publication occurs with the active mapping already closed.
        for name in reversed(SLOTS[slot]):
            (self.directory / name).unlink(missing_ok=True)

    def _publish(self, linear, expected):
        # IDs are normally UUIDs. Bound descriptor serialization even for direct
        # callers with nonstandard IDs; uncached pixels remain valid.
        if len(expected["image_id"]) > 128:
            raise OSError("Cache identifier exceeds descriptor budget")
        if self.directory.is_symlink():
            raise OSError("Cache directory is a symlink")
        self.directory.mkdir(exist_ok=True)
        self._clear_temporaries(strict=True)
        # Measure just the NPY header, never serialize/copy a second pixel array.
        header = BytesIO()
        np.lib.format.write_array_header_1_0(
            header, np.lib.format.header_data_from_array_1_0(linear)
        )
        required = linear.nbytes + header.tell()
        if required > MAX_PAYLOAD_BYTES:
            raise OSError("Decoded payload exceeds cache budget")
        # Replace an invalid/changed version of this source in its own slot.
        for slot in range(len(SLOTS)):
            stored = self._read_descriptor(slot)
            if stored is None or stored["image_id"] == expected["image_id"]:
                self._evict(slot)
        free = [slot for slot in range(len(SLOTS))
                if not (self.directory / SLOTS[slot][0]).exists()]
        slot = free[0] if free else self.lru[0]
        self._evict(slot)

        def used():
            return sum(path.stat().st_size for path in self.directory.glob("*.npy"))

        # Evict BEFORE np.save, including header and any remaining staging bytes
        # in the shared budget. Large pairs naturally fall back to one entry.
        for victim in list(self.lru):
            if used() + required <= MAX_PAYLOAD_BYTES:
                break
            self._evict(victim)
        if used() + required > MAX_PAYLOAD_BYTES:
            raise OSError("Cache payload budget unavailable")
        payload_temp = self.directory / SOURCE_TEMP
        descriptor_temp = self.directory / DESCRIPTOR_TEMP
        try:
            with payload_temp.open("xb") as stream:
                np.save(stream, linear, allow_pickle=False)
                stream.flush()
                os.fsync(stream.fileno())
            expected["bytes"] = payload_temp.stat().st_size
            os.replace(payload_temp, self.directory / SLOTS[slot][0])
            expected["payload_stat"] = self._payload_identity(slot)
            descriptor = json.dumps(expected, allow_nan=False)
            if len(descriptor) > MAX_DESCRIPTOR_BYTES:  # JSON is ASCII-escaped.
                raise OSError("Cache descriptor exceeds budget")
            with descriptor_temp.open("x", encoding="utf-8") as stream:
                stream.write(descriptor)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(descriptor_temp, self.directory / SLOTS[slot][1])
            # Rename committed the entry even if directory fsync later fails.
            self._touch(slot)
            sync_directory(self.directory)
        finally:
            self._clear_temporaries()
        return slot

    def load(self, image_id, path, is_raw):
        """Return upright linear float32 RGB, using or refreshing an LRU slot."""
        with self.lock:
            try:
                stat = source_identity(path)
            except OSError:
                # Missing/unreadable original: let the ordinary decode report it.
                self.discard(remove=True)
                return decode(path, is_raw)
            if (
                self.mapping is not None
                and self.key is not None
                and (self.key["image_id"], self.key["stat"]) == (image_id, stat)
                and self.payload_identity is not None
                and self._payload_identity(self.slot) == self.payload_identity
            ):
                # Reject external truncation/replacement before touching pixels.
                return self.mapping
            self.discard()
            for slot in range(len(SLOTS)):
                stored = self._read_descriptor(slot)
                if stored is None or (stored["image_id"], stored["stat"]) != (image_id, stat):
                    continue
                published = self._load_published(slot, stored)
                if published is not None:
                    self.mapping, self.key = published, stored
                    self._touch(slot)
                    return published
            # Never stamp pixels with a stat taken only after decoding. Retry
            # source replacement once; sustained changes are a retryable conflict.
            for _ in range(2):
                stat = source_identity(path)
                linear = decode(path, is_raw)
                if source_identity(path) == stat:
                    break
                linear = None  # Release the full rejected decode before retry.
                self.discard(remove=True)
            else:
                raise HTTPException(
                    409, "Original image changed during decoding; retry shortly",
                    headers={"Cache-Control": "no-store", "Retry-After": "1"},
                )
            if linear.dtype != np.float32:  # pragma: no cover - decode contract
                linear = linear.astype(np.float32)
            entry = self._descriptor(image_id, stat, linear.shape)
            if linear.nbytes > MAX_PAYLOAD_BYTES:  # pragma: no cover - decode ceiling
                self.discard(remove=True)
                return linear
            try:
                slot = self._publish(linear, entry)
            except OSError as exc:
                logger.warning("Inspection source cache unavailable (%s)", type(exc).__name__)
                return linear
            mapped = self._load_published(slot, entry)
            if mapped is None:  # pragma: no cover - concurrent external damage
                return linear
            self.mapping, self.key = mapped, entry
            return mapped

    def _read_descriptor(self, slot):
        if self.directory.is_symlink():
            return None
        try:
            with (self.directory / SLOTS[slot][1]).open("r", encoding="utf-8") as stream:
                text = stream.read(MAX_DESCRIPTOR_BYTES + 1)
            if len(text.encode("utf-8")) > MAX_DESCRIPTOR_BYTES:
                return None
            stored = json.loads(text)
        except (OSError, ValueError, RecursionError):
            return None
        if (
            isinstance(stored, dict)
            and stored.get("version") == VERSION
            and isinstance(stored.get("image_id"), str)
            and isinstance(stored.get("stat"), list)
            and isinstance(stored.get("shape"), list)
            and stored.get("dtype") == "float32"
            and isinstance(stored.get("bytes"), int)
        ):
            return stored
        return None
