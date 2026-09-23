# Selective edit-reuse: fresh baseline and initial browser RED

## Identity and scope

Baseline `3893817889167c21ff6430f881a2f82332abdf85` on `feat/selective-edit-reuse`; `git diff --exit-code 28f62dc HEAD` passed. Initial tracked/untracked tree was clean. User-authorized production build passed (`build.txt`); no production source edits or commits/pushes. The existing browser and backend probes are unchanged. Full suites were not rerun; previously verified CI tree equality is not a claim of fresh local suite results.

Linux ARM64, 16 logical CPUs, Node v22.23.2, Chromium 153.0.8010.12, Python 3.12.3, rawpy 0.27.1. Probes ran serially with isolated temporary storage and no concurrent local RAW suite. OS caches were not flushed; other host services, CPU frequency and filesystem contention are uncontrolled. Not target-Mac, physical-mobile, Safari, screen-reader or color-quality evidence.

Production `/` and direct `/api/health` both returned 200; health reported raw_supported=true. Here API and production UI share the backend origin (no separate development proxy). Full bundle SHA-256 manifests match before/after both audit and RED in `baseline-execution.json` and `red.json`.

Actual Canon `1P5A4470.CR2`: 24,130,245 bytes, 5796×3870 decoded; source, imported original and linked benchmark copies retain SHA-256 `1d788858f1840677d0f9a194c1bb2d9f10b34201a0096e85c9064b36bf2bba4c`.

## Browser baseline

Unchanged workload: 12 synthetic 960×640 PNG imports, one actual Canon UI import; viewport order desktop → mobile → short laptop. Three repetitions per flow per viewport; contexts are fresh but service/cache and synthetic edits carry between viewports. Timings are action-to-DOM/image readiness, not compositor paint. Small-n p95 is the maximum, not a reliable tail estimate.

| Flow | 1440×900 median / p95 ms | 390×844 median / p95 ms | 1280×720 median / p95 ms |
|---|---:|---:|---:|
| library_load | 104.08 / 156.02 | 105.05 / 153.17 | 105.42 / 159.40 |
| search | 14.36 / 18.70 | 14.52 / 15.24 | 14.41 / 17.11 |
| keyboard_cull | 14.97 / 15.93 | 15.03 / 15.82 | 15.00 / 15.98 |
| develop | 137.62 / 137.63 | 135.43 / 137.81 | 136.13 / 137.00 |
| detail100 | 335.79 / 349.26 | 229.09 / 233.28 | 336.10 / 343.64 |
| back_to_library | 22.58 / 43.49 | 29.21 / 48.58 | 21.26 / 49.98 |
| raw_detail100 | 864.72 / 2385.27 | 341.11 / 341.98 | 851.41 / 853.37 |

Actual Canon UI import: **1956.47 ms (n=1)**. RAW Develop n=1 desktop/mobile/laptop: 244.46 / 245.22 / 242.51 ms. Desktop RAW detail includes first native decode; later viewports inherit warm cache. Browser regions vary by viewport and include debounce, unlike the fixed backend probe.

Each viewport has 93 requests, 55 thumbnail requests / 13 unique thumbnail paths. Total **279 requests, 165 thumbnails**; setup/health excluded. Every reload still issues one hidden Develop preview (3 per viewport). Search/culling issue no preview/detail/thumbnail requests; culling issues 3 PATCHes per viewport. Raw duplicate requests are retained, not hidden by deduplication.

**0 uncaught page errors, 0 transport failures, 0 unexpected console errors**. The 9 console 503 messages are intentional classification/autosave/detail failures. Each visible failure and its real-server retry passed at all three sizes. Save failed remains visible until Retry save succeeds. Retry-save n=1 desktop/mobile/laptop: 62.63 / 51.77 / 51.74 ms.

Keyboard checks passed: culling retains card focus, Enter opens Develop, query survives return, typing review shortcut characters in search causes no review write. Real Tab sequence reaches first photo after 11 presses; recorded focus styles are in browser.json.

### Existing UX friction

- Mobile initial first card y=690→876.5 exceeds the 844px viewport; filename is below the fold. This geometry was measured before card activation. No horizontal document overflow at any tested width.
- Short-laptop fitted Develop photo is 418.5×279, versus desktop 688.5×459 and mobile approximately 374×249.33. Laptop footer moves y=791→600 when scrolled; mobile y=1283.09→693.09. Reachable, but scroll-heavy.
- Search-to-photo keyboard distance and hidden Library preview work remain baseline friction, not introduced reuse regressions. No reuse interactions are implemented yet.

48 final-browser PNG screenshots retained, with live geometry/hit-testing, focus and phase-tagged request records in browser.json; HTTP response statuses are retained in server.log. The unchanged browser harness does not measure request concurrency, per-request duration or browser-process memory; no such claim is made. API-origin health and static-route checks add a small amount of uncounted setup traffic.

Vision inspection attempted on 390-library-viewport.png but failed: `ValidationException: This model doesn't support the temperature field. Remove temperature and try again.` No visual-model inspection is claimed; UX findings are grounded in live DOM/CSS/geometry.

## Backend cache and memory baseline

Unchanged ASGI HTTP probe, three cycles of 512×512 regions at x/y=1000 from two independent linked copies of one Canon scene. Application cache cleared each cycle; not OS-cache cold, not two-scene quality testing.

| Phase | Requests | Median / p95 ms per request | Native postprocess calls |
|---|---:|---:|---:|
| cold_pair | 6 | 2051.60 / 2056.58 | 6 |
| warm_alternating_pair | 6 | 182.02 / 182.40 | 0 |
| same_B_warm | 6 | 181.95 / 182.16 | 0 |

Pair sums, n=3: cold_pair **4098.45 / 4105.86 ms median/p95**; warm_alternating_pair **364.02 / 364.80 ms median/p95**. Warm alternating reads perform zero native decodes with the existing two-entry cache.

Cache including descriptors grows from 269,166,684 to 538,333,368 bytes. Files: `cache-2.json`, `cache.json`, `source-2.npy`, `source.npy`. No cache policy/budget change.

Backend post-request current RSS 294,457,344–298,860,544 bytes; 20ms-sampled peak **843,452,416 bytes**. Separate production-browser uvicorn current-RSS sample maximum **848,773,120 bytes**, last shutdown sample 240,898,048 bytes (1327 samples at 20ms). Browser server sampling excludes Chromium and child decoder RSS. Neither sampled peak is a hard allocation bound.

## Initial acceptance RED

`e2e/edit-reuse.spec.js`: one finite tracer imports a synthetic PNG through real HTTP, selects it, opens Develop, verifies the correctly named loaded preview, then expects **Edit reuse → Copy edits → Copy edits dialog**. Explicit missing-button assertion/action timeout is 2 seconds. Playwright exit **1**, **1 failed / 0 passed / 0 skipped**, run **3181.74 ms**; `toBeVisible` fails because `getByRole('button', {name: 'Edit reuse', exact: true})` has no elements. This is the intended behavior RED, not import/server/setup failure. Later menu/dialog steps are present but unreached.

Exact assertion, trace, pre-cleanup screenshot and import-cleanup attachment are saved in edit-reuse-playwright.json and edit-reuse-red/. The automatic failure screenshot is after cleanup, so use the explicitly named pre-cleanup attachment for missing UI evidence. Server read-back verifies empty catalog after fixture DELETE; original test files outside its isolated storage are untouched.

## Harness issue, cleanup and handoff

First measurement attempt completed both product probes, but the outer wrapper used a plain bind for cleanup and mistook TCP TIME_WAIT for an occupied listener. `ss -ltnp` showed no listener; `ss -tan` showed only TIME_WAIT sockets. Its raw evidence is preserved in attempt-1-cleanup-check/ and excluded from final aggregate. Wrapper changed only its port probe to SO_REUSEADDR; a fresh serial run then passed and preserved RSS evidence. This was an observation-wrapper error, not a product failure.

Final audit server PID and RED server PID are gone; :8000 has no listener and successfully passes the reuse-aware bind check. Scratch before/after audit is empty; RED scratch removed; browser/API/server closed by finally. Bundle unchanged throughout, tracked production diff empty, only requested test/audit evidence added. No user library or unrelated scratch cleaned. **Production bundle, port 8000 and initial-test ownership released to the parent.**

### Repeat (serially, from repository root)

```sh
.venv/bin/python docs/audits/reuse-baseline/run_baseline.py
.venv/bin/python docs/audits/reuse-baseline/run_red.py
.venv/bin/python docs/audits/reuse-baseline/summarize.py
```

Use a different evidence directory for an after run; do not overwrite this baseline. The RED runner intentionally requires missing-button failure and is not a GREEN runner.
