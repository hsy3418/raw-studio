"""Small unedited browsing derivatives, independent from Catalog/Develop."""

import os
import threading
from collections import OrderedDict
from pathlib import Path

from fastapi import HTTPException

from . import preview_process
from .sources import (
    MAX_SOURCE_BYTES,
    RAW_EXTENSIONS,
    DescriptorSource,
    changed_source,
    filesystem_failure,
    linked_file,
    stat_identity,
)

MAX_PREVIEW_PIXELS = 50_000_000
MAX_EMBEDDED_BYTES = 16 * 1024 * 1024
MAX_JPEG_BYTES = 256 * 1024
MAX_ORIENTATION_ENTRIES = 256


def check_preview_size(width, height):
    if width <= 0 or height <= 0 or width * height > MAX_PREVIEW_PIXELS:
        raise HTTPException(413, "Preview exceeds the pixel limit")


def source_orientation(source, fallback):
    """Read only classic TIFF IFD0 Orientation, never general EXIF payloads.

    Non-TIFF (including other RAW headers), BigTIFF, malformed/absent tags and
    over-budget directories use LibRaw's flip. Source I/O/changes are failures,
    not missing metadata. The enclosing linked_file also hashes/rewalks before
    publication; these local checks cover early returns and size races.
    """
    try:
        with source.open("rb") as stream:
            before = os.fstat(stream.fileno())
            if before.st_size > MAX_SOURCE_BYTES:
                raise HTTPException(413, "Source exceeds the byte limit")
            value = ifd0_orientation(stream, before.st_size, fallback)
            after = os.fstat(stream.fileno())
            if after.st_size > MAX_SOURCE_BYTES:
                raise HTTPException(413, "Source exceeds the byte limit")
            if stat_identity(before) != stat_identity(after):
                raise changed_source()
            return value
    except OSError as exc:
        raise filesystem_failure(exc) from exc


def ifd0_orientation(stream, size, fallback):
    # At most 8 + 2 + 256*12 = 3082 bytes / 258 reads, each <=12 bytes.
    # Validate extents before seeking/reading; never use tag counts as read sizes.
    if size < 8:
        return fallback
    header = stream.read(8)
    if header[:4] not in {b"II*\x00", b"MM\x00*"} or len(header) != 8:
        return fallback
    endian = "little" if header[:2] == b"II" else "big"
    offset = int.from_bytes(header[4:8], endian)
    if not 8 <= offset <= size - 2:
        return fallback
    stream.seek(offset)
    count_bytes = stream.read(2)
    if len(count_bytes) != 2:
        return fallback
    count = int.from_bytes(count_bytes, endian)
    if count > MAX_ORIENTATION_ENTRIES or offset + 2 + count * 12 > size:
        return fallback
    for _ in range(count):
        entry = stream.read(12)
        if len(entry) != 12:
            return fallback
        if int.from_bytes(entry[:2], endian) != 274:
            continue
        # Only SHORT count=1 is inline and unambiguous; do not chase offsets.
        if int.from_bytes(entry[2:4], endian) != 3 or int.from_bytes(entry[4:8], endian) != 1:
            return fallback
        value = int.from_bytes(entry[8:10], endian)
        return value if 1 <= value <= 8 else fallback
    # Do not even read the next-IFD pointer, SubIFDs, EXIF or MakerNote offsets.
    return fallback


def render_browsing_preview(source, relative):
    """Send only the held source FD to the isolated decoder, never a user path."""
    extension = Path(relative).suffix.lower()
    formats = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".tif": "TIFF",
               ".tiff": "TIFF", ".webp": "WEBP"}
    format_name = "RAW" if extension in RAW_EXTENSIONS else formats.get(extension)
    if format_name is None:
        raise HTTPException(415, "Unsupported file extension")
    if isinstance(source, DescriptorSource):
        return preview_process.run_preview(source.fd, format_name)
    # Direct callers/tests also hold a read-only descriptor for the entire call.
    try:
        with source.open("rb") as held:
            return preview_process.run_preview(held.fileno(), format_name)
    except OSError as exc:
        raise filesystem_failure(exc) from exc


class BrowsingPreviewCache:
    """Session-only immutable JPEG LRU; no disk staging or catalog metadata.

    Publication and eviction share one short lock. Reference-counted key locks
    live only for active workers (the route admits at most two), not cached keys.
    Source validation includes both full hashes
    and the final no-follow rewalk even on hits. Evicted hits are never republished.
    """

    def __init__(self, storage, *, max_entries=256, max_bytes=64 * 1024 * 1024):
        self.storage = storage
        self.max_entries = min(max_entries, 256)
        self.max_bytes = min(max_bytes, 64 * 1024 * 1024)
        self.entries = OrderedDict()
        self.inflight = {}
        self.byte_count = 0
        self.lock = threading.Lock()
        self.key_locks = {}

    def discard(self, folder_id, relative):
        with self.lock:
            key = (str(folder_id), relative)
            self._remove(key)
            self.inflight.pop(key, None)

    def _remove(self, key):
        old = self.entries.pop(key, None)
        if old is not None:
            self.byte_count -= len(old[1])

    def _trim(self):
        while self.entries and (
            len(self.entries) > self.max_entries or self.byte_count > self.max_bytes
        ):
            self._remove(next(iter(self.entries)))

    def get(self, folder_id, relative):
        key = (str(folder_id), relative)
        with self.lock:
            key_lock, users = self.key_locks.get(key, (threading.Lock(), 0))
            self.key_locks[key] = (key_lock, users + 1)
        try:
            with key_lock:
                token = object()
                with self.lock:
                    self.inflight[key] = token
                try:
                    return self._get(key, token)
                finally:
                    with self.lock:
                        if self.inflight.get(key) is token:
                            del self.inflight[key]
        finally:
            with self.lock:
                _, users = self.key_locks[key]
                if users == 1:
                    del self.key_locks[key]
                else:
                    self.key_locks[key] = (key_lock, users - 1)

    def _get(self, key, token):
        source = {"kind": "linked", "folder_id": key[0], "relative_path": key[1]}
        entered = False
        with self.lock:
            self._trim()
            cached = self.entries.get(key)
        hit = False
        try:
            with linked_file(self.storage, source) as (path, fingerprint):
                entered = True
                identity = ("browse-v1", fingerprint["sha256"])
                hit = cached is not None and cached[0] == identity
                if hit:
                    content = cached[1]
                else:
                    with self.lock:
                        self._remove(key)
                    content = render_browsing_preview(path, key[1])
        except HTTPException as exc:
            with self.lock:
                # Only an unavailable source at admission allows a cached result.
                # Disconnection during work, changed bytes, unsafe paths, decode
                # failures, and oversized files can never become offline success.
                current = self.entries.get(key)
                if (
                    not entered
                    and exc.status_code == 409
                    and exc.detail == "Folder disconnected or unavailable"
                    and current is not None
                ):
                    self.entries.move_to_end(key)
                    return current[1], "offline"
                self._remove(key)
            raise
        with self.lock:
            if self.inflight.get(key) is not token:
                raise HTTPException(
                    503, "Preview generation changed; retry shortly", headers={"Retry-After": "1"}
                )
            if hit:
                if self.entries.get(key) is cached:
                    self.entries.move_to_end(key)
            elif len(content) <= min(self.max_bytes, MAX_JPEG_BYTES) and self.max_entries > 0:
                self.entries[key] = (identity, content)
                self.byte_count += len(content)
            self._trim()
        return content, "online"
