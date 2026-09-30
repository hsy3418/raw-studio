"""Observe the real orientation fixture's stat checks; not an acceptance test.

The wrapped stat_identity runs only AFTER both real fstat snapshots were taken,
so collecting them does not insert sleeps/utime between the read and mutation.
Expected 'DID NOT RAISE' outcomes are reported, not converted to suite passes:
CI runs the ordinary parametrized pytest immediately after this diagnostic.
The pre-fix run measured natural timestamp collisions; after the fixture's
explicit mtime correction this reports that corrected fixture's stat changes.
"""
import json
import platform
import subprocess
import tempfile
from pathlib import Path

import pytest
from raw_studio import browsing_previews
from test_browsing_orientation import test_source_rechecked_even_on_metadata_fallback

FIELDS = ("st_dev", "st_ino", "st_size", "st_mtime_ns", "st_ctime_ns")


def main():
    print("timestamp_probe_environment=" + json.dumps({
        "kernel": platform.release(), "platform": platform.platform(),
        "python": platform.python_version(), "temporary_directory": tempfile.gettempdir(),
        "filesystem": subprocess.run(
            ["stat", "-f", "-c", "%T", tempfile.gettempdir()],
            check=True, capture_output=True, text=True,
        ).stdout.strip(),
    }), flush=True)
    original_identity = browsing_previews.stat_identity
    results = []
    for supported in (True, False):
        for iteration in range(40):
            snapshots = []

            def observe(info, snapshots=snapshots):
                snapshots.append({field: getattr(info, field) for field in FIELDS})
                return original_identity(info)

            with tempfile.TemporaryDirectory(prefix="raw-ci-stat-probe-") as directory:
                with pytest.MonkeyPatch.context() as monkeypatch:
                    monkeypatch.setattr(browsing_previews, "stat_identity", observe)
                    try:
                        test_source_rechecked_even_on_metadata_fallback(
                            Path(directory), monkeypatch, "edit", 409, supported,
                        )
                        outcome = "detected_409"
                    except pytest.fail.Exception as error:
                        if "DID NOT RAISE" not in str(error):
                            raise
                        outcome = "missed_same_size_edit"
                assert len(snapshots) == 2, snapshots
                assert (Path(directory) / "photo.cr2").read_bytes().startswith(b"XX")
            record = {"supported": supported, "iteration": iteration, "outcome": outcome,
                      "before": snapshots[0], "after": snapshots[1],
                      "identity_equal": snapshots[0] == snapshots[1]}
            results.append(record)
            if iteration < 3:
                print("timestamp_probe_sample=" + json.dumps(record), flush=True)
    summary = {"samples": len(results),
               "unchanged_identity": sum(r["identity_equal"] for r in results),
               "missed_same_size_edits": sum(r["outcome"] == "missed_same_size_edit" for r in results),
               "detected_edits": sum(r["outcome"] == "detected_409" for r in results)}
    print("timestamp_probe_summary=" + json.dumps(summary), flush=True)


if __name__ == "__main__":
    main()
