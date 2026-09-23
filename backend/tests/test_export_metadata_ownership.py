"""Export metadata constructor failures never leak or double-close creation FDs."""
import errno
import json
import os

import pytest
from raw_studio.export_jobs import load_record


@pytest.mark.parametrize("partial_wrapper", [False, True])
def test_metadata_fdopen_failure_closes_owned_fd_once(tmp_path, monkeypatch, partial_wrapper):
    path = tmp_path / "metadata.json"
    content = json.dumps({"filename": "photo.png", "adjustments": {}}).encode()
    path.write_bytes(content)
    actual_open, actual_fdopen, actual_close = os.open, os.fdopen, os.close
    opened, closed = [], []

    def track_open(name, *args, **kwargs):
        fd = actual_open(name, *args, **kwargs)
        if name == path:
            opened.append(fd)
        return fd

    def fail_fdopen(fd, *args, **kwargs):
        if fd in opened:
            if partial_wrapper:
                stream = actual_fdopen(fd, *args, **kwargs)
                stream.close()
            raise MemoryError("injected metadata stream construction failure")
        return actual_fdopen(fd, *args, **kwargs)

    def track_close(fd):
        if fd in opened:
            closed.append(fd)
        return actual_close(fd)

    with monkeypatch.context() as patch:
        patch.setattr(os, "open", track_open)
        patch.setattr(os, "fdopen", fail_fdopen)
        patch.setattr(os, "close", track_close)
        with pytest.raises(MemoryError, match="injected metadata stream"):
            load_record(tmp_path)
    try:
        assert len(opened) == 1
        with pytest.raises(OSError) as error:
            os.fstat(opened[0])
        assert error.value.errno == errno.EBADF
        assert closed == opened
        assert path.read_bytes() == content
    finally:
        for fd in opened:
            try:
                actual_close(fd)
            except OSError as error:
                if error.errno != errno.EBADF:
                    raise
