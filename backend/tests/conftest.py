"""Private lowered-budget worker copies: never production CLI/env overrides."""

import re
import shutil
from pathlib import Path

import pytest


@pytest.fixture
def worker_limits(tmp_path, monkeypatch):
    from raw_studio import preview_process

    def lower(**limits):
        original = Path(__file__).resolve().parents[2] / "frontend/preview-worker"
        root = tmp_path / "lowered-worker"
        worker = root / "preview-worker"
        worker.mkdir(parents=True)
        # The very same pinned, hash-checked WASM artifact; only smaller work
        # budgets in trusted JS glue are substituted for fast boundary tests.
        (root / "node_modules").symlink_to(original.parent / "node_modules", target_is_directory=True)
        for source in original.glob("*.mjs"):
            shutil.copyfile(source, worker / source.name)
        raw_path = worker / "raw.mjs"
        raw = raw_path.read_text()
        for key, value in limits.items():
            if key == "dimension":
                raw, count = re.subn(r"width>8192\|\|height>8192",
                                     f"width>{value}||height>{value}", raw)
            elif key == "icc":
                # Exercise the explicit retention/copy bound, not a decoder
                # setting that may round/clamp small values or discard profiles.
                # Keep the actual production WASM policy/resource configuration.
                assert type(value) is int and 0 < value <= 64 * 1024
                icc_path = worker / "icc.mjs"
                icc, count = re.subn(r"data.length>64\*1024", f"data.length>{value}",
                                     icc_path.read_text())
                icc_path.write_text(icc)
            else:
                assert key in {"source", "jpeg", "candidates", "markers", "headers", "scan"}
                raw, count = re.subn(r"\b" + key + r":[0-9*]+", f"{key}:{value}", raw, count=1)
            assert count == 1, f"worker limit seam changed: {key}"
        raw_path.write_text(raw)
        monkeypatch.setattr(preview_process, "WORKER_PATH", worker / "decoder.mjs")
    return lower
