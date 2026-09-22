"""Aggregate saved final-run evidence only; do not mix attempt-1 samples."""
import json
from collections import Counter
from pathlib import Path

OUT = Path(__file__).resolve().parent
b = json.loads((OUT / 'browser.json').read_text())
d = json.loads((OUT / 'detail.json').read_text())
e = json.loads((OUT / 'baseline-execution.json').read_text())
r = json.loads((OUT / 'red.json').read_text())
assert not b.get('failure') and b['serverClosed'] and b['originalUnchanged']
assert b['environment']['bundleUnchanged'] and e['bundle_unchanged'] and r['bundle_unchanged']
assert d['original_unchanged'] and d['copies_unchanged']
assert len(b['viewports']) == 3 and len(d['requests']) == 18
assert e['bundle_after'] == r['bundle_before']
a = {
    'browser_summary': b['summary'], 'backend_summary': d['summary'], 'backend_pair_summary': d['pair_summary'],
    'requests': sum(v['requestSummary']['raw'] for v in b['viewports']),
    'thumbnails': sum(v['requestSummary']['thumbnailRaw'] for v in b['viewports']),
    'page_errors': sum(len(v['errors']) for v in b['viewports']),
    'transport_failures': sum(len(v['failed']) for v in b['viewports']),
    'console_errors': sum(len(v['consoleErrors']) for v in b['viewports']),
    'unexpected_console_errors': sum(1 for v in b['viewports'] for x in v['consoleErrors'] if not x['phase'].startswith('injected_')),
    'backend_rss_after_min_bytes': min(x['rss_after_bytes'] for x in d['requests']),
    'backend_rss_after_max_bytes': max(x['rss_after_bytes'] for x in d['requests']),
    'backend_sampled_peak_bytes': max(x['sampled_peak_rss_bytes'] for x in d['requests']),
    'cache_sizes_bytes': sorted({x['cache_bytes'] for x in d['requests']}),
    'cache_filenames': sorted({f for x in d['requests'] for f in x['cache_files']}),
    'browser_server_rss': e['rss_summary'],
    'screenshots_final_browser': len(list(OUT.glob('*.png'))),
    'red_stats': r['stats'],
}
(OUT / 'aggregate.json').write_text(json.dumps(a, indent=2) + '\n')
rows = {(x['width'], x['flow']): x for x in b['summary']}
lines = ['# Selective edit-reuse: fresh baseline and initial browser RED', '',
'## Identity and scope', '',
f"Baseline `{e['commit']}` on `feat/selective-edit-reuse`; `git diff --exit-code 28f62dc HEAD` passed. Initial tracked/untracked tree was clean. User-authorized production build passed (`build.txt`); no production source edits or commits/pushes. The existing browser and backend probes are unchanged. Full suites were not rerun; previously verified CI tree equality is not a claim of fresh local suite results.", '',
f"Linux ARM64, {b['environment']['cpus']} logical CPUs, Node {b['environment']['node']}, Chromium {b['environment']['chromium']}, Python {d['environment']['python'].split()[0]}, rawpy {d['environment']['rawpy']}. Probes ran serially with isolated temporary storage and no concurrent local RAW suite. OS caches were not flushed; other host services, CPU frequency and filesystem contention are uncontrolled. Not target-Mac, physical-mobile, Safari, screen-reader or color-quality evidence.", '',
'Production `/` and direct `/api/health` both returned 200; health reported raw_supported=true. Here API and production UI share the backend origin (no separate development proxy). Full bundle SHA-256 manifests match before/after both audit and RED in `baseline-execution.json` and `red.json`.', '',
f"Actual Canon `1P5A4470.CR2`: {d['environment']['fixture_bytes']:,} bytes, 5796×3870 decoded; source, imported original and linked benchmark copies retain SHA-256 `{b['environment']['fixtureSHA256']}`.", '',
'## Browser baseline', '',
'Unchanged workload: 12 synthetic 960×640 PNG imports, one actual Canon UI import; viewport order desktop → mobile → short laptop. Three repetitions per flow per viewport; contexts are fresh but service/cache and synthetic edits carry between viewports. Timings are action-to-DOM/image readiness, not compositor paint. Small-n p95 is the maximum, not a reliable tail estimate.', '',
'| Flow | 1440×900 median / p95 ms | 390×844 median / p95 ms | 1280×720 median / p95 ms |',
'|---|---:|---:|---:|']
for flow in ['library_load', 'search', 'keyboard_cull', 'develop', 'detail100', 'back_to_library', 'raw_detail100']:
    cells = [f"{rows[w, flow]['median_ms']:.2f} / {rows[w, flow]['p95_ms']:.2f}" for w in [1440, 390, 1280]]
    lines.append('| ' + flow + ' | ' + ' | '.join(cells) + ' |')
lines += ['', f"Actual Canon UI import: **{b['actualImport']['ms']:.2f} ms (n=1)**. RAW Develop n=1 desktop/mobile/laptop: " + ' / '.join(f"{rows[w, 'raw_develop']['median_ms']:.2f}" for w in [1440,390,1280]) + ' ms. Desktop RAW detail includes first native decode; later viewports inherit warm cache. Browser regions vary by viewport and include debounce, unlike the fixed backend probe.', '',
f"Each viewport has 93 requests, 55 thumbnail requests / 13 unique thumbnail paths. Total **{a['requests']} requests, {a['thumbnails']} thumbnails**; setup/health excluded. Every reload still issues one hidden Develop preview (3 per viewport). Search/culling issue no preview/detail/thumbnail requests; culling issues 3 PATCHes per viewport. Raw duplicate requests are retained, not hidden by deduplication.", '',
f"**{a['page_errors']} uncaught page errors, {a['transport_failures']} transport failures, {a['unexpected_console_errors']} unexpected console errors**. The {a['console_errors']} console 503 messages are intentional classification/autosave/detail failures. Each visible failure and its real-server retry passed at all three sizes. Save failed remains visible until Retry save succeeds. Retry-save n=1 desktop/mobile/laptop: " + ' / '.join(f"{rows[w, 'save_retry']['median_ms']:.2f}" for w in [1440,390,1280]) + ' ms.', '',
'Keyboard checks passed: culling retains card focus, Enter opens Develop, query survives return, typing review shortcut characters in search causes no review write. Real Tab sequence reaches first photo after 11 presses; recorded focus styles are in browser.json.', '',
'### Existing UX friction', '',
'- Mobile initial first card y=690→876.5 exceeds the 844px viewport; filename is below the fold. This geometry was measured before card activation. No horizontal document overflow at any tested width.',
'- Short-laptop fitted Develop photo is 418.5×279, versus desktop 688.5×459 and mobile approximately 374×249.33. Laptop footer moves y=791→600 when scrolled; mobile y=1283.09→693.09. Reachable, but scroll-heavy.',
'- Search-to-photo keyboard distance and hidden Library preview work remain baseline friction, not introduced reuse regressions. No reuse interactions are implemented yet.', '',
f"{a['screenshots_final_browser']} final-browser PNG screenshots retained, with live geometry/hit-testing, focus and phase-tagged request records in browser.json; HTTP response statuses are retained in server.log. The unchanged browser harness does not measure request concurrency, per-request duration or browser-process memory; no such claim is made. API-origin health and static-route checks add a small amount of uncounted setup traffic.", '',
'Vision inspection attempted on 390-library-viewport.png but failed: `ValidationException: This model doesn\'t support the temperature field. Remove temperature and try again.` No visual-model inspection is claimed; UX findings are grounded in live DOM/CSS/geometry.', '',
'## Backend cache and memory baseline', '',
'Unchanged ASGI HTTP probe, three cycles of 512×512 regions at x/y=1000 from two independent linked copies of one Canon scene. Application cache cleared each cycle; not OS-cache cold, not two-scene quality testing.', '',
'| Phase | Requests | Median / p95 ms per request | Native postprocess calls |',
'|---|---:|---:|---:|']
for phase, stat in d['summary'].items():
    lines.append(f"| {phase} | {stat['count']} | {stat['median_ms']:.2f} / {stat['p95_ms']:.2f} | {d['decode_totals'][phase]} |")
lines += ['', 'Pair sums, n=3: ' + '; '.join(f"{phase} **{v['median_ms']:.2f} / {v['p95_ms']:.2f} ms median/p95**" for phase,v in d['pair_summary'].items()) + '. Warm alternating reads perform zero native decodes with the existing two-entry cache.', '',
f"Cache including descriptors grows from {a['cache_sizes_bytes'][0]:,} to {a['cache_sizes_bytes'][-1]:,} bytes. Files: " + ', '.join(f'`{x}`' for x in a['cache_filenames']) + '. No cache policy/budget change.', '',
f"Backend post-request current RSS {a['backend_rss_after_min_bytes']:,}–{a['backend_rss_after_max_bytes']:,} bytes; 20ms-sampled peak **{a['backend_sampled_peak_bytes']:,} bytes**. Separate production-browser uvicorn current-RSS sample maximum **{e['rss_summary']['max_bytes']:,} bytes**, last shutdown sample {e['rss_summary']['last_bytes']:,} bytes ({e['rss_summary']['samples']} samples at 20ms). Browser server sampling excludes Chromium and child decoder RSS. Neither sampled peak is a hard allocation bound.", '',
'## Initial acceptance RED', '',
f"`e2e/edit-reuse.spec.js`: one finite tracer imports a synthetic PNG through real HTTP, selects it, opens Develop, verifies the correctly named loaded preview, then expects **Edit reuse → Copy edits → Copy edits dialog**. Explicit missing-button assertion/action timeout is 2 seconds. Playwright exit **{r['exit_code']}**, **1 failed / 0 passed / 0 skipped**, run **{r['stats']['duration']:.2f} ms**; `toBeVisible` fails because `getByRole('button', {{name: 'Edit reuse', exact: true}})` has no elements. This is the intended behavior RED, not import/server/setup failure. Later menu/dialog steps are present but unreached.", '',
'Exact assertion, trace, pre-cleanup screenshot and import-cleanup attachment are saved in edit-reuse-playwright.json and edit-reuse-red/. The automatic failure screenshot is after cleanup, so use the explicitly named pre-cleanup attachment for missing UI evidence. Server read-back verifies empty catalog after fixture DELETE; original test files outside its isolated storage are untouched.', '',
'## Harness issue, cleanup and handoff', '',
'First measurement attempt completed both product probes, but the outer wrapper used a plain bind for cleanup and mistook TCP TIME_WAIT for an occupied listener. `ss -ltnp` showed no listener; `ss -tan` showed only TIME_WAIT sockets. Its raw evidence is preserved in attempt-1-cleanup-check/ and excluded from final aggregate. Wrapper changed only its port probe to SO_REUSEADDR; a fresh serial run then passed and preserved RSS evidence. This was an observation-wrapper error, not a product failure.', '',
'Final audit server PID and RED server PID are gone; :8000 has no listener and successfully passes the reuse-aware bind check. Scratch before/after audit is empty; RED scratch removed; browser/API/server closed by finally. Bundle unchanged throughout, tracked production diff empty. This audit added only the requested test/audit evidence; parent-owned untracked docs/EDIT-REUSE-CONTRACT.md and docs/BATCH-EXPORT-CONTRACT.md also appeared during the run and were not modified by the auditor. No user library or unrelated scratch cleaned. **Production bundle, port 8000 and initial-test ownership released to the parent.**', '',
'### Repeat (serially, from repository root)', '',
'```sh',
'.venv/bin/python docs/audits/reuse-baseline/run_baseline.py',
'.venv/bin/python docs/audits/reuse-baseline/run_red.py',
'.venv/bin/python docs/audits/reuse-baseline/summarize.py',
'```', '',
'Use a different evidence directory for an after run; do not overwrite this baseline. The RED runner intentionally requires missing-button failure and is not a GREEN runner.', '']
(OUT / 'report.md').write_text('\n'.join(lines))
print(json.dumps(a, indent=2))
