"""Two decoded-original disk slots sharing one payload/staging budget.

Only float32 upright linear RGB decoded from an *original* is cached. Derived
masters already have a read-only float32 mapping and are never duplicated here.
Only one cache mapping stays open; callers must finish using it before load or
discard. Cache failure falls back to decoded pixels, never another photo's data.

Every reuse hashes the entire payload, including active mappings. Publication
compares the file against the intended NPY header/pixels, not a digest first
learned from possibly damaged disk bytes. These are disposable-cache integrity
checks, separate from original-source validation: no authentication is provided
against an actor rewriting both descriptor and payload. A held read-only fd
prevents hash/map pathname substitution; pre/post fstat and pathname checks
reject observed races, not concurrent same-inode writes after/during validation.
There is no filesystem snapshot/atomicity guarantee. Callers must not mutate
cache files or retain mapped views across load/discard.
"""

import hashlib
import json
import logging
import os
import shutil
import stat as stat_module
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
VERSION = "inspection-source-v2"
HASH_CHUNK_BYTES = 1024 * 1024
MAX_DESCRIPTOR_BYTES = 4096


def source_identity(path):
    """Stat identity that changes whenever the decoded original could differ."""
    info = path.stat()
    return [info.st_size, info.st_mtime_ns, info.st_ino, info.st_dev, info.st_ctime_ns]


def payload_digest(stream, size):
    """Hash the entire NPY in bounded reads; never allocate a pixel-sized copy."""
    digest = hashlib.sha256()
    stream.seek(0)
    remaining = size
    while remaining:
        block = stream.read(min(HASH_CHUNK_BYTES, remaining))
        if not block:
            raise OSError("Incomplete cache payload")
        digest.update(block)
        remaining -= len(block)
    if stream.read(1):
        raise OSError("Oversized cache payload")
    return digest.hexdigest()


def array_digest(linear, header):
    """Digest the intended NPY serialization without copying the full array."""
    digest = hashlib.sha256(header.getbuffer())
    order = "F" if linear.flags.f_contiguous and not linear.flags.c_contiguous else "C"
    with np.nditer(linear, flags=["external_loop", "buffered", "zerosize_ok"],
                   order=order, buffersize=HASH_CHUNK_BYTES // linear.itemsize) as chunks:
        for chunk in chunks:
            # Noncontiguous inputs need at most one bounded iterator buffer.
            digest.update(chunk.tobytes())
    return digest.hexdigest()


class SourceCache:
    """Serialize all access; only the detail endpoint's single slot uses it."""

    def __init__(self, storage):
        self.storage = storage
        self.directory = storage / DIRECTORY
        self.lock = threading.Lock()
        self.mapping = None
        self.payload_stream = None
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
        if self.payload_stream is not None:
            self.payload_stream.close()
        self.mapping = None
        self.payload_stream = None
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

    def _open_payload(self, slot):
        # Hold the same read-only inode through hashing, header read and mmap.
        # O_NONBLOCK lets a substituted FIFO fail the regular-file check safely.
        if self.directory.is_symlink():
            raise OSError("Cache directory is a symlink")
        fd = os.open(self.directory / SLOTS[slot][0],
                     os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            if not stat_module.S_ISREG(os.fstat(fd).st_mode):
                raise OSError("Cache payload is not a regular file")
            return os.fdopen(fd, "rb")
        except BaseException:
            os.close(fd)
            raise

    def _stream_identity(self, stream):
        info = os.fstat(stream.fileno())
        return [info.st_size, info.st_mtime_ns, info.st_ino, info.st_dev, info.st_ctime_ns]

    def _payload_matches(self, stream, slot, expected):
        identity = self._stream_identity(stream)
        return (
            identity == expected.get("payload_stat")
            and 0 < identity[0] <= MAX_PAYLOAD_BYTES
            and identity[0] == expected.get("bytes")
            and self._payload_identity(slot) == identity
            and payload_digest(stream, identity[0]) == expected.get("sha256")
            and self._stream_identity(stream) == identity
            and self._payload_identity(slot) == identity
        )

    def _load_published(self, slot, expected):
        stream, array = None, None
        try:
            stream = self._open_payload(slot)
            if not self._payload_matches(stream, slot, expected):
                return None
            stream.seek(0)
            prefix = stream.read(10)
            if len(prefix) != 10 or prefix[:8] != b"\x93NUMPY\x01\x00":
                return None
            header_size = int.from_bytes(prefix[8:], "little")
            if not 0 < header_size <= MAX_DESCRIPTOR_BYTES:
                return None
            # NumPy checks max_header_size only AFTER reading the header. Bound
            # the declared length first, and accept only our written NPY v1.0.
            header = BytesIO(prefix[8:] + stream.read(header_size))
            shape, fortran, dtype = np.lib.format.read_array_header_1_0(header)
            if dtype != np.float32 or list(shape) != expected["shape"]:
                return None
            offset = stream.tell()
            if offset + shape[0] * shape[1] * shape[2] * 4 != expected["bytes"]:
                return None
            array = np.memmap(stream, dtype=dtype, mode="r", offset=offset,
                              shape=shape, order="F" if fortran else "C")
            if (self._stream_identity(stream) != expected["payload_stat"]
                    or self._payload_identity(slot) != expected["payload_stat"]):
                return None
            self.payload_identity = expected["payload_stat"]
            self.payload_stream = stream
            return array
        except (OSError, ValueError, EOFError):
            return None
        finally:
            if stream is not self.payload_stream:
                if array is not None:
                    array._mmap.close()
                if stream is not None:
                    stream.close()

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
        expected["sha256"] = array_digest(linear, header)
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
            with self._open_payload(slot) as stream:
                expected["payload_stat"] = self._stream_identity(stream)
                if not self._payload_matches(stream, slot, expected):
                    raise OSError("Cache write failed integrity validation")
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
                and self.payload_stream is not None
                and self._read_descriptor(self.slot) == self.key
                and self._payload_identity(self.slot) == self.payload_identity
            ):
                # Stat identity alone cannot detect same-identity byte damage.
                try:
                    if self._payload_matches(self.payload_stream, self.slot, self.key):
                        return self.mapping
                except OSError:
                    pass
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
                self._close()  # Preserve LRU accounting, not active-map state.
                logger.warning("Inspection source cache unavailable (%s)", type(exc).__name__)
                return linear
            mapped = self._load_published(slot, entry)
            if mapped is None:
                self._close()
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
            and len(stored["image_id"]) <= 128
            and all(isinstance(stored.get(key), list)
                    and len(stored[key]) == 5
                    and all(type(value) is int for value in stored[key])
                    for key in ("stat", "payload_stat"))
            and isinstance(stored.get("shape"), list)
            and len(stored["shape"]) == 3
            and all(type(value) is int and 0 < value <= MAX_PIXELS
                    for value in stored["shape"])
            and stored["shape"][2] == 3
            and stored["shape"][0] * stored["shape"][1] <= MAX_PIXELS
            and stored.get("dtype") == "float32"
            and type(stored.get("bytes")) is int
            and 0 < stored["bytes"] <= MAX_PAYLOAD_BYTES
            and stored["payload_stat"][0] == stored["bytes"]
            and isinstance(stored.get("sha256"), str)
            and len(stored["sha256"]) == 64
            and all(char in "0123456789abcdef" for char in stored["sha256"])
        ):
            return stored
        return None
