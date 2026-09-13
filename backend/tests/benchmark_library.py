"""Reproducible synthetic catalog benchmark; intentionally not collected by pytest.

Run from the repository root:
    uv run --frozen python backend/tests/benchmark_library.py --all-thumbnails

Creates 2,000 atomic metadata records in a temporary directory. Immutable 640x400
float32 preview fixtures are hard-linked to avoid irrelevant fixture disk usage;
every thumbnail still loads its own preview path and runs the real saved-edit
renderer, JPEG encoder and atomic disk cache. No RAW decoding, network transport,
DOM measurement, target-Mac or camera-quality claim is made. OS caches are not
flushed. Timings include the in-process HTTP ASGI transport and JSON serialization.
The first 48-thumbnail page is requested while HEAVY_LOCK is held; --all-thumbnails
also measures generation of the remaining catalog. All generated data is removed.
"""

import argparse
import asyncio
import json
import os
import platform
import statistics
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from uuid import UUID

import httpx
import numpy as np
from raw_studio.app import HEAVY_LOCK, create_app
from raw_studio.models import Adjustments
from raw_studio.storage import save_record


async def benchmark(storage, count, all_thumbnails):
    app = create_app(storage)
    timings = {}
    requests = 0

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8000"
    ) as api:
        samples = []
        with HEAVY_LOCK:
            for _ in range(7):
                start = perf_counter()
                response = await asyncio.wait_for(api.get("/api/images"), timeout=10)
                response.raise_for_status()
                records = response.json()
                samples.append((perf_counter() - start) * 1000)
                assert len(records) == count
            timings["catalog_first_ms"] = samples[0]
            timings["catalog_median_ms"] = statistics.median(samples)
            timings["catalog_p95_ms"] = float(np.percentile(samples, 95))
            timings["catalog_response_bytes"] = len(response.content)

        gate = asyncio.Semaphore(8)

        async def thumbnail(record, revalidate=False):
            nonlocal requests
            async with gate:
                requests += 1
                response = await api.get(f"/api/images/{record['id']}/thumbnail")
                response.raise_for_status()
                assert response.headers["content-type"] == "image/jpeg"
                if revalidate:
                    requests += 1
                    checked = await api.get(
                        f"/api/images/{record['id']}/thumbnail",
                        headers={"If-None-Match": response.headers["etag"]},
                    )
                    assert checked.status_code == 304 and not checked.content
                return len(response.content)

        page = records[:48]
        with HEAVY_LOCK:
            start = perf_counter()
            sizes = await asyncio.wait_for(
                asyncio.gather(*(thumbnail(record) for record in page)), timeout=30
            )
            timings["cold_page_48_under_heavy_lock_ms"] = (perf_counter() - start) * 1000
        cached = list(storage.glob("*/thumbnail.cache"))
        assert len(cached) == len(page) == requests
        timings["page_thumbnail_bytes"] = sum(sizes)
        timings["cache_entries_after_first_page"] = len(cached)

        start = perf_counter()
        await asyncio.gather(*(thumbnail(record) for record in page))
        timings["warm_page_48_ms"] = (perf_counter() - start) * 1000
        start = perf_counter()
        await asyncio.gather(*(thumbnail(record, revalidate=True) for record in page))
        timings["warm_page_48_plus_48_revalidations_ms"] = (perf_counter() - start) * 1000

        if all_thumbnails:
            start = perf_counter()
            await asyncio.gather(*(thumbnail(record) for record in records[48:]))
            timings["remaining_cold_thumbnail_count"] = count - len(page)
            timings["remaining_cold_thumbnails_ms"] = (perf_counter() - start) * 1000
            assert len(list(storage.glob("*/thumbnail.cache"))) == count

        assert not list(storage.glob("*/*.tmp"))
        timings["total_thumbnail_http_requests"] = requests
    return timings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all-thumbnails", action="store_true")
    args = parser.parse_args()
    count = 2000
    with TemporaryDirectory(prefix="raw-studio-library-benchmark-") as temporary:
        root = Path(temporary)
        storage = root / "catalog"
        storage.mkdir()
        yy, xx = np.mgrid[0:400, 0:640].astype(np.float32)
        preview = np.stack((xx / 900, yy / 700, (xx + yy) / 1500), axis=-1)
        fixture = root / "fixture.npy"
        np.save(fixture, preview, allow_pickle=False)
        created = datetime(2026, 1, 1, tzinfo=UTC)
        start = perf_counter()
        for index in range(count):
            image_id = str(UUID(int=index + 1))
            folder = storage / image_id
            folder.mkdir()
            os.link(fixture, folder / "preview.npy")
            kind = ("original", "hdr", "focus", "noise")[index % 4]
            save_record(
                folder,
                {
                    "id": image_id,
                    "filename": f"synthetic-{index:04d}.png",
                    "width": 640,
                    "height": 400,
                    "is_raw": False,
                    "kind": kind,
                    "exposure_ev": None,
                    "created_at": (created + timedelta(seconds=index)).isoformat(),
                    "adjustments": Adjustments(
                        exposure=(index % 5) / 4,
                        tone_mapping="reinhard" if kind == "hdr" else "none",
                    ).model_dump(),
                },
            )
        setup_ms = (perf_counter() - start) * 1000
        measured = asyncio.run(benchmark(storage, count, args.all_thumbnails))
        print(
            json.dumps(
                {
                    "benchmark": "synthetic catalog / in-process ASGI; not RAW, Mac or browser",
                    "platform": f"{platform.system()} {platform.release()} {platform.machine()}",
                    "python": platform.python_version(),
                    "records": count,
                    "preview_shape": list(preview.shape),
                    "concurrent_http_requests": 8,
                    "thumbnail_workers": 2,
                    "fixture_setup_ms": round(setup_ms, 3),
                    **{
                        key: round(value, 3) if isinstance(value, float) else value
                        for key, value in measured.items()
                    },
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
