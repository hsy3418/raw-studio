"""Isolated real-CR2 detail cache probe; no production edits or user storage.
Run: .venv/bin/python backend/benchmarks/performance_review.py --output PATH
Cold = app source cache cleared, not OS caches; two copied files of one scene.
"""
import argparse
import asyncio
import hashlib
import json
import math
import os
import platform
import shutil
import statistics
import sys
import tempfile
import threading
import time
from collections import Counter
from pathlib import Path


def summary(values):
    ordered = sorted(values)
    return {"count": len(values), "median_ms": statistics.median(values),
            "p95_ms": ordered[math.ceil(.95 * len(values)) - 1], "samples_ms": values}


def rss():
    # Linux current resident pages, not ru_maxrss's lifetime high-water mark.
    if Path('/proc/self/statm').exists():
        return int(Path('/proc/self/statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE')
    return None


async def measure(storage, photos, repeats):
    import httpx
    import rawpy
    from raw_studio import source_cache
    from raw_studio.app import create_app
    native = rawpy.RawPy
    decode = source_cache.decode
    counts = Counter()

    class ObservedRaw:
        def __enter__(self):
            self.raw = native()
            return self
        def __exit__(self, *args):
            self.raw.close()
        def __getattr__(self, name):
            value = getattr(self.raw, name)
            if name not in {'open_file', 'unpack', 'postprocess'}:
                return value
            def observed(*args, **kwargs):
                counts[name] += 1
                return value(*args, **kwargs)
            return observed

    def observed_decode(*args, **kwargs):
        counts['source_cache_decode'] += 1
        return decode(*args, **kwargs)

    rawpy.RawPy = ObservedRaw
    source_cache.decode = observed_decode
    app = create_app(storage)
    cache = app.state.source_cache
    results = {'requests': [], 'preparation': []}
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://127.0.0.1:8000', timeout=120) as client:
            response = await client.post('/api/folders', json={'path': str(photos)})
            response.raise_for_status()
            folder_id = response.json()['id']
            records = []
            for name in ['A.CR2', 'B.CR2']:
                start = time.perf_counter()
                response = await client.post(f'/api/folders/{folder_id}/open', json={'path': name})
                response.raise_for_status()
                records.append(response.json())
                results['preparation'].append({'name': name, 'ms': (time.perf_counter()-start)*1000, 'status': response.status_code})
            async def request(label, record, pair):
                counts.clear()
                initial = rss()
                observed_rss = [initial] if initial is not None else []
                stop = threading.Event()
                def sample():
                    while not stop.wait(.02):
                        value = rss()
                        if value is not None:
                            observed_rss.append(value)
                thread = threading.Thread(target=sample)
                thread.start()
                start = time.perf_counter()
                try:
                    response = await client.post(f'/api/images/{record["id"]}/detail', json={'x': 1000, 'y': 1000, 'width': 512, 'height': 512})
                    response.raise_for_status()
                    elapsed = (time.perf_counter()-start)*1000
                    data = response.json()
                    assert data['width'] == data['height'] == 512
                finally:
                    stop.set(); thread.join()
                results['requests'].append({'phase': label, 'pair': pair, 'name': record['filename'], 'ms': elapsed,
                    'status': response.status_code, 'response_bytes': len(response.content),
                    'counts': {key: counts[key] for key in ['source_cache_decode','open_file','unpack','postprocess']},
                    'cache_bytes': sum(p.stat().st_size for p in cache.directory.rglob('*') if p.is_file()),
                    'cache_files': sorted(p.name for p in cache.directory.rglob('*') if p.is_file()),
                    'rss_before_bytes': initial, 'rss_after_bytes': rss(), 'sampled_peak_rss_bytes': max(observed_rss, default=None)})
            for pair in range(repeats):
                cache.discard(remove=True)
                for record in records:
                    await request('cold_pair', record, pair)
                # A/B repeated after A/B: "warm pair" is workload-warm, not guaranteed cache hit.
                for record in records:
                    await request('warm_alternating_pair', record, pair)
                for _ in range(2):
                    await request('same_B_warm', records[1], pair)
            results['summary'] = {phase: summary([r['ms'] for r in results['requests'] if r['phase']==phase])
                                  for phase in ['cold_pair','warm_alternating_pair','same_B_warm']}
            results['pair_summary'] = {phase: summary([sum(r['ms'] for r in results['requests'] if r['phase']==phase and r['pair']==i) for i in range(repeats)])
                                      for phase in ['cold_pair','warm_alternating_pair']}
            results['decode_totals'] = {phase: sum(r['counts']['postprocess'] for r in results['requests'] if r['phase']==phase) for phase in results['summary']}
    finally:
        cache.discard(remove=True)
        rawpy.RawPy = native
        source_cache.decode = decode
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--repeats', type=int, default=3)
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(repo/'backend'))
    fixture = repo/'test-data/cr2/single/1P5A4470.CR2'
    digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
    start_load = os.getloadavg()
    with tempfile.TemporaryDirectory(prefix='raw-studio-detail-review-') as directory:
        scratch = Path(directory)
        os.environ['RAW_STUDIO_DATA_DIR'] = str(scratch/'bootstrap')
        photos = scratch/'photos'; photos.mkdir()
        for name in ['A.CR2','B.CR2']:
            shutil.copyfile(fixture, photos/name)
        result = asyncio.run(measure(scratch/'managed', photos, args.repeats))
        result['copies_unchanged'] = all(hashlib.sha256(p.read_bytes()).hexdigest()==digest for p in photos.iterdir())
    result['original_unchanged'] = hashlib.sha256(fixture.read_bytes()).hexdigest()==digest
    import rawpy
    result['environment'] = {'platform': platform.platform(), 'python': sys.version, 'rawpy':rawpy.__version__,
        'libraw':rawpy.libraw_version, 'cpu_count':os.cpu_count(), 'load_start':start_load,'load_end':os.getloadavg(),
        'omp_num_threads':os.environ.get('OMP_NUM_THREADS'), 'fixture_sha256':digest, 'fixture_bytes':fixture.stat().st_size,
        'scope':'Linux in-process ASGI HTTP, serial 512x512 detail on two linked copies of one actual Canon CR2 scene; no concurrent browser/server or full suite; OS caches not flushed; RSS includes service/native allocations and mapped cache; sampled peak is 20ms sampling, not exact peak. Not Mac or multiple-scene quality evidence.'}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps({key:result[key] for key in ['summary','pair_summary','decode_totals','original_unchanged','copies_unchanged']},indent=2))

if __name__ == '__main__':
    main()
