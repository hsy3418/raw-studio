"""Reproduce three copied CR2 cold/warm HTTP pages in isolated app storage.

Run from the checkout: .venv/bin/python backend/benchmarks/folder_previews.py
Cold means empty application cache, NOT flushed OS/disk caches. Three independent
copies of one supplied scene test I/O, not multiple camera scenes or browser paint.
Only this process's TemporaryDirectory is deleted. No default app storage is used.
Native call counters cover the service process, not the isolated Node worker.
"""

import argparse
import asyncio
import hashlib
import json
import os
import platform
import shutil
import sys
import tempfile
import threading
import time
from collections import Counter
from io import BytesIO
from pathlib import Path


async def measure(storage, photos):
    import httpx
    import rawpy
    from PIL import Image
    from raw_studio import folders, preview_process, sources
    from raw_studio.app import create_app

    native = rawpy.RawPy
    original_prepare = folders.FolderRegistry.prepare
    original_hash = sources.fingerprint_fd
    original_worker = preview_process.run_preview
    counts = Counter()
    lock = threading.Lock()

    def count(name):
        with lock:
            counts[name] += 1

    class ObservedRaw:
        def __enter__(self):
            self.raw = native()
            return self

        def __exit__(self, *args):
            self.raw.close()

        def __getattr__(self, name):
            value = getattr(self.raw, name)
            if name not in {
                "open_file",
                "extract_thumb",
                "unpack_thumb",
                "dcraw_make_mem_thumb",
                "unpack",
                "postprocess",
            }:
                return value

            def observed(*args, **kwargs):
                count(name)
                return value(*args, **kwargs)

            return observed

    def prepare(*args, **kwargs):
        count("prepare")
        return original_prepare(*args, **kwargs)

    def fingerprint(*args):
        count("hash")
        return original_hash(*args)

    def worker(*args, **kwargs):
        count("worker_launch")
        return original_worker(*args, **kwargs)

    preview_process.run_preview = worker
    rawpy.RawPy = ObservedRaw
    folders.FolderRegistry.prepare = prepare
    sources.fingerprint_fd = fingerprint
    try:
        app = create_app(storage)
        result = {}
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8000"
        ) as client:
            registered = await client.post("/api/folders", json={"path": str(photos)})
            registered.raise_for_status()
            url = f"/api/folders/{registered.json()['id']}"
            listing = await client.get(url + "/entries", params={"limit": 3})
            listing.raise_for_status()
            names = [entry["relative_path"] for entry in listing.json()["entries"]]
            assert len(names) == 3
            assert (await client.get("/api/images")).json() == []

            async def request(name):
                start = time.perf_counter()
                response = await client.get(url + "/thumbnail", params={"path": name})
                response.raise_for_status()
                return {
                    "name": name,
                    "seconds": time.perf_counter() - start,
                    "bytes": len(response.content),
                    "size": Image.open(BytesIO(response.content)).size,
                    "kind": response.headers["x-thumbnail-kind"],
                    "source_status": response.headers["x-source-status"],
                }

            for phase in ["cold", "warm"]:
                counts.clear()
                start = time.perf_counter()
                requests = await asyncio.gather(*(request(name) for name in names))
                page_seconds = time.perf_counter() - start
                catalog = (await client.get("/api/images")).json()
                result[phase] = {
                    "page_s": page_seconds,
                    "requests": requests,
                    "counts": {
                        name: counts[name]
                        for name in [
                            "worker_launch",
                            "open_file",
                            "extract_thumb",
                            "unpack_thumb",
                            "dcraw_make_mem_thumb",
                            "unpack",
                            "postprocess",
                            "prepare",
                            "hash",
                        ]
                    },
                    "catalog_count": len(catalog),
                    "cache_bytes": app.state.browsing_cache.byte_count,
                    "cache_entries": len(app.state.browsing_cache.entries),
                }
                assert not catalog
                assert counts["unpack"] == counts["postprocess"] == counts["prepare"] == 0
                assert counts["hash"] == 6
                assert counts["extract_thumb"] == counts["unpack_thumb"] == 0
                assert counts["dcraw_make_mem_thumb"] == 0
                assert counts["open_file"] == 0
                assert counts["worker_launch"] == (3 if phase == "cold" else 0)
                assert all(tuple(r["size"]) == (320, 213) for r in requests)
                assert all(r["kind"] == "browsing-preview" for r in requests)
        return result
    finally:
        preview_process.run_preview = original_worker
        rawpy.RawPy = native
        folders.FolderRegistry.prepare = original_prepare
        sources.fingerprint_fd = original_hash


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument(
        "--baseline", type=Path, default=Path(__file__).with_name("folder_preview_baseline.json")
    )
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(repo / "backend"))
    fixture = repo / "test-data/cr2/single/1P5A4470.CR2"
    digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="raw-studio-preview-benchmark-") as directory:
        scratch = Path(directory)
        # Eager module-level app initialization also targets our private scratch.
        os.environ["RAW_STUDIO_DATA_DIR"] = str(scratch / "bootstrap")
        photos = scratch / "photos"
        photos.mkdir()
        for index in range(3):
            shutil.copyfile(fixture, photos / f"{index + 1}.CR2")
        result = asyncio.run(measure(scratch / "managed", photos))
        assert all(
            hashlib.sha256(path.read_bytes()).hexdigest() == digest for path in photos.iterdir()
        )
    assert hashlib.sha256(fixture.read_bytes()).hexdigest() == digest
    import PIL
    import rawpy

    baseline = json.loads(args.baseline.read_text())
    result.update(
        {
            "platform": platform.platform(),
            "python": sys.version,
            "rawpy": rawpy.__version__,
            "libraw": rawpy.libraw_version,
            "pillow": PIL.__version__,
            "fixture_sha256": digest,
            "fixture_bytes": fixture.stat().st_size,
            "scope": "In-process HTTP / fresh isolated Node-WASM decoder; three copies of one CR2; "
                     "OS caches not flushed; cold includes child/engine startup",
            "memory_scope": "WASM linear memory max 256 MiB; bounded source/IPC buffers plus "
                            "V8/engine/runtime overhead, NOT a total RSS limit or OS sandbox",
            "cache_policy": "Session-only immutable JPEG LRU, max 256 entries / 64 MiB",
            "baseline": baseline,
            "baseline_over_current_page_ratio": {
                phase: baseline[phase]["page_s"] / result[phase]["page_s"]
                for phase in ["cold", "warm"]
            },
        }
    )
    output = json.dumps(result, indent=2)
    if args.output:
        args.output.write_text(output + "\n")
    print(output)


if __name__ == "__main__":
    main()
