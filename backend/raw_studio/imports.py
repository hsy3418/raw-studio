"""Exact-byte import matching, serialized by the caller's HEAVY_LOCK.

Scope: published canonical-UUID original records (including legacy imports),
plus currently validated registered links. Derived stack masters and unpublished
scratch are not candidates. Select the lowest matching UUID deterministically.
No persistent index/cache/backfill: hash current managed bytes after size filtering,
without rewriting metadata/edits or trusting a stale managed fingerprint.

Per request: at most 8192 root entries, 4096 UUID directories (including incoming
scratch), 256 KiB per JSON document, 16 MiB aggregate JSON, and 512 MiB candidate
hash I/O in <=1 MiB chunks. Linked hits require two hashes and no-follow rewalks;
unavailable/changed links are ineligible, not duplicate hits. Corrupt managed
candidates, unsafe paths, I/O failures or exhausted budgets fail explicitly.
These are single-process work/byte bounds, not filesystem-wide atomicity or a
wall-clock deadline for a stalled filesystem. No visual/similarity matching.
"""
import errno
import hashlib
import json
import os
import stat
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException

from .models import Adjustments, Review
from .sources import directory_handle, relative_parts, stat_identity
from .storage import image_lock

MAX_METADATA_BYTES = 256 * 1024
MAX_ENTRIES = 8192
MAX_CANDIDATES = 4096
MAX_TOTAL_METADATA = 16 * 1024 * 1024
MAX_HASH_BYTES = 512 * 1024 * 1024


class Budget:
    def __init__(self):
        self.remaining = {"metadata": MAX_TOTAL_METADATA, "hash": MAX_HASH_BYTES}

    def spend(self, kind, count):
        self.remaining[kind] -= count
        if self.remaining[kind] < 0:
            raise incomplete()


def same_directory(a, b):
    return stat.S_ISDIR(b.st_mode) and (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)


@contextmanager
def candidate_directory(storage, root, name):
    parent = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
    try:
        identity = os.fstat(parent)
        yield parent
        with directory_handle(storage.absolute()) as current_root:
            current = os.stat(name, dir_fd=current_root, follow_symlinks=False)
            if not same_directory(identity, current):
                raise incomplete()
    finally:
        os.close(parent)


def incomplete():
    return HTTPException(
        503,
        "Duplicate check could not safely finish; repair the catalog or explicitly import another copy",
        headers={"X-Import-Outcome": "check-incomplete"},
    )


def storage_changed():
    return HTTPException(503, "Import storage changed; outcome uncertain")


class UnpublishedMetadata(Exception):
    """Only an absent metadata entry at the initial open is unpublished."""


@contextmanager
def regular_file(parent, name, *, missing_metadata=False):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    except FileNotFoundError as exc:
        if missing_metadata:
            raise UnpublishedMetadata from exc
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise storage_changed()
        identity = stat_identity(info)
        yield fd, info
        if stat_identity(os.fstat(fd)) != identity or stat_identity(
            os.stat(name, dir_fd=parent, follow_symlinks=False)
        ) != identity:
            raise storage_changed()
    finally:
        os.close(fd)


def read_metadata(parent, budget, name="metadata.json", *, missing_metadata=False):
    with regular_file(parent, name, missing_metadata=missing_metadata) as (fd, info):
        if info.st_size > MAX_METADATA_BYTES:
            raise incomplete()
        budget.spend("metadata", info.st_size + 1)
        raw = os.pread(fd, info.st_size + 1, 0)
        if len(raw) != info.st_size:
            raise incomplete()
        return json.loads(raw)


def hash_source(fd, size, budget):
    budget.spend("hash", size)
    digest = hashlib.sha256()
    offset = 0
    while offset < size:
        chunk = os.pread(fd, min(1024 * 1024, size - offset), offset)
        if not chunk:
            raise incomplete()
        offset += len(chunk)
        digest.update(chunk)
    return digest.hexdigest()


def linked_matches(storage, source, size, fingerprint, budget):
    # Fingerprint filters candidates only; it is never sufficient for a hit.
    stored = source.get("fingerprint", {})
    if not isinstance(stored, dict):
        raise incomplete()
    expected = stored.get("sha256")
    if expected is not None and expected != fingerprint:
        return False
    parts = relative_parts(source["relative_path"])
    # Read registered roots through bounded, no-follow descriptors too. Do not
    # introduce a new arbitrary-path API or unbounded roots.json read here.
    with directory_handle(storage.absolute(), ".folders") as registry:
        roots = read_metadata(registry, budget, "roots.json")
    root = next((r for r in roots if r["id"] == source["folder_id"]), None)
    if root is None:
        return False  # no longer registered; cannot use this linked record
    if not Path(root["path"]).is_absolute():
        raise incomplete()
    try:
        with (
            directory_handle(root["path"], "/".join(parts[:-1])) as parent,
            regular_file(parent, parts[-1]) as (fd, info),
        ):
            if info.st_size != size:
                return False
            identity = stat_identity(info)
            if hash_source(fd, size, budget) != fingerprint:
                return False
            # Same validation boundaries as linked rendering: pre/posthash
            # and a final no-follow rewalk, including registered ancestors.
            if hash_source(fd, size, budget) != fingerprint:
                return False
            with directory_handle(root["path"], "/".join(parts[:-1])) as current:
                if stat_identity(os.stat(parts[-1], dir_fd=current, follow_symlinks=False)) != identity:
                    return False
        return True
    except OSError as exc:
        if exc.errno in {errno.ENOENT, errno.ENODEV, errno.ENXIO, errno.EACCES,
                         errno.EPERM, errno.ESTALE, errno.ELOOP, errno.ENOTDIR}:
            return False
        raise
    except HTTPException as exc:
        if exc.status_code in {400, 409}:
            return False
        raise


class ImportStage:
    """Private, single-writer scratch; unknown ownership never permits deletion.

    mkdir supplies no creation FD. Candidate/descriptor/rewalk checks assume
    exclusively app-managed storage and trusted ancestors, not atomic creator
    proof against arbitrary same-UID writers. File unlink checks have the same
    namespace bound; this is not a general hostile-filesystem transaction.
    """
    def __init__(self, storage, root, name):
        self.storage, self.root, self.name = storage, root, name
        self.fd = None
        self.identity = None
        self.published = False
        self.file_ids = {}

    @contextmanager
    def create_file(self, name):
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o600, dir_fd=self.fd)
        try:
            self.file_ids[name] = None
            info = os.fstat(fd)
            self.file_ids[name] = (info.st_dev, info.st_ino)
            # Even a partial fdopen constructor cannot own/close this raw FD.
            with os.fdopen(fd, "wb", closefd=False) as stream:
                yield stream
        finally:
            os.close(fd)

    def save_record(self, record):
        with self.create_file("metadata.tmp") as stream:
            stream.write(json.dumps(record, allow_nan=False).encode("utf-8"))
            stream.flush()
            os.fsync(stream.fileno())
            identity = stat_identity(os.fstat(stream.fileno()))
            if stat_identity(os.stat("metadata.tmp", dir_fd=self.fd, follow_symlinks=False)) != identity:
                raise storage_changed()
            # link is atomic no-replace, including an extant symlink destination.
            # Never fall back to replace when hard links are unsupported.
            os.link("metadata.tmp", "metadata.json", src_dir_fd=self.fd, dst_dir_fd=self.fd,
                    follow_symlinks=False)
            self.file_ids["metadata.json"] = self.file_ids["metadata.tmp"]
            if stat_identity(os.stat("metadata.json", dir_fd=self.fd, follow_symlinks=False)) != stat_identity(os.fstat(stream.fileno())):
                raise storage_changed()
            current = os.stat("metadata.tmp", dir_fd=self.fd, follow_symlinks=False)
            if stat_identity(current) != stat_identity(os.fstat(stream.fileno())):
                raise storage_changed()
            os.unlink("metadata.tmp", dir_fd=self.fd)
            self.file_ids.pop("metadata.tmp")
        os.fsync(self.fd)

    def validate(self):
        with directory_handle(self.storage.absolute()) as current:
            if not same_directory(os.fstat(self.root), os.fstat(current)) or not same_directory(
                self.identity, os.stat(self.name, dir_fd=current, follow_symlinks=False)
            ):
                raise HTTPException(503, "Import storage changed; outcome uncertain")

    def cleanup(self):
        if self.identity is None or self.fd is None:
            raise HTTPException(503, "Unverified import directory; owned scratch cleanup incomplete")
        # Never discover ownership from directory contents. Unknown and replaced
        # entries must survive; rmdir also fails closed on any foreign remainder.
        for name, identity in self.file_ids.items():
            try:
                info = os.stat(name, dir_fd=self.fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            if (not stat.S_ISREG(info.st_mode) or identity is None
                    or (info.st_dev, info.st_ino) != identity):
                raise HTTPException(503, "Import file changed; owned scratch cleanup incomplete")
            os.unlink(name, dir_fd=self.fd)
        with os.scandir(self.fd) as entries:
            if next(entries, None) is not None:
                raise HTTPException(503, "Unowned import scratch; cleanup incomplete")
        current = os.stat(self.name, dir_fd=self.root, follow_symlinks=False)
        if not same_directory(self.identity, current):
            raise HTTPException(503, "Import storage changed; owned scratch cleanup incomplete")
        os.rmdir(self.name, dir_fd=self.root)
        os.fsync(self.root)


@contextmanager
def writable_root(storage):
    # Create missing components only through already held no-follow parents.
    fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in storage.absolute().parts[1:]:
            try:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except FileNotFoundError:
                os.mkdir(part, mode=0o700, dir_fd=fd)
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    except OSError as exc:
        if exc.errno in {errno.ELOOP, errno.ENOTDIR}:
            raise HTTPException(400, "Symlink or non-directory import storage rejected") from exc
        raise
    finally:
        os.close(fd)


@contextmanager
def import_stage(storage, name):
    with writable_root(storage) as root:
        stage = ImportStage(storage, root, name)
        os.mkdir(name, mode=0o700, dir_fd=root)
        try:
            # No cleanup authority until the complete directory setup succeeds.
            candidate = os.stat(name, dir_fd=root, follow_symlinks=False)
            stage.fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
            identity = os.fstat(stage.fd)
            if not same_directory(candidate, identity):
                raise storage_changed()
            with directory_handle(storage.absolute()) as current:
                if not same_directory(os.fstat(root), os.fstat(current)) or not same_directory(
                    identity, os.stat(name, dir_fd=current, follow_symlinks=False)
                ):
                    raise storage_changed()
            stage.identity = identity
            yield stage
        finally:
            try:
                if not stage.published:
                    stage.cleanup()
            finally:
                if stage.fd is not None:
                    os.close(stage.fd)


def find_duplicate(storage, size, fingerprint):
    budget = Budget()
    try:
        with directory_handle(storage.absolute()) as root:
            names = []
            with os.scandir(root) as entries:
                for count, entry in enumerate(entries, 1):
                    if count > MAX_ENTRIES:
                        raise incomplete()
                    try:
                        if str(UUID(entry.name)) != entry.name:
                            continue
                    except ValueError:
                        continue
                    names.append(entry.name)
                    if len(names) > MAX_CANDIDATES:
                        raise incomplete()
            # Stable choice when several independent copies already exist.
            for name in sorted(names):
                folder = storage / name
                with image_lock(folder), candidate_directory(storage, root, name) as parent:
                    try:
                        record = read_metadata(parent, budget, missing_metadata=True)
                    except UnpublishedMetadata:
                        # No published record (current or interrupted import).
                        continue
                    if not isinstance(record, dict) or record.get("id") != name:
                        raise incomplete()
                    kind = record.get("kind", "original")
                    if kind in {"hdr", "focus", "noise"}:
                        continue
                    source = record.get("source", {})
                    if kind != "original" or not isinstance(source, dict) or source.get("kind") not in {None, "linked"}:
                        raise incomplete()
                    if source.get("kind") == "linked":
                        matches = linked_matches(storage, record["source"], size, fingerprint, budget)
                    else:
                        with regular_file(parent, "original") as (fd, info):
                            if info.st_size != size:
                                continue
                            matches = hash_source(fd, size, budget) == fingerprint
                    if matches:
                        record["adjustments"] = Adjustments.model_validate(record["adjustments"]).model_dump()
                        record["review"] = Review.model_validate(record.get("review", {})).model_dump()
                        return record
    except (OSError, ValueError, TypeError, KeyError, RecursionError, HTTPException) as exc:
        raise incomplete() from exc
    return None
