"""Run only comparison.spec.js on a private production server; never rebuild.
.venv/bin/python docs/audits/run_comparison_check.py --expect-red
Override NODE22 environment variable if the local Node 22 path differs.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expect-red', action='store_true')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    output = (args.output or root/'docs/audits/comparison-baseline').resolve()
    output.mkdir(parents=True, exist_ok=True)
    node = os.environ.get('NODE22', '/tmp/raw-folder-node22/node_modules/node/bin/node')
    def hashes():
        return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((root/'frontend/dist').rglob('*')) if p.is_file()}
    before = hashes()
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 8000))
    with tempfile.TemporaryDirectory(prefix='raw-studio-comparison-check-') as directory:
        env = dict(os.environ, RAW_STUDIO_DATA_DIR=directory, RAW_STUDIO_TEST_DATA_DIR=directory, RAW_STUDIO_URL='http://127.0.0.1:8000', NO_COLOR='1')
        with (output/'comparison-server.log').open('w') as log:
            server = subprocess.Popen([str(root/'.venv/bin/python'), '-m', 'uvicorn', 'raw_studio.app:app', '--host', '127.0.0.1', '--port', '8000'], cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                for _ in range(100):
                    assert server.poll() is None, 'server exited'
                    try:
                        with urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=1) as response:
                            if response.status == 200:
                                break
                    except OSError:
                        time.sleep(.1)
                else:
                    raise RuntimeError('health not ready')
                command = [node, str(root/'e2e/node_modules/@playwright/test/cli.js'), 'test', '--config', 'e2e/playwright.config.js', 'comparison.spec.js', '--workers=1', '--output', str(output/'comparison-red'), '--reporter=json']
                run = subprocess.run(command, cwd=root, env=env, capture_output=True, text=True, timeout=120)
                (output/'comparison-playwright.json').write_text(run.stdout)
                (output/'comparison-stderr.log').write_text(run.stderr)
                report = json.loads(run.stdout)
            finally:
                server.terminate()
                try:
                    server.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    server.kill(); server.wait()
        expected_missing = ('Compare selected' in run.stdout and 'element(s) not found' in run.stdout and 'toBeEnabled' in run.stdout)
        result = {'exit_code':run.returncode, 'stats': report['stats'], 'expected_missing_compare_selected': expected_missing,
                  'bundle_before':before, 'bundle_after':hashes(), 'bundle_unchanged':before==hashes(),
                  'server_closed':server.poll() is not None, 'command':command,
                  'tracked_diff':subprocess.check_output(['git','diff','--name-only','HEAD'],cwd=root,text=True)}
        (output/'red.json').write_text(json.dumps(result,indent=2)+'\n')
        print(json.dumps(result,indent=2))
        assert result['bundle_unchanged'] and not result['tracked_diff']
        if args.expect_red:
            assert run.returncode == 1 and expected_missing and report['stats']['unexpected']==1, 'not the intended behavioral RED'
        else:
            assert run.returncode == 0

if __name__ == '__main__':
    main()
