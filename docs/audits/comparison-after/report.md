# Comparison after: performance and exploratory UX review

## Outcome / delivery gate

**No reproducible introduced functional regression was found in the exercised baseline and comparison workflows.** This is a scoped audit, not a declaration that all UX is friction-free or a substitute for the final browser suite/CI. New comparison friction and pre-existing findings are separated below. No application source edits, builds, commits, pushes, full RAW exports, or user-storage cleanup were performed.

The unchanged baseline harnesses ran serially: backend `performance_review.py` first, then browser `performance_review.mjs`. The finite comparison-specific browser probe ran afterward on the same production bundle. Source/bundle hashes, every request, timing samples, cache slots, and cleanup assertions are retained in JSON. `aggregate.json` and all deltas in this report are computed by `docs/audits/aggregate_comparison_review.py`.

## Environment and measurement limits

Linux ARM64 `Linux-7.0.0-1012-aws-aarch64-with-glibc2.39`, 16 logical CPUs; Python 3.12.3, rawpy 0.27.1, LibRaw 0.22.1; Node v22.23.2, Chromium 153.0.8010.12. Headless DPR1, 1440×900 / 390×844 / 1280×720. **Not Mac, physical-phone, touch-ergonomics, screen-reader, or image-quality evidence.** No deliberate concurrent heavy tests; unrelated host services, CPU frequency and OS/disk caches are uncontrolled.

Backend load start/end: [0.3623046875, 1.07861328125, 1.203125] / [0.50439453125, 1.07421875, 1.19873046875]; baseline-workflow browser: [0.39, 1.02, 1.18] / [0.37, 0.95, 1.15]; comparison: [0.13, 0.55, 0.94] / [0.53, 0.6, 0.95].

Baseline browser fixture/order is unchanged: 12 generated 960×640 PNG imports, one actual Canon UI import, 3 repeats per viewport, fresh browser context per viewport/shared server cache, synthetic edits retained across viewport runs. Timers finish at DOM/image readiness, not compositor paint. p95 uses nearest rank and is the maximum for n=3/6, not a stable tail estimate. Browser RAW detail mixes cold/warm requests and viewport-dependent region sizes; it is not comparable to fixed 512×512 backend requests. Keeping both entries means the later viewport RAW requests now remain warm instead of being evicted by the synthetic photograph.

## Comparable baseline-workflow timings

| Viewport width | Flow | Before median / p95 ms | After median / p95 ms | Median Δ ms (%) | n |
|---:|---|---:|---:|---:|---:|
| 1440 | library_load | 103.05 / 162.30 | 103.19 / 165.53 | +0.14 (+0.14%) | 3 |
| 1440 | search | 14.86 / 17.77 | 15.13 / 18.95 | +0.26 (+1.75%) | 3 |
| 1440 | keyboard_cull | 15.44 / 16.03 | 15.07 / 15.49 | -0.37 (-2.41%) | 3 |
| 1440 | develop | 137.98 / 138.31 | 138.53 / 138.74 | +0.55 (+0.40%) | 3 |
| 1440 | detail100 | 336.53 / 349.50 | 337.05 / 352.12 | +0.53 (+0.16%) | 3 |
| 1440 | back_to_library | 21.64 / 45.07 | 35.55 / 44.87 | +13.92 (+64.34%) | 3 |
| 1440 | raw_detail100 | 865.25 / 2894.43 | 864.67 / 2385.46 | -0.58 (-0.07%) | 3 |
| 390 | library_load | 104.51 / 153.76 | 105.25 / 154.82 | +0.75 (+0.71%) | 3 |
| 390 | search | 14.69 / 15.25 | 15.30 / 15.98 | +0.61 (+4.16%) | 3 |
| 390 | keyboard_cull | 15.26 / 16.07 | 15.54 / 16.56 | +0.28 (+1.84%) | 3 |
| 390 | develop | 135.35 / 137.63 | 135.53 / 138.53 | +0.18 (+0.13%) | 3 |
| 390 | detail100 | 230.40 / 341.32 | 231.84 / 235.02 | +1.44 (+0.63%) | 3 |
| 390 | back_to_library | 27.41 / 48.30 | 28.09 / 48.79 | +0.68 (+2.47%) | 3 |
| 390 | raw_detail100 | 341.11 / 2367.53 | 339.63 / 345.88 | -1.48 (-0.43%) | 3 |
| 1280 | library_load | 91.43 / 154.86 | 107.87 / 155.25 | +16.44 (+17.98%) | 3 |
| 1280 | search | 14.51 / 15.95 | 14.80 / 16.19 | +0.29 (+1.97%) | 3 |
| 1280 | keyboard_cull | 15.06 / 15.14 | 14.94 / 15.95 | -0.12 (-0.81%) | 3 |
| 1280 | develop | 135.74 / 136.92 | 137.61 / 138.01 | +1.87 (+1.38%) | 3 |
| 1280 | detail100 | 337.99 / 345.21 | 338.23 / 344.41 | +0.24 (+0.07%) | 3 |
| 1280 | back_to_library | 19.98 / 49.91 | 34.35 / 50.23 | +14.37 (+71.91%) | 3 |
| 1280 | raw_detail100 | 853.14 / 2372.50 | 854.39 / 854.68 | +1.24 (+0.15%) | 3 |

Actual Canon UI import: 1952.32 ms (before 1953.24, n=1). RAW Develop per viewport: 1440: 247.39 ms, 390: 243.63 ms, 1280: 244.45 ms. All retries and individual samples are retained; n=1 recovery values are not repeat-performance claims.

**Watch, not a proven introduced regression:** Back-to-Library median rose on desktop/short laptop while p95 stayed essentially unchanged. Desktop raw samples before `[45.07,21.64,19.73]` → after `[44.87,35.55,20.41]` ms; short laptop `[49.91,19.98,18.90]` → `[50.23,34.35,20.03]`. Three samples do not distinguish a frame-scheduling variation from a small real change. Short-laptop Library-load median also rose; retain as a repeat-measurement watch item, not a fabricated gate failure. Search/culling/Develop/detail request counts and exact Library layout are unchanged.

Traffic is exactly **279 raw requests / 165 thumbnail requests**, unchanged from baseline: each viewport 93 requests, 55 raw thumbnails / 13 unique paths. Search+culling make zero thumbnail/preview/detail requests; each reload still makes one active-image preview POST. Zero page errors, zero transport failures, nine intentional console 503s (classification/save/detail). Culling, Enter-to-Develop, excluded typing shortcuts, save/detail retry, and query return succeeded against the real service.

## Comparable actual-CR2 cache experiment

Unchanged sequence, 3 cycles: clear application source cache → A,B cold → A,B workload-warm → B,B same-image warm. Two independent linked copies of one Canon scene (5796×3870), not two scenes. OS cache not flushed. Native decode/open/unpack/postprocess instrumented only in the isolated probe process.

| Phase | Before median / p95 ms | After median / p95 ms | After requests | Before→after native postprocess |
|---|---:|---:|---:|---:|
| cold_pair | 2050.72 / 2058.37 | 2058.02 / 2073.07 | 6 | 6→6 |
| warm_alternating_pair | 2059.26 / 2070.83 | 182.73 / 183.02 | 6 | 6→0 |
| same_B_warm | 181.78 / 182.04 | 182.00 / 182.32 | 6 | 0→0 |

cold_pair pair sums (n=3): 4099.02→**4115.63 ms median**, p95 4104.08→4124.41; Δ +16.61 ms (+0.41%).

warm_alternating_pair pair sums (n=3): 4117.28→**365.19 ms median**, p95 4138.77→365.82; Δ -3752.09 ms (-91.13%).

**All-slot cache disk usage:** 269,166,684→**538,333,368 bytes** maximum post-request total, including `source.npy`, `source-2.npy`, `cache.json`, `cache-2.json`. This is intentionally double one entry, not an unchanged disk claim. Browser sampled aggregate payload+NPY/staging maximum **538,332,736 bytes**, all files **538,333,368 bytes**; shared payload/staging cap remains 600,004,096 bytes, descriptors separately bounded. Sampling is not proof of every transient budget edge; cache tests own that invariant.

Backend post-request RSS range **294,379,520–298,795,008 bytes** (before 294,457,344–298,881,024); 20ms-sampled peak **843,378,688 bytes** (before 844,337,152). Separate comparison HTTP-server sampled peak **874,680,320 bytes**, 1827 samples. Linux `/proc/.../statm`; service/native/mapped pages included, browser renderer excluded. Samples can miss peaks; no hard memory bound or full-process-tree RSS claim. One cache mapping remains active by implementation contract; a second disk entry does not mean two active mappings.

## Finite real-browser comparison probe

Each run explicitly selects exactly two filtered/sorted Catalog records. One selected record leaves Compare selected disabled with a reason. Opens labeled left/right Fit → one linked 100% action loads **both** true-size details → eight-arrow linked burst → real ten-step pointer drag (synthetics) → unlink and left-only eight-arrow burst → per-pane Before → re-link → swap → return. Independent portrait 1600×2400 and landscape 2400×1600 gradients exercise unequal dimensions, not scene registration.

Actual Canon desktop pair: Fit 874.11 ms; empty decoded-cache cold first pair 100% **4697.73 ms** (n=1, 2 raw detail POSTs). Warm linked bursts **869.85 / 876.49 ms median/p95**, n=3, exactly 2 detail POSTs per eight-key burst. Unlinked burst 864.61 ms / 1 POST; swap 857.18 ms / 2 POSTs. Real regions are 698×595 per pane, not the 512×512 backend workload. Native browser-process decode counts were not instrumented; the independent backend experiment supplies the actual decode-count evidence.

| Synthetic viewport | Pair 100% ms | Linked keys ms / POSTs | Linked drag ms / POSTs | Unlinked keys ms / POSTs | Detail retry ms |
|---|---:|---:|---:|---:|---:|
| 1440×900 | 831.94 | 311.03 / 2 | 479.64 / 2 | 307.21 / 1 | 115.52 |
| 390×844 | 319.92 | 309.11 / 2 | 478.13 / 2 | 305.62 / 1 | 128.82 |
| 1280×720 | 326.96 | 306.21 / 2 | 475.76 / 2 | 303.47 / 1 | 119.87 |

These synthetic timings are **n=1 per viewport**; first desktop decode is cold, later synthetic contexts share the warmed two-entry cache. All comparison runs combined: **125 raw requests, 27 previews, 50 details** (setup/return included). Exactly one render fetch and one detail fetch maximum in flight, zero HTTP 409s, zero uncaught errors. Nine intentional HTTP/console 503s; three intentional `net::ERR_ABORTED` preview requests from Escape during an actually-started, delayed request. No uncontrolled gesture burst or hidden Library-grid image requests while comparing. Raw phase logs include duplicates; no unique-URL undercount.

Both panes show native image dimensions equal to CSS image rectangles at 100% (8 checked image instances: Canon plus three synthetic viewports), all requested sides ≤1024. This verifies sizing, not pixel parity against full-resolution exports. Before changes only the targeted representation and follows the photograph when swapped. Unlink leaves the other rectangle unchanged. Deliberate pane detail 503, two preview 503s, real retries, loading status, and Escape/return during a held request all recover; exiting does not resurrect comparison. The abort was held before server dispatch: no immediate native-decode interruption is claimed.

Return preserves serialized Library state exactly, selected count=2, search, and focus on Compare selected in all four runs. ScrollY before→after is 0→0 desktop/short laptop and 33→33 mobile. This finite two-record first-page probe does not replace pagination/large-catalog return testing. All eight sampled header/pane controls are scroll-reachable and center-hit-testable at every synthetic viewport. Real Tab navigation has a visible 2px focus outline; first Tab after entry reaches Back to Library, then Swap/link/edit controls, left pane, right pane. Entry itself leaves activeElement=BODY; return focus is correct. No P/X review writes occur in comparison. Edit-left/right action activation, failed-save guards, derived-master equality, DPR2 and full-browser-suite coverage are left to the dedicated tests, not claimed from this probe.

## Prioritized exploratory findings

| ID | Priority / origin | Evidence and assessment |
|---|---|---|
| C1 | Medium / new comparison UX tradeoff | At 390×844, panes stack; initial right image viewport begins y=850.61 at scrollY=33, below the screen. Both photographs cannot be inspected together without scrolling. Each image viewport is 366×405.11; controls remain reachable with no horizontal overflow. This is allowed stacking, not a missing-control regression, but a real comparison-efficiency limitation. Consider compact/mobile navigation or a deliberate toggle model in follow-up; test touch scrolling on hardware. `comparison-390-fit-viewport.png`. |
| C2 | Medium / remaining actual-RAW latency | Cache thrash is fixed, yet cold browser pair is ~4.70s and warm linked pair gestures ~0.87s for these regions. Pan feedback is not instant; loading is truthful and requests bounded. Follow-up profile native region rendering/encoding versus UI debounce before changing limits. No universal Mac target or responsiveness pass is inferred. `comparison-canon-detail.png`, raw request timestamps. |
| C3 | Low / new swap reacquisition cost | Swap preserves identities, Before and coordinates but reacquires both detail regions (2 POSTs; Canon 857.18ms, synthetic ~314–320ms). This creates avoidable-feeling loading during a purely positional action. Future optimization must preserve request-key/source-generation safety; not evidence of incorrect pixels or extra gesture requests. |
| W1 | Low / uncertain baseline timing change | Desktop/short-laptop Back-to-Library median and short-laptop Library-load median increased in n=3 runs while tails, requests and layout remained stable. Re-measure before declaring an introduced regression. All signed deltas are above/in JSON, not hidden behind a blanket pass. |
| B2 | Medium / pre-existing, unchanged | Mobile first Library card still y=690→876.5 on fresh load, below 844px screen. Exact before/after card rectangle is unchanged. `390-library-viewport.png`. |
| B3 | Low / pre-existing, unchanged | Short-laptop Library/Develop workspace density and scroll-to-footer remain; first card y=458→655. No newly clipped comparison controls at 1280×720; comparison viewport 618×414.5 per side. |
| B4 | Low / pre-existing, unchanged | One active-image preview POST per Library reload despite staying in Library; search/culling are render-free. |
| B5 | Low / pre-existing, unchanged | Search→first photograph remains 11 Tabs through filters; visible focus works. Comparison first-Tab recovery is usable despite BODY on entry. |

**Introduced-regression gate:** no demonstrated broken baseline behavior, lost return state, overflow, incorrect linked/unlinked update, unbounded request fan-out, or unrecoverable injected error was found here. C1–C3 are measured new/remaining product friction, not silently called UX passes. Any independently reproducible introduced regression remains a fix-before-delivery gate; this audit made no app changes.

## Evidence, integrity, and cleanup

94 PNG screenshots retained (baseline-workflow and comparison, viewport/full-page). Image analysis was attempted on `comparison-390-fit-viewport.png` but failed at provider level: `Converse ValidationException: This model does not support the temperature field`. **No visual-model inspection is claimed.** Findings are based on live DOM/CSS geometry, text, loaded image dimensions, focus, hit testing and request logs; screenshots are captured evidence, not a claim about color/scene aesthetics.

Original Canon SHA-256 `1d788858f1840677d0f9a194c1bb2d9f10b34201a0096e85c9064b36bf2bba4c`, 24,130,245 bytes. Original, managed UI import, and every linked Canon test copy remain byte-identical. Current bundle/source hashes are in `browser.json` and `comparison.json`; bundle assets:

- `index-C7_ZNZ4u.css` — `43e2a1cbd14b53f03fa6f5d6116ec43e5daeb8da223a13d8161a19c3e6e3e7fb`
- `index-CsrYp7-R.js` — `d4a91c0353bdc653a2c2794c147f5371c72adbca17decef4f75eded3501f93d3`

Baseline backend/browser harnesses were not changed. New comparison harness initial attempt stopped on a probe strict-selector ambiguity (`output` also has status role); attempt1 JSON preserves that failure. Attempt2 completed, then the harness was strengthened to require an actual preview request before Escape and to record real Tab focus. The final `comparison.json` is the complete third run; earlier attempt JSONs are excluded from final counts/statistics. No product fix or favorable-run selection occurred.

All owned HTTP servers shut down; final port 8000 connection check is closed and comparison PID 601411 is absent. Private temporary storage was removed; backend TemporaryDirectory exited normally. No existing app storage or user sources were cleaned. Exact cleanup readback is in `aggregate.json`.

## Reproduce serially

```sh
.venv/bin/python backend/benchmarks/performance_review.py --output docs/audits/comparison-after/detail.json
/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/performance_review.mjs docs/audits/comparison-after
/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/comparison_performance_review.mjs docs/audits/comparison-after
.venv/bin/python docs/audits/aggregate_comparison_review.py
```

A free loopback :8000, existing current production bundle, repository .venv/Playwright Chromium and the Canon fixture are required. Do not rebuild or run heavy suites concurrently. Parent owns remaining full-suite/current-commit CI checks.
