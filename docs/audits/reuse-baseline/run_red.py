"""Run the finite edit-reuse tracer against the unchanged production bundle."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request
from run_baseline import ROOT, OUT, NODE, hashes


def get(route):
    with urllib.request.urlopen('http://127.0.0.1:8000' + route, timeout=2) as response:
        return {'status': response.status, 'body': response.read().decode()}


def main():
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(('127.0.0.1', 8000))
    result: dict = {'bundle_before': hashes()}
    with tempfile.TemporaryDirectory(prefix='raw-studio-edit-reuse-red-') as directory:
        result['scratch'] = directory
        env = dict(os.environ, RAW_STUDIO_DATA_DIR=directory, RAW_STUDIO_TEST_DATA_DIR=directory,
                   RAW_STUDIO_URL='http://127.0.0.1:8000', NO_COLOR='1')
        with (OUT / 'red-server.log').open('w') as log:
            server = subprocess.Popen([str(ROOT / '.venv/bin/python'), '-m', 'uvicorn', 'raw_studio.app:app',
                                       '--host', '127.0.0.1', '--port', '8000'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
            result['server_pid'] = server.pid
            try:
                for _ in range(100):
                    assert server.poll() is None, 'server exited'
                    try:
                        result['health'] = get('/api/health')
                        break
                    except OSError:
                        time.sleep(.1)
                else:
                    raise RuntimeError('health not ready')
                result['production_route'] = get('/')
                command = [NODE, str(ROOT / 'e2e/node_modules/@playwright/test/cli.js'), 'test', '--config',
                           'e2e/playwright.config.js', 'edit-reuse.spec.js', '--workers=1', '--output',
                           str(OUT / 'edit-reuse-red'), '--reporter=json']
                run = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, timeout=90)
                (OUT / 'edit-reuse-playwright.json').write_text(run.stdout)
                (OUT / 'edit-reuse-stderr.log').write_text(run.stderr)
                report = json.loads(run.stdout)
                result.update(exit_code=run.returncode, stats=report['stats'], command=command,
                              expected_missing_button=all(s in run.stdout for s in ['Edit reuse', 'element(s) not found', 'toBeVisible', '2000ms']))
                result['catalog_after_cleanup'] = json.loads(get('/api/images')['body'])
            finally:
                server.terminate()
                try:
                    server.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
                result['server_closed'] = server.poll() is not None
    result['scratch_removed'] = not Path(directory).exists()
    result['server_pid_gone'] = not Path(f'/proc/{server.pid}').exists()
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(('127.0.0.1', 8000))
        result['port_8000_free'] = True
    result['bundle_after'] = hashes()
    result['bundle_unchanged'] = result['bundle_before'] == result['bundle_after']
    result['tracked_diff'] = subprocess.check_output(['git', 'diff', '--name-only', 'HEAD'], cwd=ROOT, text=True)
    (OUT / 'red.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result, indent=2))
    assert result['bundle_unchanged'] and not result['tracked_diff']
    assert result['exit_code'] == 1 and result['expected_missing_button'] and result['stats']['unexpected'] == 1
    assert result['stats']['expected'] == result['stats']['skipped'] == result['stats']['flaky'] == 0
    assert result['catalog_after_cleanup'] == [] and result['scratch_removed'] and result['server_pid_gone']


if __name__ == '__main__':
    main()
