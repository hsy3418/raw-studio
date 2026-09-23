"""Write-time spool quotas include staging, results, ZIP duplication and pins."""

import os
import shutil
import stat
import threading
import weakref
from contextlib import contextmanager
from uuid import UUID

from fastapi.responses import StreamingResponse

from .storage import sync_directory

MAX_ITEM_BYTES = 256 * 1024**2
MAX_JOB_BYTES = 1024**3
MAX_ARCHIVE_BYTES = 1024**3 + 8 * 1024**2
MAX_GLOBAL_BYTES = 4 * 1024**3
DISK_RESERVE = 256 * 1024**2


class StorageFailure(OSError):
    pass


class EncoderSink:
    """No fileno/name or generic delegation: Pillow must use checked write()."""

    def __init__(self, stream, store, path, archive, check):
        self._stream, self.store, self.path = stream, store, path
        self.archive, self.check = archive, check

    def write(self, content):
        self.check()
        end = self.tell() + len(content)
        self.store.reserve(self.path, end, self.archive)
        written = self._stream.write(content)
        if written != len(content):
            raise StorageFailure("Short spool write")
        return written

    def tell(self):
        return self._stream.tell()

    def seek(self, offset, whence=0):
        return self._stream.seek(offset, whence)

    def flush(self):
        self._stream.flush()


class OwnedRead:
    """File-like reader with explicit FD ownership; fdopen is non-owning."""

    def __init__(self, stream, fd):
        self._stream = stream
        self._close_fd = weakref.finalize(self, os.close, fd)

    def __getattr__(self, name):
        return getattr(self._stream, name)

    def __enter__(self):
        self._stream.__enter__()
        return self

    def __exit__(self, *exc):
        self.close()

    def __iter__(self):
        return self

    def __next__(self):
        return next(self._stream)

    def close(self):
        try:
            self._stream.close()
        finally:
            self._close_fd()


class PinnedDownload(StreamingResponse):
    def __init__(self, stream, release, **kwargs):
        self.stream, self.release = stream, release

        def chunks():
            while chunk := stream.read(1024 * 1024):
                yield chunk

        super().__init__(chunks(), **kwargs)

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            try:
                self.stream.close()
            finally:
                self.release()


class ExportStorage:
    def __init__(self, root):
        self.root = root
        self.lock = threading.RLock()
        self.sizes = {}
        self._safety_blocked = False
        self.blocked_cleanup = set()
        self.root_fd = None
        self.root_identity = None
        self.directory_ids = {}
        self.file_ids = {}
        if root.exists() or root.is_symlink():
            self.open_root()

    @property
    def blocked(self):
        return self._safety_blocked or bool(self.blocked_cleanup)

    @blocked.setter
    def blocked(self, value):
        # Safety/identity failures are not cleared by unrelated job cleanup.
        self._safety_blocked = value

    def open_root(self):
        with self.lock:
            if self.root_fd is not None:
                self.validate_root()
                return
            fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                identity = self.identity(os.fstat(fd))
                finalizer = weakref.finalize(self, os.close, fd)
            except BaseException:
                os.close(fd)
                raise
            self.root_fd, self.root_identity, self._finalizer = fd, identity, finalizer

    @staticmethod
    def identity(info):
        return info.st_dev, info.st_ino

    def validate_root(self):
        if (
            self.root_fd is None
            or self.identity(os.stat(self.root, follow_symlinks=False)) != self.root_identity
        ):
            self.blocked = True
            raise StorageFailure("Export directory changed; restore it before cleanup")

    def create_job(self, directory):
        with self.lock:
            if self.root_fd is None:
                self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
                self.open_root()
            self.validate_root()
            os.mkdir(directory.name, mode=0o700, dir_fd=self.root_fd)
            # Retain even incomplete ownership: a successful mkdir must never
            # disappear from accounting merely because descriptor setup fails.
            self.directory_ids[directory] = None
            try:
                info = os.stat(directory.name, dir_fd=self.root_fd, follow_symlinks=False)
                if not stat.S_ISDIR(info.st_mode):
                    raise StorageFailure("Export directory replaced during creation")
                # Candidate only. mkdir has no creation FD: these checks rely on
                # a private, exclusively app-managed spool and trusted ancestors,
                # not atomic creator proof against arbitrary same-UID writers.
                candidate = self.identity(info)
                fd = os.open(
                    directory.name,
                    os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                    dir_fd=self.root_fd,
                )
                try:
                    if self.identity(os.fstat(fd)) != candidate:
                        raise StorageFailure("Export directory replaced during creation")
                    self.validate_root()
                    current = os.stat(directory.name, dir_fd=self.root_fd, follow_symlinks=False)
                    if not stat.S_ISDIR(current.st_mode) or self.identity(current) != candidate:
                        raise StorageFailure("Export directory replaced during creation")
                finally:
                    os.close(fd)
                self.directory_ids[directory] = candidate
            except BaseException:
                self.blocked_cleanup.add(directory)
                raise

    @contextmanager
    def directory(self, path):
        self.validate_root()
        directory = path.parent
        if directory.parent != self.root or directory not in self.directory_ids:
            raise StorageFailure("Unowned export directory")
        fd = os.open(
            directory.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.root_fd
        )
        try:
            if self.identity(os.fstat(fd)) != self.directory_ids[directory]:
                self.blocked = True
                raise StorageFailure("Export directory replaced")
            yield fd
            self.validate_root()
            if (
                self.identity(os.stat(directory.name, dir_fd=self.root_fd, follow_symlinks=False))
                != self.directory_ids[directory]
            ):
                self.blocked = True
                raise StorageFailure("Export directory replaced")
        finally:
            os.close(fd)

    def verify_file(self, path, fd):
        info = os.stat(path.name, dir_fd=fd, follow_symlinks=False)
        if (
            not stat.S_ISREG(info.st_mode)
            or self.identity(info) != self.file_ids.get(path)
            or info.st_size != self.sizes[path][0]
        ):
            self.blocked = True
            raise StorageFailure("Prepared export changed")

    def open_read(self, path):
        fd, stream = None, None
        try:
            with self.lock, self.directory(path) as directory_fd:
                self.verify_file(path, directory_fd)
                fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory_fd)
                if self.identity(os.fstat(fd)) != self.file_ids[path]:
                    raise StorageFailure("Prepared export changed")
                stream = os.fdopen(fd, "rb", closefd=False)
            # Do not hand off until the enclosing directory validation also exits.
            return OwnedRead(stream, fd)
        except BaseException:
            try:
                if stream is not None:
                    stream.close()
            finally:
                if fd is not None:
                    os.close(fd)
            raise

    def recover(self):
        if self.root_fd is None:
            return
        self.validate_root()
        with os.scandir(self.root_fd) as directories:
            for index, directory in enumerate(directories):
                if index >= 4096:
                    raise StorageFailure("Export recovery directory budget exceeded")
                try:
                    if str(UUID(directory.name)) != directory.name:
                        continue
                except ValueError:
                    continue
                if not directory.is_dir(follow_symlinks=False):
                    continue
                fd = os.open(
                    directory.name,
                    os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                    dir_fd=self.root_fd,
                )
                try:
                    names = []
                    with os.scandir(fd) as entries:
                        for entry in entries:
                            if len(names) >= 204:
                                raise StorageFailure("Unrecognized export scratch")
                            if entry.name not in {"archive", "staging", "archive-staging"}:
                                try:
                                    if str(UUID(entry.name)) != entry.name:
                                        raise ValueError
                                except ValueError as exc:
                                    raise StorageFailure("Unrecognized export scratch") from exc
                            if not entry.is_file(follow_symlinks=False):
                                raise StorageFailure("Unsafe export scratch")
                            names.append(entry.name)
                    for name in names:
                        os.unlink(name, dir_fd=fd)
                    os.fsync(fd)
                finally:
                    os.close(fd)
                self.validate_root()
                os.rmdir(directory.name, dir_fd=self.root_fd)
                os.fsync(self.root_fd)

    def discard(self, directory):
        with self.lock:
            try:
                for path in list(self.sizes):
                    if path.parent == directory:
                        self.remove(path)
                if directory in self.directory_ids:
                    self.validate_root()
                    # Keep ownership through post-rmdir fsync failure so retry
                    # verifies absence and durability before releasing the owner.
                    try:
                        info = os.stat(directory.name, dir_fd=self.root_fd, follow_symlinks=False)
                    except FileNotFoundError:
                        pass
                    else:
                        if self.directory_ids[directory] is None:
                            raise StorageFailure("Refusing cleanup of unverified export directory")
                        if self.identity(info) != self.directory_ids[directory]:
                            self.blocked = True
                            raise StorageFailure("Refusing cleanup of replaced export directory")
                        os.rmdir(directory.name, dir_fd=self.root_fd)
                if self.root_fd is not None:
                    self.validate_root()
                    os.fsync(self.root_fd)
                self.directory_ids.pop(directory, None)
                self.blocked_cleanup.discard(directory)
            except BaseException:
                self.blocked_cleanup.add(directory)
                raise

    @property
    def total(self):
        with self.lock:
            return sum(size for size, _ in self.sizes.values())

    def reserve(self, path, end, archive):
        with self.lock:
            self.validate_root()
            previous = self.sizes.get(path, (0, archive))[0]
            growth = max(0, end - previous)
            job_bytes = sum(
                size
                for p, (size, is_archive) in self.sizes.items()
                if p.parent == path.parent and not is_archive
            )
            if (
                self.blocked
                or end > (MAX_ARCHIVE_BYTES if archive else MAX_ITEM_BYTES)
                or (not archive and job_bytes + growth > MAX_JOB_BYTES)
                or self.total + growth > MAX_GLOBAL_BYTES
                or shutil.disk_usage(self.root).free < growth + DISK_RESERVE
            ):
                raise StorageFailure("Export spool quota or free-disk reserve exceeded")
            # Reserve before OS write, retain conservatively after short/failed writes.
            self.sizes[path] = (max(previous, end), archive)

    @contextmanager
    def spool(self, path, *, archive=False, check=lambda: None):
        with self.directory(path) as directory_fd:
            fd = os.open(
                path.name,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                0o600,
                dir_fd=directory_fd,
            )
            try:
                with self.lock:
                    self.sizes[path] = (0, archive)
                    self.file_ids[path] = None
                    try:
                        self.file_ids[path] = self.identity(os.fstat(fd))
                    except BaseException as exc:
                        # Recovery is read-only on the still-held creation FD.
                        # It may authorize cleanup, never encoding or success.
                        if isinstance(exc, OSError):
                            try:
                                self.file_ids[path] = self.identity(os.fstat(fd))
                            except BaseException:  # noqa: BLE001, S110 - original error wins
                                pass  # UNKNOWN remains; the original error is re-raised below.
                        if self.file_ids[path] is None:
                            self.blocked_cleanup.add(path.parent)
                        raise
                # fdopen never owns the descriptor, including partial constructor
                # failure. This scope closes it exactly once on every exit.
                with os.fdopen(fd, "wb", buffering=0, closefd=False) as stream:
                    yield EncoderSink(stream, self, path, archive, check)
                    stream.flush()
                    os.fsync(fd)
                    self.verify_file(path, directory_fd)
            finally:
                os.close(fd)

    def publish(self, staging, final):
        with self.lock, self.directory(staging) as fd:
            self.verify_file(staging, fd)
            os.replace(staging.name, final.name, src_dir_fd=fd, dst_dir_fd=fd)
            self.sizes[final] = self.sizes.pop(staging)
            self.file_ids[final] = self.file_ids.pop(staging)
            sync_directory(final.parent)
            return self.sizes[final][0]

    def remove(self, path):
        with self.lock:
            try:
                if path not in self.sizes:
                    return
                with self.directory(path) as fd:
                    try:
                        info = os.stat(path.name, dir_fd=fd, follow_symlinks=False)
                        if self.identity(info) != self.file_ids[path]:
                            raise StorageFailure("Refusing cleanup of replaced export file")
                        os.unlink(path.name, dir_fd=fd)
                    except FileNotFoundError:
                        pass
                    os.fsync(fd)
                self.sizes.pop(path)
                self.file_ids.pop(path)
            except BaseException:
                # Unknown durable cleanup: keep reservation; fail closed on new work.
                self.blocked_cleanup.add(path.parent)
                raise
