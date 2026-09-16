"""One disposable decoded-source cache entry per app storage directory.

Only float32 upright linear RGB decoded from an *original* is cached, so the
bound is the existing 50-million-pixel decode ceiling times 3 channels times 4
bytes plus a small NPY header. Derived masters already have a read-only float32
mapping on disk and are never duplicated here. Cache failure is always
recoverable: callers fall back to a plain decode and never see wrong pixels, and
nothing outside the private cache directory is ever written.
"""

import json
import logging
import os
import shutil
import threading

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
MAX_PAYLOAD_BYTES = MAX_PIXELS * 3 * 4 + 4096
VERSION = "inspection-source-v1"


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
        # A previous process may have died mid-publication: never trust partial
        # temporaries, and never keep a payload we cannot re-validate.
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

    def discard(self, *, remove=False):
        """Close mappings before eviction, then optionally clear the payload."""
        self._close()
        if remove:
            try:
                shutil.rmtree(self.directory, ignore_errors=True)
            except OSError:  # pragma: no cover - rmtree already ignores errors
                pass

    def _clear_temporaries(self):
        for name in (SOURCE_TEMP, DESCRIPTOR_TEMP):
            try:
                (self.directory / name).unlink(missing_ok=True)
            except OSError:
                pass

    def _descriptor(self, image_id, stat, shape):
        return {
            "version": VERSION,
            "image_id": image_id,
            "stat": stat,
            "shape": list(shape),
            "dtype": "float32",
            "bytes": None,
        }

    def _payload_identity(self):
        try:
            info = (self.directory / SOURCE).stat()
        except OSError:
            return None
        # Persist this identity in the descriptor too: reopening an altered file
        # must not bless new pixels merely because its shape and size match.
        # ctime catches in-place writes even if a tool restores the old mtime.
        # This is local corruption detection, not protection against a writer
        # able to forge both the cache descriptor and payload.
        return [info.st_size, info.st_mtime_ns, info.st_ino, info.st_dev, info.st_ctime_ns]

    def _load_published(self, expected):
        payload = self.directory / SOURCE
        identity = self._payload_identity()
        if identity is None or identity != expected.get("payload_stat"):
            return None
        # Exact size, not just a ceiling: a truncated payload would otherwise be
        # mapped past end-of-file and fault (SIGBUS) on first pixel access.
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

    def _publish(self, linear, expected):
        self.directory.mkdir(parents=True, exist_ok=True)
        # The old mapping is already closed. Evict before writing any new
        # payload bytes: atomic replacement alone would require two payloads'
        # worth of disk space. If eviction fails, fall back without writing.
        (self.directory / DESCRIPTOR).unlink(missing_ok=True)
        (self.directory / SOURCE).unlink(missing_ok=True)
        self._clear_temporaries()
        payload_temp = self.directory / SOURCE_TEMP
        descriptor_temp = self.directory / DESCRIPTOR_TEMP
        try:
            # Publish the payload before its descriptor: a descriptor is only
            # ever visible once the pixels it describes are complete on disk.
            with payload_temp.open("wb") as stream:
                np.save(stream, linear, allow_pickle=False)
                stream.flush()
                os.fsync(stream.fileno())
            expected["bytes"] = payload_temp.stat().st_size
            os.replace(payload_temp, self.directory / SOURCE)
            expected["payload_stat"] = self._payload_identity()
            with descriptor_temp.open("w", encoding="utf-8") as stream:
                json.dump(expected, stream, allow_nan=False)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(descriptor_temp, self.directory / DESCRIPTOR)
            sync_directory(self.directory)
        finally:
            self._clear_temporaries()

    def load(self, image_id, path, is_raw):
        """Return upright linear float32 RGB, using or refreshing the entry."""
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
                and self._payload_identity() == self.payload_identity
            ):
                # An external truncation/replacement of the payload would make
                # the live mapping fault, so revalidate it before every reuse.
                return self.mapping
            self.discard()
            stored = self._read_descriptor(image_id, stat)
            published = self._load_published(stored) if stored is not None else None
            if published is not None:
                self.mapping, self.key = published, stored
                return published
            # Never stamp pixels with a stat taken only *after* decoding. An
            # external replacement during native work makes those pixels stale.
            # Retry once, then return a retryable conflict rather than caching or
            # serving a result whose source identity cannot be established.
            for _ in range(2):
                stat = source_identity(path)
                linear = decode(path, is_raw)
                if source_identity(path) == stat:
                    break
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
                self._publish(linear, entry)
            except OSError as exc:
                # Cache failure must never block inspection or corrupt anything.
                logger.warning("Inspection source cache unavailable (%s)", type(exc).__name__)
                return linear
            mapped = self._load_published(entry)
            if mapped is None:  # pragma: no cover - concurrent external damage
                return linear
            self.mapping, self.key = mapped, entry
            return mapped

    def _read_descriptor(self, image_id, stat):
        try:
            stored = json.loads((self.directory / DESCRIPTOR).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if (
            isinstance(stored, dict)
            and stored.get("version") == VERSION
            and stored.get("image_id") == image_id
            and stored.get("stat") == stat
            and isinstance(stored.get("shape"), list)
            and stored.get("dtype") == "float32"
            and isinstance(stored.get("bytes"), int)
        ):
            return stored
        return None
