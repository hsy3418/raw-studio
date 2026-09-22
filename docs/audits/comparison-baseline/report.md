# Comparison pre-implementation performance and UX baseline

## Scope and integrity

Baseline HEAD `c75242225ad5fd01d4227d7715965ed6923a1d72`; production bundle unchanged before/after (hashes in `browser.json`). No production source edits, rebuilds, commits, pushes, full RAW suite, or cleanup of existing app storage. All created services used loopback :8000 and private temporary app storage, terminated on completion. Original Canon `1P5A4470.CR2` SHA-256 `1d788858f1840677d0f9a194c1bb2d9f10b34201a0096e85c9064b36bf2bba4c` retained; imported managed copy and both linked test copies verified byte-identical. Fixture 24,130,245 bytes; decoded dimensions 5796×3870.

**Linux ARM64 only**, 16 logical CPUs; Chromium 153.0.8010.12, Node v22.23.2, Python 3.12.3, rawpy 0.27.1, LibRaw 0.22.1. Not target-Mac results, physical-phone results, or scene-quality validation. Browser and backend probes serialized, no competing local RAW suite; other host services remain running. CPU frequency, filesystem cache, and disk contention uncontrolled. Browser load averages start/end: [0.41, 0.31, 0.45] / [1.91, 0.71, 0.58]; in-process detail: [0.06640625, 0.1435546875, 0.44677734375] / [0.435546875, 0.22705078125, 0.4658203125]. No deliberate concurrent heavy-job load: these establish idle-ish baseline, not loaded-server guarantees.

## Repeat workflow timings

Real production static UI + HTTP, 12 generated 960×640 gradient PNGs and one actual Canon UI import. Timers start before the action and finish at observed DOM/image-load readiness (or successful culling HTTP response plus rendered state), **not a paint/compositor trace**. Each viewport gets 3 serial repetitions; p95 is nearest-rank and therefore the maximum for n=3/6, not a statistically stable tail estimate. Fresh browser context per viewport, shared service/cache. Library reload includes startup; search, selection and culling do not intentionally activate Develop. Synthetic edits carry across viewport runs, so retain this exact sequence for before/after comparability.

| Flow | 1440×900 median / p95 ms | 390×844 median / p95 ms | 1280×720 median / p95 ms | n per viewport |
|---|---:|---:|---:|---:|
| library_load | 103.05 / 162.30 | 104.51 / 153.76 | 91.43 / 154.86 | 3 |
| search | 14.86 / 17.77 | 14.69 / 15.25 | 14.51 / 15.95 | 3 |
| keyboard_cull | 15.44 / 16.03 | 15.26 / 16.07 | 15.06 / 15.14 | 3 |
| develop | 137.98 / 138.31 | 135.35 / 137.63 | 135.74 / 136.92 | 3 |
| detail100 | 336.53 / 349.50 | 230.40 / 341.32 | 337.99 / 345.21 | 3 |
| back_to_library | 21.64 / 45.07 | 27.41 / 48.30 | 19.98 / 49.91 | 3 |
| raw_detail100 | 865.25 / 2894.43 | 341.11 / 2367.53 | 853.14 / 2372.50 | 3 |

Actual Canon UI import: **1953.24 ms, n=1**, upload→correct named preview loaded. RAW Develop: 1440px 244.94 ms (n=1), 390px 243.96 ms (n=1), 1280px 245.22 ms (n=1). RAW 100% samples mix first decode and two same-image warm reads per viewport; first requests are slowest. Do not compare this mixed browser statistic directly with the fixed 512×512 backend probe: browser regions vary with viewport and UI debounce/request scheduling is included.

`browser.json` contains every sample, full phase-tagged request log, geometry and focus state; `detail.json` contains per-request native counters/RSS/cache sizes. `aggregate.json` is computed from them.

## Traffic, keyboard, and recovery

- Each viewport: **93 raw page requests, 55 thumbnail requests / 13 unique thumbnail paths**, including 3 reloads, injected failures, and supplemental geometry/navigation. All viewports combined: 279 requests, 165 thumbnails. API fixture setup and server health traffic are excluded. Repeated requests are not hidden by unique-ID counting.
- Per viewport reloads: 39 thumbnails and **3 preview POSTs**. Search + keyboard culling: **0 thumbnail, 0 preview, 0 detail** requests; culling issued exactly 3 review PATCHes. Ordinary synthetic Develop: 3 preview POSTs; 100%: 3 detail POSTs. RAW 100%: 3 detail POSTs; injected-detail failure + retry: 2 more. Phase grouping applies until the next labeled action and may include intervening setup/navigation.
- **0 uncaught page errors, 0 transport request failures, 0 unexpected console errors**. Nine console 503 messages are deliberate fault injection (classification, autosave, detail × three viewports), not unexpected failures.
- Culling p/u retains `.library-card` focus after each save, Enter opens Develop, query survives Develop→100%→Library, typing p/x/u/1/2/3 into search makes no review write. Tab order shows a 2px visible focus outline on selects, checkboxes and cards. Search→first photograph requires **11 Tab presses** (four sorts/filters, five type/edit checkboxes, clear-filters button, card).
- Injected classification 503 leaves the original Pick state; re-click Reject after removing the interception succeeds and persisted review reads back rejected. No dedicated classification retry control was assumed. Explicit **Retry save** and **Retry detail** succeed against real service after 503 injection. Retry times are n=1 each/viewport, available as samples rather than promoted to repeat performance claims.

## Current friction (no redesign or implementation)

| ID | Severity/category | Evidence and reproduction | Finding |
|---|---|---|---|
| B1 | High / performance for alternating inspection | Linked A/B detail sequence below | Workload-warm pair decodes both RAWs again; single-entry cache demonstrably thrashes. |
| B2 | Medium / mobile browse UX | At 390×844, fresh Library before any card click; `390-library-viewport.png` | Grid starts y=678, first card y=690→876.5; its bottom/filename is below initial viewport. Controls dominate the first screen although the photograph is partly visible. No horizontal overflow. |
| B3 | Low / short-laptop workspace density | `1280-library-viewport.png`, `1280-develop-viewport.png`, `1280-footer-reachability-viewport.png` | Library first card y=458→655, grid extends below screen; footer requires workspace scrolling (supplemental footer y=791→600 after scroll). Reachable, not a broken/inaccessible footer. Fitted Develop photograph only 418.5×279 versus 688.5×459 on 1440×900. |
| B4 | Low / background work | `browser.json` library_load phase | Every Library reload still issues one active-image preview POST despite staying in Library (three per viewport). Selection/search/culling themselves remain render-free. |
| B5 | Low / keyboard navigation weight | `browser.json` tabSequence | Eleven Tab presses from search to first photograph; focus is visible and usable, but many intervening filter stops. |

DOM geometry/hit testing establishes these observations. Most mobile buttons are 34–40px high; Pick is 38.78×40px. These are density observations, **not a WCAG failure claim**; checkbox input bounds exclude label targets. At all three widths document width equals viewport. Developed mobile photograph is approximately 374×249.33 with vertical page scrolling.

Screenshots are retained in full-page and viewport variants (48 PNGs), including Library, Develop, 100%, actual-RAW detail, three error states and footer reachability. **Image-analysis tool failed at provider level** (`Converse ValidationException: model doesn't support temperature`); no visual-model inspection is claimed. Findings are grounded in live browser DOM/CSS, hit tests and captured screenshot evidence, not inferred image aesthetics. First-card geometry was collected before clicking/focusing a card (automation scrolling would hide this friction).

## Actual two-CR2 cache experiment

`backend/benchmarks/performance_review.py` creates two independent read-only-source copies A.CR2/B.CR2 of the supplied Canon scene, registers/opens them as linked photographs through ASGI HTTP, then requests 512×512 at x/y=1000 serially. Native RawPy open/unpack/postprocess methods and SourceCache.decode wrapped **only in the isolated probe process**; no app implementation changes. Three cycles: clear source cache → A,B cold → A,B workload-warm → B,B same-image warm. OS cache is not flushed. Two files/IDs establish cache behavior, not two photographic scenes.

| Phase | Detail n | Median / p95 ms | Native postprocess count |
|---|---:|---:|---:|
| cold_pair | 6 | 2050.72 / 2058.37 | 6 |
| warm_alternating_pair | 6 | 2059.26 / 2070.83 | 6 |
| same_B_warm | 6 | 181.78 / 182.04 | 0 |

Cold pair sum n=3: **4099.02 / 4104.08 ms median/p95**. Warm alternating pair sum n=3: **4117.28 / 4138.77 ms**. Each alternating request performs one source decode, one unpack and one postprocess; all six B→B warm requests perform zero. This proves thrashing rather than presuming it from source inspection.

Cache files are `source.npy` + `cache.json`, total **269,166,684 bytes** after each request. Current post-request RSS spans **294,457,344–298,881,024 bytes**; maximum 20ms-sampled RSS **844,337,152 bytes**. RSS comes from Linux `/proc/self/statm`, includes mapped pages/native/service allocation, and sampling can miss peaks; it is not a memory bound. A prospective two-entry policy needs an explicit aggregate byte budget, eviction/identity rules, and its own after measurements; no cache change or predicted speedup is asserted here.

## Reproduce / handoff

From repo root, with no competing service on :8000:

```sh
.venv/bin/python backend/benchmarks/performance_review.py --output docs/audits/comparison-after/detail.json
/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/performance_review.mjs docs/audits/comparison-after
.venv/bin/python docs/audits/run_comparison_check.py --expect-red
```

The final command is specifically the pre-implementation RED gate; omit `--expect-red` and use `--output docs/audits/comparison-after` after implementation. The browser harness owns server/storage and preserves partial JSON on failures; all scripts must run serially. A different host must provide its Node22 executable via command/`NODE22`; Python uses repo `.venv`.

Harness-development corrections before the final successful baseline: wait for the imported RAW's exact alt text rather than a pre-existing preview; unflagged cards intentionally omit an Unflagged badge; Fit's accessible name is `Fit image`. These were probe assumptions, not product bugs. Final browser run has no failure object and serverClosed=true. No test-suite counts beyond the named comparison RED are claimed.

## Behavioral RED gate

**Verified RED:** `e2e/comparison.spec.js` ran alone: 1 test, 1 expected behavioral failure, 0 skipped, Playwright exit 1, run duration 2610.562 ms. Failure is `toBeEnabled` at line 26: **Compare selected — element(s) not found**, after successful imports, Catalog/search/sort, and two selections. No setup failure. `red.json` records bundle hashes unchanged, empty tracked production diff, and server_closed=true. `comparison-playwright.json` and `comparison-red/` retain exact assertion, screenshot and trace. Server/bundle ownership is released.
