"""Opt-in SYNTHETIC 22MP memory/radiance benchmark (not real RAW bracket quality).

Run: uv run python backend/tests/benchmark_hdr.py
Creates seven disk-backed brackets, merges them, verifies radiance, then cleans up.
Reported peak RSS includes synthetic fixture creation. No network or server.
"""

import json
import resource
import tempfile
import time
from pathlib import Path

import numpy as np
from raw_studio.hdr import merge_radiance, release_pages


def main():
    started = time.monotonic()
    shape = (3840, 5760, 3)
    evs = [-3, -2, -1, 0, 1, 2, 3]
    with tempfile.TemporaryDirectory(prefix="raw-studio-hdr-benchmark-") as temporary:
        root = Path(temporary)
        scene_row = np.broadcast_to(np.linspace(0.002, 6, shape[1], dtype="f4")[:, None], shape[1:])
        frames = []
        for index, ev in enumerate(evs):
            frame = np.lib.format.open_memmap(
                root / f"frame-{index}.npy", mode="w+", dtype="f4", shape=shape
            )
            row = np.clip(scene_row * 2.0**ev, 0, 1)
            for start in range(0, shape[0], 128):
                frame[start : start + 128] = row
                frame.flush()
                release_pages(frame)
            frames.append(frame)
        merge_start = time.monotonic()
        master = merge_radiance(frames, evs, 3, root / "master.npy")
        merge_seconds = time.monotonic() - merge_start
        error = float(np.max(np.abs(master[shape[0] // 2] - scene_row)))
        assert error < 0.00001
        assert master[0, -1, 0] > 5.9
        report = {
            "fixture": "SYNTHETIC linear brackets; not RAW decode or camera quality",
            "shape": shape,
            "frames": len(frames),
            "max_abs_error": error,
            "merge_seconds": round(merge_seconds, 3),
            "total_seconds": round(time.monotonic() - started, 3),
            "peak_rss_linux_mib": round(
                resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1
            ),
            "master_bytes": (root / "master.npy").stat().st_size,
        }
        for array in [*frames, master]:
            array._mmap.close()
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
