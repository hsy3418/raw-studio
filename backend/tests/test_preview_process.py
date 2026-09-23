"""The bridge is exercised with real, disposable child processes."""

import json
import os
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException


@pytest.fixture
def fake_node(tmp_path, monkeypatch):
    """Replace only the Node executable, not Popen, pipes, launcher or protocol."""
    from raw_studio import preview_process

    node = tmp_path / "fake-node"
    worker = tmp_path / "decoder.mjs"
    worker.write_text("// trusted placeholder; fake Node does not load this")
    monkeypatch.setattr(preview_process, "resolve_node", lambda: str(node), raising=False)
    monkeypatch.setattr(preview_process, "WORKER_PATH", worker, raising=False)

    def install(code):
        node.write_text(f"#!{Path(sys.executable).resolve()}\n" + code)
        node.chmod(0o700)

    return install


def test_real_launcher_passes_only_held_readonly_fd_and_hardened_environment(
    tmp_path, monkeypatch, fake_node,
):
    from raw_studio import preview_process

    source = tmp_path / "secret name.png"
    source.write_bytes(b"source bytes")
    for key in ("NODE_OPTIONS", "PYTHONPATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
                "AWS_SECRET_ACCESS_KEY", "OPENAI_API_KEY", "MAGICK_CONFIGURE_PATH"):
        monkeypatch.setenv(key, "must-not-reach-child")
    fake_node('''import os, sys, resource, fcntl, stat
assert sys.argv[1:4] == ['--max-old-space-size=96', '--max-semi-space-size=8', '--v8-pool-size=1']
assert sys.argv[5] == '--fd' and sys.argv[7:] == ['--format', 'PNG']
fd = int(sys.argv[6])
assert stat.S_ISREG(os.fstat(fd).st_mode)
assert fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY
assert os.pread(fd, 12, 0) == b'source bytes'
assert resource.getrlimit(resource.RLIMIT_CPU) == (8, 10)
assert resource.getrlimit(resource.RLIMIT_CORE) == (0, 0)
assert os.getpgrp() == os.getpid()
assert not any('must-not' in v for v in os.environ.values())
assert os.environ['OMP_NUM_THREADS'] == '1'
assert os.environ['MAGICK_THREAD_LIMIT'] == '1'
assert os.read(0, 1) == b''
os.write(1, b'{"ok":true,"width":2,"height":1,"length":4}\\n\\xff\\xd8\\xff\\xd9')
''')
    with source.open("rb") as held:
        assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"
        assert os.pread(held.fileno(), 12, 0) == b"source bytes"


@pytest.mark.parametrize("output,exitcode", [
    (b"", 0), (b"{}", 0), (b"{}\n", 0),
    (b'{"ok":true,"width":2,"height":1,"length":4}\n\xff\xd8\xff\xd9', 1),
    (b'{"ok":true,"width":2,"height":1,"length":4}\n\xff\xd8\xff\xd9', -9),
    (b'{"ok":true,"width":true,"height":1,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":true,"width":2.0,"height":1,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":true,"width":321,"height":1,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":true,"width":2,"height":0,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":1,"width":2,"height":1,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":true,"width":2,"height":1,"length":true}\n\xff', 0),
    (b'{"ok":true,"width":2,"height":1,"length":4}\nxxxx', 0),
    (b'{"ok":true,"width":2,"height":1,"length":4}\n\xff\xd8\xff', 0),
    (b'{"ok":true,"width":2,"height":1,"length":4}\n\xff\xd8\xff\xd9x', 0),
    (b'{"ok":true,"width":2,"height":1,"length":4,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":true,"width":NaN,"height":1,"length":4}\n\xff\xd8\xff\xd9', 0),
    (b'{"ok":true,"width":2,"height":1,"length":4,"extra":1}\n\xff\xd8\xff\xd9', 0),
    (b'\xff\n', 0), (b'[' * 1024 + b'\n', 0),
    (b' ' * 1024 + b'{}\n', 0),
])
def test_invalid_frame_is_controlled(output, exitcode):
    from raw_studio import preview_process

    with pytest.raises(HTTPException) as error:
        preview_process.parse_output(output, exitcode)
    assert error.value.status_code == 422


@pytest.mark.parametrize("code,status", [("invalid", 422), ("limit", 413), ("unavailable", 503)])
def test_worker_errors_use_static_messages(code, status):
    from raw_studio import preview_process

    output = frame({"ok": False, "code": code, "message": "private source / credentials"}, b"")
    with pytest.raises(HTTPException) as error:
        preview_process.parse_output(output, 0)
    assert error.value.status_code == status
    assert "private" not in error.value.detail
    if status == 503:
        assert "npm --prefix frontend ci" in error.value.detail


@pytest.mark.parametrize("behavior", ["hang", "closed-pipes-hang", "stdout", "stderr", "crash"])
def test_deadline_and_floods_kill_and_reap_child(
    tmp_path, monkeypatch, fake_node, behavior, observer_backend,
):
    import time

    from raw_studio import preview_process

    source = tmp_path / "photo.png"
    source.write_bytes(b"source")
    code = {
        "hang": "time.sleep(2)",
        "closed-pipes-hang": "os.close(1); os.close(2); time.sleep(2)",
        "stdout": "os.write(1, b'x' * (256 * 1024 + 1025)); time.sleep(2)",
        "stderr": "os.write(2, b'x' * 8193); time.sleep(2)",
        "crash": "os.kill(os.getpid(), signal.SIGKILL)",
    }[behavior]
    fake_node("import os, signal, time\nsignal.alarm(3)\n" + code)
    monkeypatch.setattr(preview_process, "WALL_SECONDS", 0.15, raising=False)
    children = []
    original = preview_process.subprocess.Popen

    def observed(*args, **kwargs):
        assert args[0][:4] == [sys.executable, "-I", "-B", "-S"]
        assert args[0][4] == str(preview_process.LAUNCHER_PATH)
        assert not kwargs.get("shell") and "preexec_fn" not in kwargs
        child = original(*args, **kwargs)
        children.append(child)
        return child

    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)
    start = time.monotonic()
    with source.open("rb") as held, pytest.raises(HTTPException):
        preview_process.run_preview(held.fileno(), "PNG")
    assert time.monotonic() - start < 1
    assert len(children) == 1
    assert children[0].returncode == -9
    with pytest.raises(ChildProcessError):
        os.waitpid(children[0].pid, os.WNOHANG)
    assert children[0].stdout.closed and children[0].stderr.closed


@pytest.mark.parametrize("missing", ["node", "worker", "launcher", "spawn"])
def test_missing_runtime_is_actionable_503(tmp_path, monkeypatch, fake_node, missing):
    from raw_studio import preview_process

    fake_node("pass")
    if missing == "node":
        monkeypatch.delattr(preview_process, "resolve_node")
        # Restore the real resolver independently of the fake-node fixture.
        import importlib
        importlib.reload(preview_process)
        monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    elif missing == "worker":
        monkeypatch.setattr(preview_process, "WORKER_PATH", tmp_path / "absent")
    elif missing == "launcher":
        monkeypatch.setattr(preview_process, "LAUNCHER_PATH", tmp_path / "absent")
    else:
        def fail(*args, **kwargs):
            raise OSError("cannot spawn")
        monkeypatch.setattr(preview_process.subprocess, "Popen", fail)
    (tmp_path / "source").touch()
    with (tmp_path / "source").open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == 503
    assert "npm --prefix frontend ci" in error.value.detail


@pytest.mark.parametrize("kind,status", [("writable", 400), ("pipe", 400), ("large", 413)])
def test_source_fd_validated_before_spawn(tmp_path, monkeypatch, fake_node, kind, status):
    from raw_studio import preview_process

    fake_node("pass")
    source = tmp_path / "source"
    source.write_bytes(b"x")
    if kind == "large":
        with source.open("r+b") as stream:
            stream.truncate(64 * 1024 * 1024 + 1)
    fd = os.open(source, os.O_RDWR if kind == "writable" else os.O_RDONLY)
    writer = None
    if kind == "pipe":
        os.close(fd)
        fd, writer = os.pipe()
    monkeypatch.setattr(preview_process.subprocess, "Popen", lambda *a, **k: pytest.fail("spawn"))
    try:
        with pytest.raises(HTTPException) as error:
            preview_process.run_preview(fd, "PNG")
        assert error.value.status_code == status
    finally:
        os.close(fd)
        if writer is not None:
            os.close(writer)


@pytest.mark.parametrize("name,format_name", [
    ("photo.JPG", "JPEG"), ("photo.jpeg", "JPEG"), ("photo.png", "PNG"),
    ("photo.tif", "TIFF"), ("photo.tiff", "TIFF"), ("photo.webp", "WEBP"),
    ("photo.CR2", "RAW"), ("photo.nef", "RAW"),
])
def test_browsing_uses_process_not_parent_image_or_metadata_decoder(
    tmp_path, monkeypatch, fake_node, name, format_name,
):
    import exifread
    import rawpy
    from PIL import Image
    from raw_studio.browsing_previews import render_browsing_preview
    from raw_studio.sources import DescriptorSource

    path = tmp_path / name
    path.write_bytes(b"not decoded in parent")
    fake_node("import os, sys\nassert sys.argv[-1] == " + repr(format_name)
              + "\nos.write(1, " + repr(frame()) + ")")
    def forbidden(*args, **kwargs):
        pytest.fail("parent decoded untrusted source/output")
    monkeypatch.setattr(Image, "open", forbidden)
    monkeypatch.setattr(rawpy, "RawPy", forbidden)
    monkeypatch.setattr(exifread, "process_file", forbidden)
    with path.open("rb") as held:
        source = DescriptorSource(held.fileno())
        monkeypatch.setattr(source, "open", forbidden)
        result = render_browsing_preview(source, name)
    assert type(result) is bytes
    assert result == b"\xff\xd8\xff\xd9"


@pytest.mark.parametrize("output", [
    b'x' * 1025, b'{}\n',
    b'{"ok":true,"width":2,"height":1,"length":999999999}\n',
    b'{"ok":true,"width":2,"height":1,"length":4}\n\xff\xd8\xff\xd9trailing',
])
def test_bad_protocol_is_killed_without_waiting_for_deadline(tmp_path, fake_node, output):
    import time

    from raw_studio import preview_process

    fake_node("import os, time\nos.write(1, " + repr(output) + ")\ntime.sleep(2)")
    source = tmp_path / "source"
    source.touch()
    started = time.monotonic()
    with source.open("rb") as held, pytest.raises(HTTPException):
        preview_process.run_preview(held.fileno(), "PNG")
    assert time.monotonic() - started < 1


def test_cancelled_worker_thread_reaps_process_before_return(
    tmp_path, monkeypatch, fake_node, observer_backend,
):
    import threading

    import anyio
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import time\ntime.sleep(2)")
    spawned = threading.Event()
    children = []
    original = preview_process.subprocess.Popen
    def observed(*args, **kwargs):
        child = original(*args, **kwargs)
        children.append(child)
        spawned.set()
        return child
    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)

    async def scenario():
        async with anyio.create_task_group() as tasks:
            async def request():
                with source.open("rb") as held:
                    await anyio.to_thread.run_sync(preview_process.run_preview, held.fileno(), "PNG")
            tasks.start_soon(request)
            assert await anyio.to_thread.run_sync(spawned.wait, 1)
            tasks.cancel_scope.cancel()
    import time
    start = time.monotonic()
    anyio.run(scenario)
    assert time.monotonic() - start < 1
    assert children[0].returncode is not None
    with pytest.raises(ChildProcessError):
        os.waitpid(children[0].pid, os.WNOHANG)


@pytest.mark.parametrize("mutation,status", [("grow", 413), ("edit", 409), ("shrink", 409)])
def test_source_stat_is_rechecked_after_worker(tmp_path, fake_node, mutation, status):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.write_bytes(b"original")
    operation = {"grow": "f.truncate(64 * 1024 * 1024 + 1)", "edit": "f.write(b'changed!')",
                 "shrink": "f.truncate(0)"}[mutation]
    fake_node("import os\nwith open(" + repr(str(source)) + ", 'r+b') as f: " + operation
              + "\nos.write(1, " + repr(frame()) + ")")
    with source.open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == status


def test_parent_pipe_io_error_is_controlled_and_reaps(tmp_path, monkeypatch, fake_node):
    import errno

    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import time\ntime.sleep(2)")
    def fail_select(*args, **kwargs):
        raise OSError(errno.EIO, "private source")
    monkeypatch.setattr(preview_process.selectors.DefaultSelector, "select", fail_select)
    with source.open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == 503
    assert "private" not in error.value.detail


@pytest.mark.parametrize("exitcode", [0, 1, -9])
def test_complete_fragmented_frame_still_requires_clean_exit(
    tmp_path, fake_node, exitcode, observer_backend,
):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    output = frame()
    end = "os.kill(os.getpid(), 9)" if exitcode < 0 else f"sys.exit({exitcode})"
    fake_node("import os, sys\nfor byte in " + repr(output)
              + ": os.write(1, bytes([byte]))\n" + end)
    with source.open("rb") as held:
        if exitcode:
            with pytest.raises(HTTPException):
                preview_process.run_preview(held.fileno(), "PNG")
        else:
            assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"


def test_success_at_maximum_output_and_stderr_limits(tmp_path, fake_node):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    body = b"\xff\xd8\xff" + b'x' * (256 * 1024 - 5) + b"\xff\xd9"
    fake_node("import os\nos.write(2, b'x' * 8192)\n"
              "body = b'\\xff\\xd8\\xff' + b'x' * (256*1024-5) + b'\\xff\\xd9'\n"
              "os.write(1, b'{\"ok\":true,\"width\":320,\"height\":320,\"length\":262144}\\n')\n"
              "view = memoryview(body)\nwhile view:\n    view = view[os.write(1, view):]")
    with source.open("rb") as held:
        assert preview_process.run_preview(held.fileno(), "PNG") == body


@pytest.mark.parametrize("holds_pipe", [True, False])
@pytest.mark.parametrize("startup_delay", [0, 0.3])
def test_owned_process_group_kills_live_descendant_of_exited_leader(
    tmp_path, monkeypatch, fake_node, observer_backend, holds_pipe, startup_delay,
):
    import signal
    import time

    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    descendant = tmp_path / "descendant.pid"
    close_pipes = "" if holds_pipe else "    os.close(1); os.close(2)\n"
    fake_node(f"import os, time\ntime.sleep({startup_delay})\nif os.fork() == 0:\n"
              "    with open(" + repr(str(descendant)) + ", 'w') as f: f.write(str(os.getpid()))\n"
              + close_pipes + "    time.sleep(30)\nelse:\n"
              "    os.write(1, " + repr(frame()) + ")\n    os._exit(0)")
    monkeypatch.setattr(preview_process, "WALL_SECONDS", 0.15)
    collect = preview_process._collect

    def collect_after_fixture_ready(child, deadline, exited):
        # This tests cleanup of an exited leader's live descendant, not how
        # quickly a loaded runner can launch Python. Establish that premise
        # with a separate bounded wait, without polling/reaping the leader.
        ready_deadline = time.monotonic() + 5
        leader_exited = False
        descendant_pid = None
        while descendant_pid is None or not leader_exited:
            try:
                descendant_pid = int(descendant.read_text())
            except (FileNotFoundError, ValueError):
                pass  # Creation alone is not a completed PID write.
            if not leader_exited:
                leader_exited = exited()
            assert time.monotonic() < ready_deadline, "child fixture did not become ready"
            time.sleep(0.005)
        assert child.returncode is None, "readiness must never reap the leader"
        # kqueue NOTE_EXIT is one-shot; retain the actual observed exit rather
        # than asking an already-consumed event for the same notification.
        return collect(child, time.monotonic() + 0.15, lambda: leader_exited)

    monkeypatch.setattr(preview_process, "_collect", collect_after_fixture_ready)
    killed = []
    original = os.killpg
    def kill_group(pid, sig):
        killed.append((pid, sig))
        try:
            # Leader exit alone cannot justify waiving a denied group kill.
            assert not preview_process._darwin_exited_group_leader(pid)
        finally:
            # A failed assertion must not leak the deliberately sleeping child.
            original(pid, sig)
    monkeypatch.setattr(preview_process.os, "killpg", kill_group)
    with source.open("rb") as held:
        if holds_pipe:
            with pytest.raises(HTTPException):
                preview_process.run_preview(held.fileno(), "PNG")
        else:
            assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"
    assert len(killed) == 1 and killed[0][1] == signal.SIGKILL
    assert killed[0][0] != os.getpgrp()
    assert_not_running(int(descendant.read_text()))
    with pytest.raises(ChildProcessError):
        os.waitpid(killed[0][0], os.WNOHANG)


def test_group_leader_is_not_reaped_until_after_group_kill(
    tmp_path, monkeypatch, fake_node, observer_backend,
):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    killpg, waitpid = os.killpg, os.waitpid
    killed, reaped = [], []

    def checked_kill(pid, sig):
        killed.append(pid)
        return killpg(pid, sig)

    def checked_wait(pid, options):
        assert pid in killed, "leader reaped before killing its owned group"
        result = waitpid(pid, options)
        assert result[0] == pid
        reaped.append(pid)
        return result

    monkeypatch.setattr(preview_process.os, "killpg", checked_kill)
    monkeypatch.setattr(preview_process.os, "waitpid", checked_wait)
    with source.open("rb") as held:
        assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"
    # A real waitpid AFTER killpg must still return the owned leader on Darwin
    # too. Popen's cached returncode or ECHILD fallback cannot satisfy this.
    assert len(killed) == 1 and reaped == killed


def test_non_allowlisted_format_is_rejected_before_exec(tmp_path, monkeypatch, fake_node):
    from raw_studio import preview_process

    fake_node("pass")
    source = tmp_path / "source"
    source.touch()
    monkeypatch.setattr(preview_process.subprocess, "Popen", lambda *a, **k: pytest.fail("spawn"))
    with source.open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "HTTPS://private")
    assert error.value.status_code == 415


def test_inheritable_unrelated_descriptor_does_not_reach_worker(tmp_path, fake_node):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    with source.open("rb") as held, source.open("rb") as unrelated:
        os.set_inheritable(unrelated.fileno(), True)
        fake_node("import os, errno\ntry: os.fstat(" + str(unrelated.fileno()) + ")\n"
                  "except OSError as e: assert e.errno == errno.EBADF\n"
                  "else: raise AssertionError('unrelated FD leaked')\n"
                  "os.write(1, " + repr(frame()) + ")")
        assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"


def test_warm_cache_bypasses_node_resolution_but_rehashes_source(tmp_path, monkeypatch, fake_node):
    from raw_studio import preview_process, sources
    from test_browsing_previews import setup_photo

    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    client, _, _, url = setup_photo(tmp_path)
    first = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert first.status_code == 200
    calls = []
    original = sources.fingerprint_fd
    def hashed(fd):
        calls.append(fd)
        return original(fd)
    monkeypatch.setattr(sources, "fingerprint_fd", hashed)
    monkeypatch.setattr(preview_process, "resolve_node", lambda: pytest.fail("warm worker launched"))
    second = client.get(url + "/thumbnail", params={"path": "photo.png"})
    assert second.status_code == 200 and second.content == first.content
    assert len(calls) == 2


def test_launcher_exec_failure_is_actionable_without_diagnostics(tmp_path, fake_node):
    from raw_studio import preview_process

    fake_node("pass")
    (tmp_path / "fake-node").chmod(0o600)
    source = tmp_path / "source"
    source.touch()
    with source.open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == 503
    assert "npm --prefix frontend ci" in error.value.detail
    assert str(tmp_path) not in error.value.detail


def test_post_worker_source_disconnection_keeps_source_error_semantics(tmp_path, monkeypatch, fake_node):
    import errno

    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    original = os.fstat
    with source.open("rb") as held:
        calls = []
        def stat_source(fd):
            if fd == held.fileno():
                calls.append(1)
                if len(calls) == 2:
                    raise OSError(errno.ENODEV, "source disconnected")
            return original(fd)
        monkeypatch.setattr(preview_process.os, "fstat", stat_source)
        with pytest.raises(HTTPException) as error:
            preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == 409
    assert len(calls) == 2


def test_asyncio_request_cancellation_terminates_and_reaps_worker(
    tmp_path, monkeypatch, fake_node, observer_backend,
):
    import asyncio
    import threading

    import anyio
    import httpx
    from raw_studio import preview_process
    from test_browsing_previews import setup_photo

    fake_node("import time\ntime.sleep(2)")
    client, _, _, url = setup_photo(tmp_path)
    spawned, reaped = threading.Event(), threading.Event()
    original = preview_process.subprocess.Popen
    def observed(*args, **kwargs):
        child = original(*args, **kwargs)
        wait = child.wait
        def waited(*args, **kwargs):
            result = wait(*args, **kwargs)
            reaped.set()
            return result
        child.wait = waited
        spawned.set()
        return child
    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app),
                                     base_url="http://127.0.0.1:8000") as requests:
            task = asyncio.create_task(requests.get(url + "/thumbnail", params={"path": "photo.png"}))
            assert await anyio.to_thread.run_sync(spawned.wait, 1)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            fast = await anyio.to_thread.run_sync(reaped.wait, 1)
            # Even the RED run owns and joins its disposable test process.
            if not fast:
                await anyio.to_thread.run_sync(reaped.wait, 3)
            assert fast, "raw asyncio cancellation abandoned the live decoder"
    anyio.run(scenario)


def test_cancelled_requests_hold_process_slots_through_reaping(
    tmp_path, monkeypatch, fake_node, observer_backend,
):
    import asyncio
    import threading

    import anyio
    import httpx
    from raw_studio import preview_process
    from test_api import image_bytes
    from test_browsing_previews import setup_photo

    fake_node("import os, time\ntime.sleep(0.4)\nos.write(1, " + repr(frame()) + ")")
    client, root, _, url = setup_photo(tmp_path)
    for name in ("second.png", "third.png"):
        (root / name).write_bytes(image_bytes())
    two_spawned, third_spawned, cleaning, release = [threading.Event() for _ in range(4)]
    third_thread = threading.Event()
    from raw_studio.browsing_previews import BrowsingPreviewCache
    get = BrowsingPreviewCache.get
    def observed_get(cache, folder_id, relative):
        if relative == "third.png":
            third_thread.set()
        return get(cache, folder_id, relative)
    monkeypatch.setattr(BrowsingPreviewCache, "get", observed_get)
    guard = threading.Lock()
    children, cleanups = [], []
    popen, killpg = preview_process.subprocess.Popen, os.killpg
    def observed(*args, **kwargs):
        child = popen(*args, **kwargs)
        with guard:
            children.append(child)
            if len(children) == 2:
                two_spawned.set()
            if len(children) == 3:
                third_spawned.set()
        return child
    def paused_cleanup(pid, sig):
        with guard:
            cleanups.append(pid)
            if len(cleanups) == 2:
                cleaning.set()
        assert release.wait(3)
        return killpg(pid, sig)
    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)
    monkeypatch.setattr(preview_process.os, "killpg", paused_cleanup)
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app),
                                     base_url="http://127.0.0.1:8000") as requests:
            tasks = [asyncio.create_task(requests.get(url + "/thumbnail", params={"path": name}))
                     for name in ("photo.png", "second.png")]
            try:
                assert await anyio.to_thread.run_sync(two_spawned.wait, 1)
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                assert await anyio.to_thread.run_sync(cleaning.wait, 1)
                third = asyncio.create_task(requests.get(url + "/thumbnail", params={"path": "third.png"}))
                leaked = await anyio.to_thread.run_sync(third_spawned.wait, 0.15)
                thread_leaked = third_thread.is_set()
            finally:
                release.set()
            assert (await third).status_code == 200
            assert not leaked, "async capacity was released before owned processes were reaped"
            assert not thread_leaked, "cancellation must not abandon the bounded source-worker pool"
    anyio.run(scenario)
    assert len(children) == 3 and all(child.returncode is not None for child in children)


@pytest.fixture
def darwin_observer(monkeypatch):
    """Use native kqueue on macOS; emulate only its syscall seam on Linux."""
    import select
    from types import SimpleNamespace

    from raw_studio import preview_process

    queues = []
    if sys.platform != "darwin":
        import ctypes
        import errno

        waitid = os.waitid
        killpg, getpgid, cdll = os.killpg, os.getpgid, ctypes.CDLL

        def group_members(pgid):
            members = []
            for path in Path("/proc").glob("[0-9]*/stat"):
                try:
                    fields = path.read_text().rsplit(")", 1)[1].split()
                except FileNotFoundError:
                    continue
                if int(fields[2]) == pgid:
                    members.append((int(path.parent.name), fields[0]))
            return members

        def darwin_killpg(pgid, sig):
            members = group_members(pgid)
            if members and all(state == "Z" for _, state in members):
                # XNU killpg1 filters SZOMB even for signal 0, then returns EPERM.
                raise PermissionError(errno.EPERM, "no signalable group member")
            return killpg(pgid, sig)

        def darwin_getpgid(pid):
            pgid = getpgid(pid)
            if (pid, "Z") in group_members(pgid):
                raise ProcessLookupError(errno.ESRCH, "exited process")
            return pgid

        class ListPids:
            def __call__(self, kind, pgid, buffer, size):
                assert kind == 2  # PROC_PGRP_ONLY
                members = group_members(pgid)[:size // ctypes.sizeof(ctypes.c_int)]
                for index, (pid, _) in enumerate(members):
                    buffer[index] = pid
                return len(members) * ctypes.sizeof(ctypes.c_int)

        def darwin_cdll(name, **kwargs):
            if name == "/usr/lib/libproc.dylib":
                assert kwargs == {"use_errno": True}
                return SimpleNamespace(proc_listpids=ListPids())
            return cdll(name, **kwargs)

        monkeypatch.setattr(os, "killpg", darwin_killpg)
        monkeypatch.setattr(os, "getpgid", darwin_getpgid)
        monkeypatch.setattr(ctypes, "CDLL", darwin_cdll)

        class Queue:
            def __init__(self):
                self.closed = False
                self.pid = 0
                queues.append(self)

            def control(self, changes, count, timeout=0):
                assert timeout == 0
                if changes:
                    assert count == 0
                    event, = changes
                    assert event.filter == -5 and event.fflags == 0x80000000
                    self.pid = event.ident
                    status = waitid(os.P_PID, self.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                    if status is not None:
                        import errno
                        raise ProcessLookupError(errno.ESRCH, "already exited")
                    return []
                assert count == 1
                status = waitid(os.P_PID, self.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                return ([SimpleNamespace(ident=self.pid, filter=-5, flags=0,
                                         fflags=0x80000000, data=0)] if status else [])

            def close(self):
                self.closed = True

        select = SimpleNamespace(kqueue=Queue, kevent=lambda ident, **kw: SimpleNamespace(
            ident=ident, **kw), KQ_FILTER_PROC=-5, KQ_NOTE_EXIT=0x80000000,
            KQ_EV_ADD=1, KQ_EV_ONESHOT=16, KQ_EV_ERROR=0x4000)
    if sys.platform == "darwin":
        native_queue = select.kqueue
        def tracked_queue():
            queue = native_queue()
            queues.append(queue)
            return queue
        select = SimpleNamespace(**{name: getattr(select, name) for name in (
            "kevent", "KQ_FILTER_PROC", "KQ_NOTE_EXIT", "KQ_EV_ADD", "KQ_EV_ONESHOT",
            "KQ_EV_ERROR")}, kqueue=tracked_queue)
    monkeypatch.setattr(preview_process, "select", select, raising=False)
    monkeypatch.setattr(preview_process, "sys", SimpleNamespace(
        platform="darwin", executable=sys.executable))
    monkeypatch.delattr(os, "waitid", raising=False)
    yield queues
    assert all(queue.closed for queue in queues)


@pytest.fixture(params=["native", "darwin"])
def observer_backend(request):
    if request.param == "darwin":
        request.getfixturevalue("darwin_observer")


def test_missing_waitid_uses_non_reaping_darwin_observer(tmp_path, fake_node, darwin_observer):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    with source.open("rb") as held:
        assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"
    assert all(queue.closed for queue in darwin_observer)


@pytest.mark.parametrize("stage", ["create", "register", "poll", "poll-esrch", "close"])
def test_darwin_observer_io_errors_kill_reap_close_and_release_slot(
    tmp_path, monkeypatch, fake_node, darwin_observer, stage,
):
    import errno
    import threading

    from raw_studio import preview_process

    queue_factory = preview_process.select.kqueue
    popen, killpg = preview_process.subprocess.Popen, os.killpg
    children, killed = [], []
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(preview_process, "_PROCESS_SLOTS", slots)

    class FailingQueue:
        def __init__(self):
            if stage == "create":
                raise OSError(errno.EMFILE, "private diagnostics")
            self.queue = queue_factory()

        def control(self, changes, count, timeout):
            if stage == ("register" if changes else "poll"):
                raise OSError(errno.EIO, "private diagnostics")
            if not changes and stage == "poll-esrch":
                raise ProcessLookupError(errno.ESRCH, "private diagnostics")
            return self.queue.control(changes, count, timeout)

        def close(self):
            self.queue.close()
            if stage == "close":
                raise OSError(errno.EIO, "private diagnostics")

    def observed(*args, **kwargs):
        child = popen(*args, **kwargs)
        children.append(child)
        wait = child.wait
        def checked_wait(*args, **kwargs):
            assert child.pid in killed
            assert not slots.acquire(blocking=False), "slot released before reap"
            return wait(*args, **kwargs)
        child.wait = checked_wait
        return child

    def checked_kill(pid, sig):
        assert children[0].returncode is None
        killed.append(pid)
        return killpg(pid, sig)

    monkeypatch.setattr(preview_process.select, "kqueue", FailingQueue)
    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)
    monkeypatch.setattr(preview_process.os, "killpg", checked_kill)
    code = "import os\nos.write(1, " + repr(frame()) + ")"
    if stage != "close":
        code += "\nimport time\nos.close(1); os.close(2); time.sleep(2)"
    fake_node(code)
    source = tmp_path / "source"
    source.touch()
    with source.open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == 503
    assert "private" not in error.value.detail
    assert killed == [children[0].pid]
    assert children[0].returncode is not None
    assert children[0].stdout.closed and children[0].stderr.closed
    with pytest.raises(ChildProcessError):
        os.waitpid(children[0].pid, os.WNOHANG)
    assert slots.acquire(blocking=False)
    slots.release()


def test_cancellation_while_observing_closed_pipes_reaps_promptly(
    tmp_path, monkeypatch, fake_node, observer_backend,
):
    import asyncio
    import time
    from contextlib import contextmanager

    from raw_studio import preview_process

    original_observer = preview_process._exit_observer
    popen = preview_process.subprocess.Popen
    children = []

    @contextmanager
    def cancel_during_observation(pid):
        with original_observer(pid) as original_exited:
            def exited():
                cancellation = preview_process._CANCELLATION.get()
                assert cancellation is not None
                cancellation.set()
                return original_exited()
            yield exited

    def observed(*args, **kwargs):
        child = popen(*args, **kwargs)
        children.append(child)
        return child

    monkeypatch.setattr(preview_process, "_exit_observer", cancel_during_observation)
    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)
    fake_node("import os, time\nos.close(1); os.close(2); time.sleep(2)")
    source = tmp_path / "source"
    source.touch()
    started = time.monotonic()
    with (preview_process.cancellation_scope(), source.open("rb") as held,
          pytest.raises(asyncio.CancelledError)):
        preview_process.run_preview(held.fileno(), "PNG")
    assert time.monotonic() - started < 1
    assert children[0].returncode is not None
    assert children[0].stdout.closed and children[0].stderr.closed
    with pytest.raises(ChildProcessError):
        os.waitpid(children[0].pid, os.WNOHANG)


def test_missing_non_reaping_observer_fails_before_spawn(tmp_path, monkeypatch, fake_node):
    from types import SimpleNamespace

    from raw_studio import preview_process

    monkeypatch.delattr(os, "waitid", raising=False)
    monkeypatch.setattr(preview_process, "sys", SimpleNamespace(platform="unsupported-posix"))
    monkeypatch.setattr(preview_process.subprocess, "Popen", lambda *a, **k: pytest.fail("spawn"))
    source = tmp_path / "source"
    source.touch()
    with source.open("rb") as held, pytest.raises(HTTPException) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.status_code == 503


@pytest.mark.parametrize("kind", ["error", "wrong-pid", "wrong-filter", "not-exit"])
def test_darwin_observer_rejects_unexpected_events(monkeypatch, darwin_observer, kind):
    import errno
    from types import SimpleNamespace

    from raw_studio import preview_process

    event = SimpleNamespace(ident=123, filter=preview_process.select.KQ_FILTER_PROC,
                            flags=0, fflags=preview_process.select.KQ_NOTE_EXIT, data=0)
    if kind == "error":
        event.flags = preview_process.select.KQ_EV_ERROR
        event.data = errno.EIO
    elif kind == "wrong-pid":
        event.ident = 456
    elif kind == "wrong-filter":
        event.filter = 999
    else:
        event.fflags = 0
    closed = []
    queue = SimpleNamespace(control=lambda changes, count, timeout: [] if changes else [event],
                            close=lambda: closed.append(True))
    monkeypatch.setattr(preview_process.select, "kqueue", lambda: queue)
    with pytest.raises(OSError), preview_process._exit_observer(123) as exited:
        exited()
    assert closed == [True]


@pytest.mark.parametrize("exitcode", [0, 7, -9])
def test_darwin_child_exits_before_observer_registration(
    tmp_path, monkeypatch, fake_node, darwin_observer, exitcode,
):
    import posix
    import select
    from contextlib import closing

    from raw_studio import preview_process

    popen = preview_process.subprocess.Popen
    children = []

    def already_exited(*args, **kwargs):
        child = popen(*args, **kwargs)
        children.append(child)
        if hasattr(posix, "waitid"):
            posix.waitid(posix.P_PID, child.pid, posix.WEXITED | posix.WNOWAIT)
        else:
            # Native Darwin integration: await NOTE_EXIT without consuming wait status.
            with closing(select.kqueue()) as queue:
                event = select.kevent(child.pid, filter=select.KQ_FILTER_PROC,
                                      flags=select.KQ_EV_ADD, fflags=select.KQ_NOTE_EXIT)
                try:
                    queue.control([event], 0, 0)
                except ProcessLookupError:
                    pass
                else:
                    assert queue.control(None, 1, 2), "test child did not exit"
        return child

    monkeypatch.setattr(preview_process.subprocess, "Popen", already_exited)
    source = tmp_path / "source"
    source.touch()
    end = "os.kill(os.getpid(), 9)" if exitcode < 0 else f"os._exit({exitcode})"
    fake_node("import os\nos.write(1, " + repr(frame()) + ")\n" + end)
    with source.open("rb") as held:
        if exitcode:
            with pytest.raises(HTTPException) as error:
                preview_process.run_preview(held.fileno(), "PNG")
            assert error.value.status_code == 422
        else:
            assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"
    assert children[0].returncode == exitcode
    assert all(queue.closed for queue in darwin_observer)


def assert_not_running(pid):
    import subprocess
    import time

    deadline = time.monotonic() + 1
    while True:
        result = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)],
                                capture_output=True, text=True, check=False)
        assert result.returncode in (0, 1)
        if not result.stdout.strip() or result.stdout.lstrip().startswith("Z"):
            return
        assert time.monotonic() < deadline, "live descendant survived group cleanup"
        time.sleep(0.01)


@pytest.mark.parametrize("failure", ["observer", "io", "cancel", "deadline"])
def test_exited_child_cleanup_preserves_failure_and_holds_admission(
    tmp_path, monkeypatch, fake_node, darwin_observer, failure,
):
    import asyncio
    import errno
    import threading
    import time
    from contextlib import contextmanager

    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    observer = preview_process._exit_observer
    popen, killpg = preview_process.subprocess.Popen, os.killpg
    slots = threading.BoundedSemaphore(1)
    children, events = [], []
    monkeypatch.setattr(preview_process, "_PROCESS_SLOTS", slots)

    def await_exit(pid):
        with observer(pid) as exited:
            deadline = time.monotonic() + 2
            while not exited():
                assert time.monotonic() < deadline
                time.sleep(0.01)

    def observed(*args, **kwargs):
        child = popen(*args, **kwargs)
        children.append(child)
        wait = child.wait
        def checked_wait(*args, **kwargs):
            assert events == ["kill"]
            assert not slots.acquire(blocking=False), "admission released before reap"
            result = wait(*args, **kwargs)
            events.append("reap")
            return result
        child.wait = checked_wait
        return child

    def checked_kill(pid, sig):
        assert children[0].returncode is None
        events.append("kill")
        return killpg(pid, sig)

    @contextmanager
    def failed_observer(pid):
        await_exit(pid)
        raise OSError(errno.EIO, "private observer failure")
        yield  # pragma: no cover

    def failed_collect(child, deadline, exited):
        await_exit(child.pid)
        if failure == "cancel":
            raise asyncio.CancelledError()
        if failure == "deadline":
            return collect(child, time.monotonic() - 1, exited)
        raise OSError(errno.EIO, "private collection failure")

    collect = preview_process._collect
    monkeypatch.setattr(preview_process.subprocess, "Popen", observed)
    monkeypatch.setattr(preview_process.os, "killpg", checked_kill)
    if failure == "observer":
        monkeypatch.setattr(preview_process, "_exit_observer", failed_observer)
    else:
        monkeypatch.setattr(preview_process, "_collect", failed_collect)
    expected = asyncio.CancelledError if failure == "cancel" else HTTPException
    with source.open("rb") as held, pytest.raises(expected) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    if failure != "cancel":
        assert error.value.status_code == (422 if failure == "deadline" else 503)
        assert "private" not in error.value.detail
    assert events == ["kill", "reap"]
    assert children[0].returncode == 0
    assert children[0].stdout.closed and children[0].stderr.closed
    with pytest.raises(ChildProcessError):
        os.waitpid(children[0].pid, os.WNOHANG)
    assert slots.acquire(blocking=False)
    slots.release()


@pytest.mark.parametrize("platform,code,proof", [
    ("linux", 1, True), ("darwin", 13, True), ("darwin", 1, False),
])
def test_cleanup_permission_errors_are_not_blanket_ignored(
    tmp_path, monkeypatch, fake_node, platform, code, proof,
):
    from types import SimpleNamespace

    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    # Only the cleanup platform gate is under test; retain the real native observer.
    monkeypatch.setattr(preview_process, "sys", SimpleNamespace(
        platform=sys.platform, executable=sys.executable))
    probes = []
    def group_proof(pid):
        probes.append(pid)
        return proof
    def denied(pid, sig):
        preview_process.sys.platform = platform
        raise PermissionError(code, "group inaccessible")
    monkeypatch.setattr(preview_process, "_darwin_exited_group_leader", group_proof)
    monkeypatch.setattr(os, "killpg", denied)
    with source.open("rb") as held, pytest.raises(PermissionError) as error:
        preview_process.run_preview(held.fileno(), "PNG")
    assert error.value.errno == code
    assert bool(probes) == (platform == "darwin" and code == 1)


@pytest.mark.parametrize("case", [
    "live-leader", "getpgid-denied", "library-error", "missing-symbol", "list-denied",
    "empty", "wrong-pid", "descendant", "truncated", "partial", "negative", "exited-leader",
])
def test_darwin_group_proof_requires_only_exited_owned_leader(monkeypatch, case):
    import ctypes
    import errno
    from types import SimpleNamespace

    from raw_studio import preview_process

    pid = 123
    calls = []
    def getpgid(target):
        assert target == pid
        calls.append("getpgid")
        if case == "live-leader":
            return pid
        if case == "getpgid-denied":
            raise PermissionError(errno.EPERM, "denied")
        raise ProcessLookupError(errno.ESRCH, "exited")

    class ListPids:
        def __call__(self, kind, group, members, size):
            assert (kind, group, size) == (2, pid, 2 * ctypes.sizeof(ctypes.c_int))
            assert calls == ["getpgid", "library"]
            members[0] = 456 if case == "wrong-pid" else pid
            members[1] = 789
            if case == "list-denied":
                ctypes.set_errno(errno.EPERM)
            return {"empty": 0, "descendant": 8, "truncated": 8,
                    "partial": 3, "negative": -1}.get(case, 4)

    def library(name, **kwargs):
        assert name == "/usr/lib/libproc.dylib" and kwargs == {"use_errno": True}
        calls.append("library")
        if case == "library-error":
            raise OSError("unavailable")
        return SimpleNamespace() if case == "missing-symbol" else SimpleNamespace(
            proc_listpids=ListPids())

    monkeypatch.setattr(os, "getpgid", getpgid)
    monkeypatch.setattr(ctypes, "CDLL", library)
    assert preview_process._darwin_exited_group_leader(pid) == (case == "exited-leader")
    if case in {"live-leader", "getpgid-denied"}:
        assert calls == ["getpgid"]


def frame(header=None, body=b"\xff\xd8\xff\xd9"):
    header = header or {"ok": True, "width": 2, "height": 1, "length": len(body)}
    return json.dumps(header).encode() + b"\n" + body


def test_success_frame_returns_jpeg_without_parent_decoder():
    from raw_studio import preview_process

    assert preview_process.parse_output(frame(), 0) == b"\xff\xd8\xff\xd9"
