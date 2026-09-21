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
def test_deadline_and_floods_kill_and_reap_child(tmp_path, monkeypatch, fake_node, behavior):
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
    assert children[0].returncode is not None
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


def test_cancelled_worker_thread_reaps_process_before_return(tmp_path, monkeypatch, fake_node):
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
def test_complete_fragmented_frame_still_requires_clean_exit(tmp_path, fake_node, exitcode):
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


def test_owned_process_group_is_killed_when_descendant_holds_pipe(tmp_path, monkeypatch, fake_node):
    import signal

    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os, time\nif os.fork() == 0: time.sleep(2)\nelse: os._exit(0)")
    monkeypatch.setattr(preview_process, "WALL_SECONDS", 0.15)
    killed = []
    original = os.killpg
    def kill_group(pid, sig):
        killed.append((pid, sig))
        return original(pid, sig)
    monkeypatch.setattr(preview_process.os, "killpg", kill_group)
    with source.open("rb") as held, pytest.raises(HTTPException):
        preview_process.run_preview(held.fileno(), "PNG")
    assert len(killed) == 1 and killed[0][1] == signal.SIGKILL
    assert killed[0][0] != os.getpgrp()
    with pytest.raises(ChildProcessError):
        os.waitpid(killed[0][0], os.WNOHANG)


def test_group_leader_is_not_reaped_until_after_group_kill(tmp_path, monkeypatch, fake_node):
    from raw_studio import preview_process

    source = tmp_path / "source"
    source.touch()
    fake_node("import os\nos.write(1, " + repr(frame()) + ")")
    original = os.killpg
    def checked_kill(pid, sig):
        # Keep the zombie leader owned until killpg: its PID/PGID cannot be
        # recycled into an unrelated process group between wait and cleanup.
        result = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
        assert result is not None and result.si_pid == pid
        return original(pid, sig)
    monkeypatch.setattr(preview_process.os, "killpg", checked_kill)
    with source.open("rb") as held:
        assert preview_process.run_preview(held.fileno(), "PNG") == b"\xff\xd8\xff\xd9"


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


def test_asyncio_request_cancellation_terminates_and_reaps_worker(tmp_path, monkeypatch, fake_node):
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


def test_cancelled_requests_hold_process_slots_through_reaping(tmp_path, monkeypatch, fake_node):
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


def frame(header=None, body=b"\xff\xd8\xff\xd9"):
    header = header or {"ok": True, "width": 2, "height": 1, "length": len(body)}
    return json.dumps(header).encode() + b"\n" + body


def test_success_frame_returns_jpeg_without_parent_decoder():
    from raw_studio import preview_process

    assert preview_process.parse_output(frame(), 0) == b"\xff\xd8\xff\xd9"
