"""Read-only, descriptor-relative access to explicitly registered disk roots."""

import errno
import hashlib
import os
import stat
from contextlib import ExitStack, contextmanager
from pathlib import Path

from fastapi import HTTPException

RAW_EXTENSIONS = {".cr2", ".dng", ".nef", ".arw", ".raf", ".rw2", ".orf", ".pef"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}


def relative_parts(value, *, directory=False):
    if directory and value == "":
        return []
    parts = value.split("/")
    if (
        len(value) > 4096
        or "\\" in value
        or "\x00" in value
        or any("\ud800" <= char <= "\udfff" for char in value)
        or any(part in {"", ".", ".."} for part in parts)
    ):
        raise HTTPException(400, "Use a relative path inside the registered folder")
    return parts


MAX_SOURCE_BYTES = 64 * 1024 * 1024


def filesystem_failure(exc):
    if exc.errno in {errno.ENOENT, errno.ENODEV, errno.ENXIO, errno.EACCES, errno.EPERM,
                     errno.ESTALE}:
        return HTTPException(409, "Folder disconnected or unavailable")
    return HTTPException(503, "Source I/O failed; retry shortly")


def changed_source():
    return HTTPException(
        409,
        "Source image changed; restore the original file or remove the "
        "catalog entry and reopen (this removes its cached edits)",
        headers={"Cache-Control": "no-store"},
    )


@contextmanager
def source_context(folder, record):
    """All original consumers enter here; legacy originals/masters stay managed."""
    if record.get("source", {}).get("kind") == "linked":
        with linked_file(folder.parent, record["source"]) as (path, _):
            yield path
    else:
        yield folder / (
            "master.tif" if record.get("kind") in {"hdr", "focus", "noise"} else "original"
        )


@contextmanager
def source_batch(storage, records):
    with ExitStack() as stack:
        yield [
            stack.enter_context(source_context(storage / record["id"], record))
            for record in records
        ]


def source_call(folder, record, consumer, *args, **kwargs):
    with source_context(folder, record) as path:
        return consumer(path, *args, **kwargs)


def stat_identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def fingerprint_fd(fd):
    digest = hashlib.sha256()
    offset = 0
    while chunk := os.pread(fd, min(1024 * 1024, MAX_SOURCE_BYTES + 1 - offset), offset):
        offset += len(chunk)
        if offset > MAX_SOURCE_BYTES:
            raise HTTPException(413, "File exceeds the 64 MiB source limit")
        digest.update(chunk)
    return {"sha256": digest.hexdigest()}


class DescriptorSource(os.PathLike):
    """A held read-only source, rewound at every reader boundary.

    macOS /dev/fd opens duplicate the file description, including its offset.
    Consumers must use this object afresh (open/fspath/str), never retain a
    converted path or overlap readers. Each source context owns a separate fd.
    """

    def __init__(self, fd):
        self.fd = fd
        self.path = Path("/proc/self/fd" if Path("/proc/self/fd").is_dir() else "/dev/fd") / str(fd)

    def __fspath__(self):
        os.lseek(self.fd, 0, os.SEEK_SET)
        return str(self.path)

    def __str__(self):
        return self.__fspath__()

    def open(self, mode="rb"):
        if mode != "rb":
            raise ValueError("Linked sources are read-only binary readers")
        os.lseek(self.fd, 0, os.SEEK_SET)
        return self.path.open(mode)

    def stat(self):
        return os.fstat(self.fd)


@contextmanager
def linked_file(storage, source):
    from .folders import FolderRegistry

    relative = source["relative_path"]
    parts = relative_parts(relative)
    if Path(relative).suffix.lower() not in RAW_EXTENSIONS | IMAGE_EXTENSIONS:
        raise HTTPException(415, "Unsupported file extension")
    root = FolderRegistry(storage).get(source["folder_id"])
    with directory_handle(root["path"], "/".join(parts[:-1])) as parent:
        fd = None
        try:
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                raise HTTPException(400, "Source must be a regular image file")
            if info.st_size > MAX_SOURCE_BYTES:
                raise HTTPException(413, "File exceeds the 64 MiB source limit")
            path = DescriptorSource(fd)
            identity = stat_identity(info)
            fingerprint = fingerprint_fd(fd)
            if stat_identity(os.fstat(fd)) != identity or (
                source.get("fingerprint") and source["fingerprint"] != fingerprint
            ):
                raise changed_source()
            yield path, fingerprint
            # Native/Pillow consumers reopen the held descriptor, never the untrusted
            # pathname. Detect ordinary in-place writers before publishing their result.
            if fingerprint_fd(fd) != fingerprint or stat_identity(os.fstat(fd)) != identity:
                raise changed_source()
            # Rewalk from / as well: a held parent can itself have been renamed.
            with directory_handle(root["path"], "/".join(parts[:-1])) as current_parent:
                current = os.stat(parts[-1], dir_fd=current_parent, follow_symlinks=False)
                if stat_identity(current) != identity or not stat.S_ISREG(current.st_mode):
                    raise changed_source()
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise HTTPException(400, "Symlink source rejected") from None
            raise filesystem_failure(exc) from None
        finally:
            if fd is not None:
                os.close(fd)


@contextmanager
def directory_handle(root, relative=""):
    """Open every component no-follow, including ancestors of the root."""
    parts = relative_parts(relative, directory=True)
    fd = None
    try:
        fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
        for part in [*Path(root).parts[1:], *parts]:
            next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        yield fd
    except OSError as exc:
        if exc.errno in {errno.ELOOP, errno.ENOTDIR}:
            raise HTTPException(400, "Symlink or non-directory source component rejected") from None
        raise filesystem_failure(exc) from None
    finally:
        if fd is not None:
            os.close(fd)
