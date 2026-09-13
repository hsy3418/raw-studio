import asyncio
import os
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path

import httpx
from PIL import Image
from test_api import image_bytes, make_client, upload


def test_heavy_decode_is_serial_and_off_event_loop(tmp_path, monkeypatch):
    import raw_studio.app as module

    real_decode = module.decode
    observations = []

    def observe_decode(*args):
        try:
            asyncio.get_running_loop()
            off_loop = False
        except RuntimeError:
            off_loop = True
        observations.append((module.HEAVY_LOCK.locked(), off_loop))
        return real_decode(*args)

    monkeypatch.setattr(module, "decode", observe_decode)
    client = make_client(tmp_path)
    with ThreadPoolExecutor(max_workers=4) as workers:
        responses = list(workers.map(lambda _: upload(client), range(4)))
    assert all(response.status_code == 201 for response in responses)
    assert observations == [(True, True)] * 4
    assert len(client.get("/api/images").json()) == 4


def test_real_http_server_import_preview_export_and_restart(tmp_path):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    environment = dict(os.environ, RAW_STUDIO_DATA_DIR=str(tmp_path / "data"))
    command = [
        sys.executable,
        "-m",
        "uvicorn",
        "raw_studio.app:app",
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
        "--log-level",
        "error",
    ]
    image_id = None
    for restart in (False, True):
        with (tmp_path / "server.log").open("a") as log:
            process = subprocess.Popen(
                command, cwd=tmp_path, env=environment, stdout=log, stderr=log
            )
            try:
                with httpx.Client(base_url=url, timeout=10) as client:
                    deadline = time.monotonic() + 15
                    while True:
                        assert process.poll() is None, (tmp_path / "server.log").read_text()
                        try:
                            if client.get("/api/health").status_code == 200:
                                break
                        except httpx.ConnectError:
                            pass
                        assert time.monotonic() < deadline, "Server startup timed out"
                        time.sleep(0.05)
                    if not restart:
                        imported = client.post(
                            "/api/images", files={"file": ("small.png", image_bytes())}
                        )
                        imported.raise_for_status()
                        image_id = imported.json()["id"]
                        endpoint = f"/api/images/{image_id}"
                        assert client.post(endpoint + "/preview", json={}).json()["histogram"]
                        client.put(
                            endpoint + "/adjustments", json={"exposure": 1}
                        ).raise_for_status()
                        exported = client.post(
                            endpoint + "/export",
                            json={"adjustments": {"exposure": 1}, "format": "png"},
                        )
                        exported.raise_for_status()
                        with Image.open(BytesIO(exported.content)) as result:
                            assert result.size == (12, 8)
                            assert result.getpixel((0, 0))[0] == 90
                    else:
                        records = client.get("/api/images").json()
                        assert records[0]["id"] == image_id
                        assert records[0]["adjustments"]["exposure"] == 1
                        assert client.delete(f"/api/images/{image_id}").status_code == 204
                        assert client.get("/api/images").json() == []
            finally:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
    assert not list((tmp_path / "data").iterdir())
    assert Path(__file__).resolve().parents[2].is_dir()
