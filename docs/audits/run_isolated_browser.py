"""Run production Playwright with fresh suite storage, preserving prior tests.

Usage: NODE22=/path/to/node .venv/bin/python docs/audits/run_isolated_browser.py
       /absolute/evidence/path [test-file ...]
No production build or user data cleanup. Retain this run's storage as evidence.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1]).resolve()
OUT.mkdir(parents=True, exist_ok=True)
STORE = ROOT / ".local-data/browser-tests"
PRESERVED = STORE.with_name("browser-tests-preserved-" + uuid.uuid4().hex)
if STORE.is_symlink() or (STORE.exists() and not STORE.is_dir()):
    raise SystemExit("Refusing non-directory or symlink test storage")
if (OUT / "storage").exists():
    raise SystemExit("Use a fresh evidence directory; storage already exists")
with socket.socket() as probe:
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    probe.bind(("127.0.0.1", 8000))


def manifest(folder):
    if not folder.exists():
        return None
    values = {}
    for directory, dirs, files in os.walk(folder, followlinks=False):
        for name in sorted(files + dirs):
            path = Path(directory) / name
            key = str(path.relative_to(folder))
            if path.is_symlink():
                values[key] = {"symlink": os.readlink(path)}
            elif path.is_file():
                with path.open("rb") as source:
                    values[key] = hashlib.file_digest(source, "sha256").hexdigest()
    return values


node = os.environ.get("NODE22") or shutil.which("node")
if not node:
    raise SystemExit("Node runtime missing")
version = subprocess.check_output([node, "--version"], text=True).strip()
if not version.startswith("v22."):
    raise SystemExit("Use the CI Node 22 runtime, found " + version)
env = dict(os.environ)
env["PATH"] = str(Path(node).parent) + os.pathsep + env.get("PATH", "")
env["CI"] = "1"
env["REUSE_LAYOUT_EVIDENCE"] = str(OUT / "layout")
env.pop("RAW_STUDIO_URL", None)
env.pop("RAW_STUDIO_TEST_DATA_DIR", None)
report = {"node": version, "prior_storage": str(STORE), "preserved_path": str(PRESERVED),
          "before": manifest(STORE), "bundle_before": manifest(ROOT / "frontend/dist")}
if STORE.exists():
    STORE.rename(PRESERVED)
try:
    command = [node, str(ROOT / "e2e/node_modules/@playwright/test/cli.js"), "test", "-c",
               str(ROOT / "e2e/playwright.config.js"), *sys.argv[2:], "--reporter=json",
               "--output=" + str(OUT / "playwright")]
    report["command"] = command
    with (OUT / "browser.json").open("w") as stdout, (OUT / "browser.err").open("w") as stderr:
        process = subprocess.Popen(command, cwd=ROOT, env=env, stdout=stdout, stderr=stderr, start_new_session=True)
        try:
            report["exit_code"] = process.wait(timeout=1500)
        except BaseException:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=15)
            raise
finally:
    # Refuse to swap storage beneath a surviving server after abnormal cleanup.
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", 8000))
        except OSError as error:
            (OUT / "isolation.json").write_text(json.dumps({**report, "port_free": False, "restore_pending": True}, indent=2))
            raise RuntimeError("Owned service still listening; prior storage remains preserved") from error
    # Only the newly created test store is moved; nothing is deleted.
    if STORE.exists():
        STORE.rename(OUT / "storage")
    if PRESERVED.exists():
        PRESERVED.rename(STORE)
    report["after"] = manifest(STORE)
    report["bundle_after"] = manifest(ROOT / "frontend/dist")
    report["preserved_equal"] = report["before"] == report["after"]
    report["bundle_equal"] = report["bundle_before"] == report["bundle_after"]
    try:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(("127.0.0.1", 8000))
        report["port_free"] = True
    except OSError:
        report["port_free"] = False
    (OUT / "isolation.json").write_text(json.dumps(report, indent=2) + "\n")
    if not report["preserved_equal"] or not report["bundle_equal"] or not report["port_free"]:
        raise RuntimeError("Isolation/bundle/cleanup check failed; inspect evidence")
print(json.dumps({k: report[k] for k in ("exit_code", "preserved_equal", "bundle_equal", "port_free")}))
raise SystemExit(report["exit_code"])
