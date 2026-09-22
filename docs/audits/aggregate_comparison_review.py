"""Aggregate serialized baseline/after audit outputs; no measurement data invented."""
from pathlib import Path
import hashlib
import json
import math
import os
import socket
import statistics
import subprocess

ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / 'docs/audits'
OUT = AUDIT / 'comparison-after'

def read(dir, name):
    return json.loads((AUDIT / dir / name).read_text())

def delta(before, after):
    return {'before': before, 'after': after, 'delta': after-before,
            'percent': (after-before)/before*100 if before else None}

def summary(values):
    return {'n':len(values), 'samples_ms':values, 'median_ms':statistics.median(values),
            'p95_ms':sorted(values)[math.ceil(len(values)*.95)-1]}

b = read('comparison-baseline', 'browser.json')
a = read('comparison-after', 'browser.json')
bd = read('comparison-baseline', 'detail.json')
ad = read('comparison-after', 'detail.json')
c = read('comparison-after', 'comparison.json')
assert not a.get('failure') and not c.get('failure')
assert len(a['samples']) == len(b['samples']) == 75
assert len(ad['requests']) == len(bd['requests']) == 18
assert len(c['runs']) == 4
assert a['serverClosed'] and c['serverClosed'] and c['scratchRemoved']
assert a['environment']['bundleAfter'] == c['environment']['sourcesBefore']['frontend/dist/assets']
assert c['environment']['sourcesUnchanged']
final_hashes = {directory: {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                           for p in (ROOT/directory).iterdir() if p.is_file()}
                for directory in c['environment']['sourcesAfter']}
assert final_hashes == c['environment']['sourcesAfter']
swap_matches = []
for run in c['runs']:
    last = {}
    for request in run['requests']:
        if not request['path'].endswith('/detail'):
            continue
        if request['phase'] == 'swap':
            swap_matches.append(last.get(request['path']) == request['body'])
        last[request['path']] = request['body']
assert len(swap_matches) == 8 and all(swap_matches)
base = {(r['width'],r['flow']):r for r in b['summary']}
browser_deltas = [{'width':r['width'],'flow':r['flow'],'count':r['count'],
                   'median_ms':delta(base[r['width'],r['flow']]['median_ms'],r['median_ms']),
                   'p95_ms':delta(base[r['width'],r['flow']]['p95_ms'],r['p95_ms'])}
                  for r in a['summary']]
def browser_counts(data):
    return {'samples':len(data['samples']), 'raw_requests':sum(len(v['requests']) for v in data['viewports']),
            'thumbnail_requests':sum(v['requestSummary']['thumbnailRaw'] for v in data['viewports']),
            'pageerrors':sum(len(v['errors']) for v in data['viewports']),
            'console_errors':sum(len(v['consoleErrors']) for v in data['viewports']),
            'failed_requests':sum(len(v['failed']) for v in data['viewports'])}

def detail_resources(data):
    return {'request_count':len(data['requests']), 'all_cache_bytes_observed':sorted({r['cache_bytes'] for r in data['requests']}),
            'max_cache_bytes':max(r['cache_bytes'] for r in data['requests']),
            'sampled_peak_rss_bytes':max(r['sampled_peak_rss_bytes'] for r in data['requests']),
            'rss_after_min_bytes':min(r['rss_after_bytes'] for r in data['requests']),
            'rss_after_max_bytes':max(r['rss_after_bytes'] for r in data['requests'])}

raw=c['runs'][0]
warm=summary([s['ms'] for s in raw['samples'] if s['flow'].startswith('warm_linked_burst')])
all_comparison_requests=[r for run in c['runs'] for r in run['requests']]
comparison_counts={'raw':len(all_comparison_requests),
                   'preview':sum(r['path'].endswith('/preview') for r in all_comparison_requests),
                   'detail':sum(r['path'].endswith('/detail') for r in all_comparison_requests),
                   'http409':sum(r.get('status')==409 for r in all_comparison_requests),
                   'http503_injected':sum(r.get('status')==503 for r in all_comparison_requests),
                   'pageerrors':sum(len(r['pageErrors']) for r in c['runs']),
                   'console_errors_injected':sum(len(r['consoleErrors']) for r in c['runs']),
                   'failed_requests_intentional_exit_abort':sum(len(r['failed']) for r in c['runs']),
                   'max_render_inflight':max(r['maxInFlight'] for r in c['runs']),
                   'max_detail_inflight':max(r['maxDetailInFlight'] for r in c['runs'])}
assert comparison_counts['raw']==sum(run['requestSummary']['raw'] for run in c['runs'])
assert comparison_counts['max_render_inflight']==comparison_counts['max_detail_inflight']==1
assert comparison_counts['http409']==comparison_counts['pageerrors']==0
assert all(run['libraryStateBefore']==run['libraryStateAfter'] for run in c['runs'])
assert all(run['geometry']['beforeEntry']['scrollY']==run['geometry']['return']['scrollY'] for run in c['runs'])
assert all(run['geometry']['return']['focus']['text']=='Compare selected' for run in c['runs'])
pixels=[image for run in c['runs'] for pane in run['geometry']['detail']['panes'] for image in pane['images']]
assert len(pixels)==8
assert all(i['naturalWidth']==i['rect']['width'] and i['naturalHeight']==i['rect']['height'] for i in pixels)
assert all(r['body']['width']<=1024 and r['body']['height']<=1024 for r in all_comparison_requests if r['path'].endswith('/detail'))
assert c['resources']['maxSampledPayloadAndStagingBytes']<=600000000+4096

sock=socket.socket();sock.settimeout(1);port_closed=sock.connect_ex(('127.0.0.1',8000))!=0;sock.close()
assert port_closed, 'An owner must release port 8000 before finalizing audit'
owned_pid=c['serverPid']
assert not Path(f'/proc/{owned_pid}').exists()
cleanup={'loopback_8000_closed':port_closed,'comparison_pid':owned_pid,'comparison_pid_gone':True,
         'baseline_browser_server_closed':a['serverClosed'],'comparison_server_closed':c['serverClosed'],
         'comparison_scratch_removed':c['scratchRemoved'],'detail_storage_scope':'TemporaryDirectory context exited normally'}

res_b,res_a=detail_resources(bd),detail_resources(ad)
aggregate={'environment':{'backend':ad['environment'],'browser':{k:v for k,v in a['environment'].items() if not k.startswith('bundle')},
                          'comparison':{k:v for k,v in c['environment'].items() if not k.startswith('sources')}},
           'baseline_browser_counts':browser_counts(b),'after_browser_counts':browser_counts(a),
           'browser_deltas':browser_deltas,
           'actual_import_ms':delta(b['actualImport']['ms'],a['actualImport']['ms']),
           'detail_phase_deltas':{phase:{metric:delta(bd['summary'][phase][metric],ad['summary'][phase][metric]) for metric in ['median_ms','p95_ms']} for phase in ad['summary']},
           'detail_pair_deltas':{phase:{metric:delta(bd['pair_summary'][phase][metric],ad['pair_summary'][phase][metric]) for metric in ['median_ms','p95_ms']} for phase in ad['pair_summary']},
           'native_postprocess_counts':{'before':bd['decode_totals'],'after':ad['decode_totals']},
           'detail_resources':{'before':res_b,'after':res_a,'deltas':{k:delta(res_b[k],res_a[k]) for k in ['max_cache_bytes','sampled_peak_rss_bytes','rss_after_min_bytes','rss_after_max_bytes']}},
           'comparison_counts':comparison_counts,'raw_comparison_warm_burst':warm,'comparison_resources':c['resources'],
           'screenshots':len(list(OUT.glob('*.png'))),
           'sources_unchanged':c['environment']['sourcesUnchanged'], 'raw_original_and_copies_unchanged':all([a['originalUnchanged'],ad['original_unchanged'],ad['copies_unchanged'],c['originalUnchanged'],c['sourceCopiesUnchanged']]),
           'bundle_hashes':a['environment']['bundleAfter'],
           'harness_sha256':{name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in ['backend/benchmarks/performance_review.py','docs/audits/performance_review.mjs','docs/audits/comparison_performance_review.mjs']},
           'cleanup':cleanup,
           'verification':{'baseline_samples_matched':75,'backend_requests_matched':18,'comparison_runs':4,'one_to_one_image_rectangles':len(pixels),'regions_at_most_1024':True,'return_state_scroll_focus_match':True}}
(OUT/'aggregate.json').write_text(json.dumps(aggregate,indent=2)+'\n')

fmt=lambda n:f'{n:.2f}'
lines=['# Comparison after: performance and exploratory UX review', '',
       '## Outcome / delivery gate', '',
       '**No reproducible introduced functional regression was found in the exercised baseline and comparison workflows.** This is a scoped audit, not a declaration that all UX is friction-free or a substitute for the final browser suite/CI. New comparison friction and pre-existing findings are separated below. No application source edits, builds, commits, pushes, full RAW exports, or user-storage cleanup were performed.', '',
       'The unchanged baseline harnesses ran serially: backend `performance_review.py` first, then browser `performance_review.mjs`. The finite comparison-specific browser probe ran afterward on the same production bundle. Source/bundle hashes, every request, timing samples, cache slots, and cleanup assertions are retained in JSON. `aggregate.json` and all deltas in this report are computed by `docs/audits/aggregate_comparison_review.py`.', '',
       '## Environment and measurement limits', '',
       f"Linux ARM64 `{ad['environment']['platform']}`, 16 logical CPUs; Python 3.12.3, rawpy 0.27.1, LibRaw 0.22.1; Node {a['environment']['node']}, Chromium {a['environment']['chromium']}. Headless DPR1, 1440×900 / 390×844 / 1280×720. **Not Mac, physical-phone, touch-ergonomics, screen-reader, or image-quality evidence.** No deliberate concurrent heavy tests; unrelated host services, CPU frequency and OS/disk caches are uncontrolled.", '',
       f"Backend load start/end: {ad['environment']['load_start']} / {ad['environment']['load_end']}; baseline-workflow browser: {a['environment']['loadStart']} / {a['environment']['loadEnd']}; comparison: {c['environment']['loadStart']} / {c['environment']['loadEnd']}.", '',
       'Baseline browser fixture/order is unchanged: 12 generated 960×640 PNG imports, one actual Canon UI import, 3 repeats per viewport, fresh browser context per viewport/shared server cache, synthetic edits retained across viewport runs. Timers finish at DOM/image readiness, not compositor paint. p95 uses nearest rank and is the maximum for n=3/6, not a stable tail estimate. Browser RAW detail mixes cold/warm requests and viewport-dependent region sizes; it is not comparable to fixed 512×512 backend requests. Keeping both entries means the later viewport RAW requests now remain warm instead of being evicted by the synthetic photograph.', '',
       '## Comparable baseline-workflow timings', '',
       '| Viewport width | Flow | Before median / p95 ms | After median / p95 ms | Median Δ ms (%) | n |',
       '|---:|---|---:|---:|---:|---:|']
for row in browser_deltas:
    if row['count']!=3:continue
    m,q=row['median_ms'],row['p95_ms']
    lines.append(f"| {row['width']} | {row['flow']} | {fmt(m['before'])} / {fmt(q['before'])} | {fmt(m['after'])} / {fmt(q['after'])} | {m['delta']:+.2f} ({m['percent']:+.2f}%) | 3 |")
lines += ['',f"Actual Canon UI import: {fmt(a['actualImport']['ms'])} ms (before {fmt(b['actualImport']['ms'])}, n=1). RAW Develop per viewport: "+', '.join(f"{r['width']}: {fmt(r['median_ms'])} ms" for r in a['summary'] if r['flow']=='raw_develop')+'. All retries and individual samples are retained; n=1 recovery values are not repeat-performance claims.', '',
          '**Watch, not a proven introduced regression:** Back-to-Library median rose on desktop/short laptop while p95 stayed essentially unchanged. Desktop raw samples before `[45.07,21.64,19.73]` → after `[44.87,35.55,20.41]` ms; short laptop `[49.91,19.98,18.90]` → `[50.23,34.35,20.03]`. Three samples do not distinguish a frame-scheduling variation from a small real change. Short-laptop Library-load median also rose; retain as a repeat-measurement watch item, not a fabricated gate failure. Search/culling/Develop/detail request counts and exact Library layout are unchanged.', '',
          f"Traffic is exactly **{aggregate['after_browser_counts']['raw_requests']} raw requests / {aggregate['after_browser_counts']['thumbnail_requests']} thumbnail requests**, unchanged from baseline: each viewport 93 requests, 55 raw thumbnails / 13 unique paths. Search+culling make zero thumbnail/preview/detail requests; each reload still makes one active-image preview POST. Zero page errors, zero transport failures, nine intentional console 503s (classification/save/detail). Culling, Enter-to-Develop, excluded typing shortcuts, save/detail retry, and query return succeeded against the real service.", '',
          '## Comparable actual-CR2 cache experiment', '',
          'Unchanged sequence, 3 cycles: clear application source cache → A,B cold → A,B workload-warm → B,B same-image warm. Two independent linked copies of one Canon scene (5796×3870), not two scenes. OS cache not flushed. Native decode/open/unpack/postprocess instrumented only in the isolated probe process.', '',
          '| Phase | Before median / p95 ms | After median / p95 ms | After requests | Before→after native postprocess |',
          '|---|---:|---:|---:|---:|']
for phase in ad['summary']:
    old,new=bd['summary'][phase],ad['summary'][phase]
    lines.append(f"| {phase} | {fmt(old['median_ms'])} / {fmt(old['p95_ms'])} | {fmt(new['median_ms'])} / {fmt(new['p95_ms'])} | {new['count']} | {bd['decode_totals'][phase]}→{ad['decode_totals'][phase]} |")
for phase in ad['pair_summary']:
    old,new=bd['pair_summary'][phase],ad['pair_summary'][phase];change=aggregate['detail_pair_deltas'][phase]['median_ms']
    lines += ['', f"{phase} pair sums (n=3): {fmt(old['median_ms'])}→**{fmt(new['median_ms'])} ms median**, p95 {fmt(old['p95_ms'])}→{fmt(new['p95_ms'])}; Δ {change['delta']:+.2f} ms ({change['percent']:+.2f}%)."]
lines += ['',f"**All-slot cache disk usage:** {res_b['max_cache_bytes']:,}→**{res_a['max_cache_bytes']:,} bytes** maximum post-request total, including `source.npy`, `source-2.npy`, `cache.json`, `cache-2.json`. This is intentionally double one entry, not an unchanged disk claim. Browser sampled aggregate payload+NPY/staging maximum **{c['resources']['maxSampledPayloadAndStagingBytes']:,} bytes**, all files **{c['resources']['maxSampledCacheTotalBytes']:,} bytes**; shared payload/staging cap remains 600,004,096 bytes, descriptors separately bounded. Sampling is not proof of every transient budget edge; cache tests own that invariant.", '',
          f"Backend post-request RSS range **{res_a['rss_after_min_bytes']:,}–{res_a['rss_after_max_bytes']:,} bytes** (before {res_b['rss_after_min_bytes']:,}–{res_b['rss_after_max_bytes']:,}); 20ms-sampled peak **{res_a['sampled_peak_rss_bytes']:,} bytes** (before {res_b['sampled_peak_rss_bytes']:,}). Separate comparison HTTP-server sampled peak **{c['resources']['maxSampledRssBytes']:,} bytes**, {c['resources']['sampleCount']} samples. Linux `/proc/.../statm`; service/native/mapped pages included, browser renderer excluded. Samples can miss peaks; no hard memory bound or full-process-tree RSS claim. One cache mapping remains active by implementation contract; a second disk entry does not mean two active mappings.", '',
          '## Finite real-browser comparison probe', '',
          'Each run explicitly selects exactly two filtered/sorted Catalog records. One selected record leaves Compare selected disabled with a reason. Opens labeled left/right Fit → one linked 100% action loads **both** true-size details → eight-arrow linked burst → real ten-step pointer drag (synthetics) → unlink and left-only eight-arrow burst → per-pane Before → re-link → swap → return. Independent portrait 1600×2400 and landscape 2400×1600 gradients exercise unequal dimensions, not scene registration.', '',
          f"Actual Canon desktop pair: Fit {fmt(raw['samples'][0]['ms'])} ms; empty decoded-cache cold first pair 100% **{fmt(raw['samples'][1]['ms'])} ms** (n=1, 2 raw detail POSTs). Warm linked bursts **{fmt(warm['median_ms'])} / {fmt(warm['p95_ms'])} ms median/p95**, n=3, exactly 2 detail POSTs per eight-key burst. Unlinked burst {fmt(next(s['ms'] for s in raw['samples'] if s['flow']=='unlinked_burst'))} ms / 1 POST; swap {fmt(next(s['ms'] for s in raw['samples'] if s['flow']=='swap'))} ms / 2 POSTs. Real regions are 698×595 per pane, not the 512×512 backend workload. Native browser-process decode counts were not instrumented; the independent backend experiment supplies the actual decode-count evidence.", '',
          '| Synthetic viewport | Pair 100% ms | Linked keys ms / POSTs | Linked drag ms / POSTs | Unlinked keys ms / POSTs | Detail retry ms |',
          '|---|---:|---:|---:|---:|---:|']
for run in c['runs'][1:]:
    s={x['flow']:x['ms'] for x in run['samples']}
    lines.append(f"| {run['width']}×{run['height']} | {fmt(s['pair_100'])} | {fmt(s['linked_keyboard_burst'])} / 2 | {fmt(s['linked_pointer_drag'])} / 2 | {fmt(s['unlinked_keyboard_burst'])} / 1 | {fmt(s['detail_retry'])} |")
lines += ['',f"These synthetic timings are **n=1 per viewport**; first desktop decode is cold, later synthetic contexts share the warmed two-entry cache. All comparison runs combined: **{comparison_counts['raw']} raw requests, {comparison_counts['preview']} previews, {comparison_counts['detail']} details** (setup/return included). Exactly one render fetch and one detail fetch maximum in flight, zero HTTP 409s, zero uncaught errors. Nine intentional HTTP/console 503s; three intentional `net::ERR_ABORTED` preview requests from Escape during an actually-started, delayed request. No uncontrolled gesture burst or hidden Library-grid image requests while comparing. Raw phase logs include duplicates; no unique-URL undercount.", '',
          'Both panes show native image dimensions equal to CSS image rectangles at 100% (8 checked image instances: Canon plus three synthetic viewports), all requested sides ≤1024. This verifies sizing, not pixel parity against full-resolution exports. Before changes only the targeted representation and follows the photograph when swapped. Unlink leaves the other rectangle unchanged. Deliberate pane detail 503, two preview 503s, real retries, loading status, and Escape/return during a held request all recover; exiting does not resurrect comparison. The abort was held before server dispatch: no immediate native-decode interruption is claimed.', '',
          'Return preserves serialized Library state exactly, selected count=2, search, and focus on Compare selected in all four runs. ScrollY before→after is 0→0 desktop/short laptop and 33→33 mobile. This finite two-record first-page probe does not replace pagination/large-catalog return testing. All eight sampled header/pane controls are scroll-reachable and center-hit-testable at every synthetic viewport. Real Tab navigation has a visible 2px focus outline; first Tab after entry reaches Back to Library, then Swap/link/edit controls, left pane, right pane. Entry itself leaves activeElement=BODY; return focus is correct. No P/X review writes occur in comparison. Edit-left/right action activation, failed-save guards, derived-master equality, DPR2 and full-browser-suite coverage are left to the dedicated tests, not claimed from this probe.', '',
          '## Prioritized exploratory findings', '',
          '| ID | Priority / origin | Evidence and assessment |',
          '|---|---|---|',
          '| C1 | Medium / new comparison UX tradeoff | At 390×844, panes stack; initial right image viewport begins y=850.61 at scrollY=33, below the screen. Both photographs cannot be inspected together without scrolling. Each image viewport is 366×405.11; controls remain reachable with no horizontal overflow. This is allowed stacking, not a missing-control regression, but a real comparison-efficiency limitation. Consider compact/mobile navigation or a deliberate toggle model in follow-up; test touch scrolling on hardware. `comparison-390-fit-viewport.png`. |',
          '| C2 | Medium / remaining actual-RAW latency | Cache thrash is fixed, yet cold browser pair is ~4.70s and warm linked pair gestures ~0.87s for these regions. Pan feedback is not instant; loading is truthful and requests bounded. Follow-up profile native region rendering/encoding versus UI debounce before changing limits. No universal Mac target or responsiveness pass is inferred. `comparison-canon-detail.png`, raw request timestamps. |',
          '| C3 | Low / new swap reacquisition cost | Swap preserves identities, Before and coordinates but reacquires both detail regions (2 POSTs; Canon 857.18ms, synthetic ~314–320ms). This creates avoidable-feeling loading during a purely positional action. Future optimization must preserve request-key/source-generation safety; not evidence of incorrect pixels or extra gesture requests. |',
          '| W1 | Low / uncertain baseline timing change | Desktop/short-laptop Back-to-Library median and short-laptop Library-load median increased in n=3 runs while tails, requests and layout remained stable. Re-measure before declaring an introduced regression. All signed deltas are above/in JSON, not hidden behind a blanket pass. |',
          '| B2 | Medium / pre-existing, unchanged | Mobile first Library card still y=690→876.5 on fresh load, below 844px screen. Exact before/after card rectangle is unchanged. `390-library-viewport.png`. |',
          '| B3 | Low / pre-existing, unchanged | Short-laptop Library/Develop workspace density and scroll-to-footer remain; first card y=458→655. No newly clipped comparison controls at 1280×720; comparison viewport 618×414.5 per side. |',
          '| B4 | Low / pre-existing, unchanged | One active-image preview POST per Library reload despite staying in Library; search/culling are render-free. |',
          '| B5 | Low / pre-existing, unchanged | Search→first photograph remains 11 Tabs through filters; visible focus works. Comparison first-Tab recovery is usable despite BODY on entry. |',
          '',
          '**Introduced-regression gate:** no demonstrated broken baseline behavior, lost return state, overflow, incorrect linked/unlinked update, unbounded request fan-out, or unrecoverable injected error was found here. C1–C3 are measured new/remaining product friction, not silently called UX passes. Any independently reproducible introduced regression remains a fix-before-delivery gate; this audit made no app changes.', '',
          '## Evidence, integrity, and cleanup', '',
          f"{aggregate['screenshots']} PNG screenshots retained (baseline-workflow and comparison, viewport/full-page). Image analysis was attempted on `comparison-390-fit-viewport.png` but failed at provider level: `Converse ValidationException: This model does not support the temperature field`. **No visual-model inspection is claimed.** Findings are based on live DOM/CSS geometry, text, loaded image dimensions, focus, hit testing and request logs; screenshots are captured evidence, not a claim about color/scene aesthetics.", '',
          f"Original Canon SHA-256 `{ad['environment']['fixture_sha256']}`, {ad['environment']['fixture_bytes']:,} bytes. Original, managed UI import, and every linked Canon test copy remain byte-identical. Current bundle/source hashes are in `browser.json` and `comparison.json`; bundle assets:", '',
          *[f"- `{name}` — `{digest}`" for name,digest in a['environment']['bundleAfter'].items()], '',
          'Baseline backend/browser harnesses were not changed. New comparison harness initial attempt stopped on a probe strict-selector ambiguity (`output` also has status role); attempt1 JSON preserves that failure. Attempt2 completed, then the harness was strengthened to require an actual preview request before Escape and to record real Tab focus. The final `comparison.json` is the complete third run; earlier attempt JSONs are excluded from final counts/statistics. No product fix or favorable-run selection occurred.', '',
          f"All owned HTTP servers shut down; final port 8000 connection check is closed and comparison PID {owned_pid} is absent. Private temporary storage was removed; backend TemporaryDirectory exited normally. No existing app storage or user sources were cleaned. Exact cleanup readback is in `aggregate.json`.", '',
          '## Reproduce serially', '',
          '```sh',
          '.venv/bin/python backend/benchmarks/performance_review.py --output docs/audits/comparison-after/detail.json',
          '/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/performance_review.mjs docs/audits/comparison-after',
          '/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/comparison_performance_review.mjs docs/audits/comparison-after',
          '.venv/bin/python docs/audits/aggregate_comparison_review.py',
          '```', '',
          'A free loopback :8000, existing current production bundle, repository .venv/Playwright Chromium and the Canon fixture are required. Do not rebuild or run heavy suites concurrently. Parent owns remaining full-suite/current-commit CI checks.']
(OUT/'report.md').write_text('\n'.join(lines)+'\n')
print(json.dumps({'counts':aggregate['after_browser_counts'],'comparison_counts':comparison_counts,
                  'detail_pair_deltas':aggregate['detail_pair_deltas'],'resources':aggregate['detail_resources'],
                  'screenshots':aggregate['screenshots'],'cleanup':cleanup},indent=2))
