"""Finite IPC for a disposable browsing decoder; no image parser in this process."""

import asyncio
import errno
import json
import os
import select
import selectors
import shutil
import signal
import stat
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

from anyio import from_thread
from fastapi import HTTPException

from .sources import MAX_SOURCE_BYTES, changed_source, filesystem_failure, stat_identity

MAX_JPEG_BYTES = 256 * 1024
MAX_HEADER_BYTES = 1024
MAX_STDOUT_BYTES = MAX_JPEG_BYTES + MAX_HEADER_BYTES
MAX_STDERR_BYTES = 8 * 1024
WALL_SECONDS = 15
WORKER_PATH = Path(__file__).resolve().parents[2] / "frontend/preview-worker/decoder.mjs"
LAUNCHER_PATH = Path(__file__).with_name("preview_launcher.py").resolve()
_CANCELLATION: ContextVar[threading.Event | None] = ContextVar("preview_cancellation", default=None)
_PROCESS_SLOTS = threading.BoundedSemaphore(2)


@contextmanager
def cancellation_scope():
    # Context is copied into AnyIO's worker. A raw asyncio Task.cancel() does
    # not cancel its AnyIO scope, so explicitly signal route exit as well.
    event = threading.Event()
    token = _CANCELLATION.set(event)
    try:
        yield
    finally:
        event.set()
        _CANCELLATION.reset(token)


def child_environment():
    return {"PATH": os.defpath, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC",
            "OMP_NUM_THREADS": "1", "MAGICK_THREAD_LIMIT": "1", "UV_THREADPOOL_SIZE": "1"}


def resolve_node():
    # Resolve once per launch from the service's configured PATH, then exec only
    # this absolute executable. Child PATH is deliberately not inherited.
    node = shutil.which("node")
    if node is None:
        raise unavailable_worker()
    path = Path(node).resolve()
    if not path.is_file() or not os.access(path, os.X_OK):
        raise unavailable_worker()
    return str(path)


def run_preview(fd, format_name):
    # Keep physical process admission until reap, even when raw Task.cancel()
    # releases the route's asynchronous limiter before its thread has exited.
    deadline = time.monotonic() + WALL_SECONDS
    while True:
        _check_cancelled()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise invalid_preview()
        if _PROCESS_SLOTS.acquire(timeout=min(remaining, 0.05)):
            break
    try:
        _check_cancelled()
        return _run_preview(fd, format_name, deadline)
    finally:
        _PROCESS_SLOTS.release()


def _run_preview(fd, format_name, deadline):
    if format_name not in {"JPEG", "PNG", "TIFF", "WEBP", "RAW"}:
        raise HTTPException(415, "Unsupported preview format")
    if (os.name != "posix" or not _has_exit_observer()
            or not LAUNCHER_PATH.is_file() or not WORKER_PATH.is_file()):
        raise unavailable_worker()
    try:
        import fcntl

        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode)
                or fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE != os.O_RDONLY):
            raise HTTPException(400, "Preview source must be a held read-only regular file")
        if info.st_size > MAX_SOURCE_BYTES:
            raise HTTPException(413, "File exceeds the 64 MiB source limit")
    except OSError as exc:
        raise filesystem_failure(exc) from exc
    command = [sys.executable, "-I", "-B", "-S", str(LAUNCHER_PATH),
               resolve_node(), str(WORKER_PATH), str(fd), format_name]
    try:
        child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, env=child_environment(), bufsize=0,
                                 pass_fds=(fd,), start_new_session=True, close_fds=True)
    except (OSError, ValueError) as exc:
        raise unavailable_worker() from exc
    try:
        with _exit_observer(child.pid) as exited:
            output = _collect(child, deadline, exited)
    except OSError as exc:
        raise HTTPException(503, "Preview worker I/O failed; retry shortly") from exc
    finally:
        # Include descendants that retained a pipe, on failure AND success. This
        # group is created by start_new_session, never the service's own group.
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except PermissionError as exc:
            if (sys.platform != "darwin" or exc.errno != errno.EPERM
                    or not _darwin_exited_group_leader(child.pid)):
                raise
        finally:
            returncode = child.wait()
            child.stdout.close()
            child.stderr.close()
    try:
        after = os.fstat(fd)
    except OSError as exc:
        raise filesystem_failure(exc) from exc
    if after.st_size > MAX_SOURCE_BYTES:
        raise HTTPException(413, "File exceeds the 64 MiB source limit")
    if stat_identity(after) != stat_identity(info):
        raise changed_source()
    return parse_output(output, returncode)


def _darwin_exited_group_leader(pid):
    """Prove this still-owned group contains only its exited, unreaped leader."""
    # XNU killpg1 skips zombies, returning EPERM even for signal 0. Neither
    # that probe nor the leader's NOTE_EXIT excludes inaccessible descendants.
    # Unlike kill(pid, 0), Darwin getpgid uses proc_find without a zombie lookup.
    try:
        os.getpgid(pid)
    except ProcessLookupError:
        pass
    except OSError:
        return False
    else:
        return False

    # Query AFTER proving exit: the leader cannot fork between proof and list.
    # proc_listpids includes zombies and all users under the process-list lock.
    # Two entries suffice: require exactly our retained leader, never accept a
    # truncated list, an empty/error result, or even an additional zombie.
    import ctypes

    try:
        listpids = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True).proc_listpids
        listpids.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int]
        listpids.restype = ctypes.c_int
        members = (ctypes.c_int * 2)()
        ctypes.set_errno(0)
        size = listpids(2, pid, members, ctypes.sizeof(members))  # PROC_PGRP_ONLY
        return (ctypes.get_errno() == 0 and size == ctypes.sizeof(ctypes.c_int)
                and members[0] == pid)
    except (OSError, AttributeError):
        return False


def _has_exit_observer():
    return ((hasattr(os, "waitid") and hasattr(os, "WNOWAIT"))
            or (sys.platform == "darwin" and hasattr(select, "kqueue")))


@contextmanager
def _exit_observer(pid):
    """Observe only: the caller retains the leader until killpg, then wait()."""
    if hasattr(os, "waitid") and hasattr(os, "WNOWAIT"):
        def exited():
            return os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is not None
        yield exited
    else:
        queue = select.kqueue()
        try:
            event = select.kevent(pid, filter=select.KQ_FILTER_PROC,
                                 flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                                 fflags=select.KQ_NOTE_EXIT)
            try:
                queue.control([event], 0, 0)
            except ProcessLookupError:
                # Darwin's proc filter cannot attach to an already-exited
                # child (ESRCH). We still own its unreaped PID/PGID. Do not
                # infer success: only wait(), AFTER killpg, supplies status.
                yield lambda: True
            else:
                def exited():
                    events = queue.control(None, 1, 0)
                    for event in events:
                        if (event.flags & select.KQ_EV_ERROR or event.ident != pid
                                or event.filter != select.KQ_FILTER_PROC
                                or not event.fflags & select.KQ_NOTE_EXIT):
                            raise OSError("Unexpected preview process event")
                    return bool(events)
                yield exited
        finally:
            queue.close()


def _check_cancelled():
    event = _CANCELLATION.get()
    if event is not None and event.is_set():
        raise asyncio.CancelledError()
    try:
        from_thread.check_cancelled()
    except RuntimeError:
        # Direct synchronous consumers have no AnyIO cancellation scope.
        pass


def _collect(child, deadline, exited):
    output = bytearray()
    stderr_bytes = 0
    expected = None
    with selectors.DefaultSelector() as selector:
        for stream in (child.stdout, child.stderr):
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ)
        while selector.get_map():
            _check_cancelled()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise HTTPException(422, "Preview decoder timed out; add photo to generate one")
            for key, _ in selector.select(min(remaining, 0.05)):
                stdout = key.fileobj is child.stdout
                capacity = MAX_STDOUT_BYTES - len(output) if stdout else MAX_STDERR_BYTES - stderr_bytes
                chunk = os.read(key.fd, min(65536, capacity + 1))
                if not chunk:
                    selector.unregister(key.fileobj)
                    continue
                if len(chunk) > capacity:
                    raise invalid_preview()
                if stdout:
                    output.extend(chunk)
                    if expected is None:
                        end = output.find(b"\n")
                        if end < 0:
                            if len(output) >= MAX_HEADER_BYTES:
                                raise invalid_preview()
                        else:
                            metadata = _header(output[:end])
                            expected = end + 1 + metadata.get("length", 0)
                    if expected is not None and len(output) > expected:
                        raise invalid_preview()
                else:
                    # Never retain or return decoder diagnostics/source contents.
                    stderr_bytes += len(chunk)
        while True:
            _check_cancelled()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise invalid_preview()
            # Observe without reaping: retaining the leader reserves its PID /
            # PGID until the finally block kills the owned group, then reaps it.
            if exited():
                break
            time.sleep(min(remaining, 0.01))
    if time.monotonic() > deadline:
        raise invalid_preview()
    return output


def invalid_preview():
    return HTTPException(422, "Preview unavailable; add photo to generate one")


def unavailable_worker():
    return HTTPException(
        503,
        "Preview worker unavailable; install Node.js 22 and run npm --prefix frontend ci "
        "in the application checkout, then retry",
    )


def _object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate field")
    return result


def _invalid_constant(value):
    raise ValueError("non-JSON number")


def _header(header):
    try:
        if len(header) + 1 > MAX_HEADER_BYTES:
            raise ValueError("header limit")
        metadata = json.loads(
            header.decode("utf-8"), object_pairs_hook=_object, parse_constant=_invalid_constant
        )
        if type(metadata) is not dict:
            raise ValueError("invalid header")
        if metadata.get("ok") is False:
            if (set(metadata) != {"ok", "code", "message"}
                    or type(metadata["code"]) is not str
                    or type(metadata["message"]) is not str
                    or metadata["code"] not in {"invalid", "limit", "unavailable"}):
                raise ValueError("invalid failure header")
            return metadata
        if metadata.get("ok") is not True:
            raise ValueError("invalid header")
        if set(metadata) != {"ok", "width", "height", "length"}:
            raise ValueError("invalid fields")
        if any(type(metadata[key]) is not int for key in ("width", "height", "length")):
            raise ValueError("invalid field types")
        if not (1 <= metadata["width"] <= 320 and 1 <= metadata["height"] <= 320):
            raise ValueError("invalid dimensions")
        if not 4 <= metadata["length"] <= MAX_JPEG_BYTES:
            raise ValueError("invalid length")
        return metadata
    except (ValueError, TypeError, RecursionError) as exc:
        raise invalid_preview() from exc


def parse_output(output, returncode):
    """Validate only framing and finite scalar fields, never redecode the JPEG."""
    if returncode != 0 or len(output) > MAX_STDOUT_BYTES or b"\n" not in output:
        raise invalid_preview()
    header, body = output.split(b"\n", 1)
    metadata = _header(header)
    if metadata["ok"] is False:
        if body:
            raise invalid_preview()
        if metadata["code"] == "unavailable":
            raise unavailable_worker()
        if metadata["code"] == "limit":
            raise HTTPException(413, "Preview exceeds decoder resource limits")
        raise invalid_preview()
    if len(body) != metadata["length"]:
        raise invalid_preview()
    if not body.startswith(b"\xff\xd8\xff") or not body.endswith(b"\xff\xd9"):
        raise invalid_preview()
    return bytes(body)
