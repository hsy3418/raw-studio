"""Serialized final browser suite, unchanged probes, and batch feature audit."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1]).resolve()
OUT.mkdir(parents=True, exist_ok=False)
NODE = "/tmp/raw-folder-node22/node_modules/node/bin/node"
PYTHON = ROOT / ".venv/bin/python"
env = dict(os.environ)
env["NODE22"] = NODE
env["PATH"] = str(Path(NODE).parent) + os.pathsep + env.get("PATH", "")

print("Running complete production browser suite", flush=True)
subprocess.run([str(PYTHON), "docs/audits/run_isolated_browser.py", str(OUT / "browser")],
               cwd=ROOT, env=env, check=True)
print("Running unchanged before/after probes", flush=True)
base = OUT / "unchanged"
base.mkdir()
probe = runpy.run_path(str(ROOT / "docs/audits/reuse-baseline/run_baseline.py"))
probe["main"].__globals__["OUT"] = base
probe["main"]()
print("Running batch-specific real-browser audit", flush=True)
with (OUT / "feature-runner.log").open("w") as log:
    subprocess.run([NODE, "docs/audits/batch_export_review.mjs", str(OUT / "feature"), "--shots"],
                   cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
result = {
    "browser": json.loads((OUT / "browser/browser.json").read_text())["stats"],
    "feature_complete": json.loads((OUT / "feature/batch-export.json").read_text())["complete"],
    "unchanged": json.loads((base / "baseline-execution.json").read_text())["bundle_unchanged"],
}
assert result["feature_complete"] and result["unchanged"]
(OUT / "pipeline.json").write_text(json.dumps(result, indent=2) + "\n")
print(json.dumps(result), flush=True)
