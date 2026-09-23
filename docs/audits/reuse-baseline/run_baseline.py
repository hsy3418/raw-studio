"""Run the existing unmodified probes serially; add health/RSS/cleanup evidence."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(__file__).resolve().parent
NODE = '/tmp/raw-folder-node22/node_modules/node/bin/node'


def hashes():
    return {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted((ROOT / 'frontend/dist').rglob('*')) if p.is_file()}


def scratch():
    return sorted(str(p) for pattern in ['raw-studio-browser-review-*', 'raw-studio-detail-review-*']
                  for p in Path('/tmp').glob(pattern))


def main():
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(('127.0.0.1', 8000))
    result = {'bundle_before': hashes(), 'scratch_before': scratch(), 'rss_samples': [],
              'rss_scope': 'Linux uvicorn process current RSS sampled every 20ms; excludes browser and child decoders; sampled peak is not a hard bound',
              'commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()}
    for label, command in [
        ('backend', [str(ROOT / '.venv/bin/python'), 'backend/benchmarks/performance_review.py', '--output', str(OUT / 'detail.json')]),
        ('browser', [NODE, 'docs/audits/performance_review.mjs', str(OUT)]),
    ]:
        with (OUT / f'{label}-stdout.log').open('w') as log:
            process = subprocess.Popen(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
            result[label + '_pid'] = process.pid
            stop = threading.Event()
            def monitor():
                checked = False
                while not stop.wait(.02):
                    if label != 'browser':
                        continue
                    try:
                        children = Path(f'/proc/{process.pid}/task/{process.pid}/children').read_text().split()
                        for pid in children:
                            cmd = Path(f'/proc/{pid}/cmdline').read_bytes()
                            if b'uvicorn' not in cmd:
                                continue
                            result['server_pid'] = int(pid)
                            rss = int(Path(f'/proc/{pid}/statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE')
                            result['rss_samples'].append({'monotonic_s': time.monotonic(), 'rss_bytes': rss})
                            if not checked:
                                try:
                                    health = {}
                                    for route in ['/api/health', '/']:
                                        with urllib.request.urlopen('http://127.0.0.1:8000' + route, timeout=.2) as response:
                                            body = response.read().decode()
                                            health[route] = {'status': response.status, 'body': body}
                                    result['health'] = health
                                    checked = True
                                except OSError:
                                    pass
                    except (FileNotFoundError, ProcessLookupError):
                        pass
            thread = threading.Thread(target=monitor)
            thread.start()
            try:
                result[label + '_exit'] = process.wait(timeout=240)
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=15)
                stop.set()
                thread.join()
        if result[label + '_exit']:
            break
    result['bundle_after'] = hashes()
    result['bundle_unchanged'] = result['bundle_before'] == result['bundle_after']
    result['scratch_after'] = scratch()
    result['scratch_restored'] = result['scratch_before'] == result['scratch_after']
    result['server_pid_gone'] = not Path(f'/proc/{result.get("server_pid", 0)}').exists()
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(('127.0.0.1', 8000))
        result['port_8000_free'] = True
    values = [s['rss_bytes'] for s in result['rss_samples']]
    result['rss_summary'] = {'samples': len(values), 'max_bytes': max(values, default=0), 'last_bytes': values[-1] if values else None}
    (OUT / 'baseline-execution.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({k: v for k, v in result.items() if k != 'rss_samples'}, indent=2))
    assert result.get('backend_exit') == result.get('browser_exit') == 0
    assert result['bundle_unchanged'] and result['scratch_restored'] and result['server_pid_gone']


if __name__ == '__main__':
    main()
