# Final selective edit-reuse audit

## Outcome and identity

Unchanged backend/browser probes and the same feature harness completed on the final production bundle. Supplemental unchanged layout file: **4 passed, 0 failed/flaky/skipped**. Menu containment, Presets initial top/header/Cancel, mobile Cancel/hide/reopen and normalized photo coordinates all verified. This is an audit, **not a final CI/full-suite claim**. No source, harness, build or commit changes; previous evidence was not overwritten.

- `index-DQ0G4saP.css`: `62efc0db7f04db7a5c40f23bf788b723acda22d00ad0c874453a0ca2bfa2f54a`
- `index-HkwtLN6g.js`: `cca0c77a3e1423741d2c1e8f33a00a12537f095ab26088df56a86bb6f7203e46`
- Canon source/import/linked copies unchanged: `1d788858f1840677d0f9a194c1bb2d9f10b34201a0096e85c9064b36bf2bba4c` (24,130,245 bytes; 5796×3870). Synthetic managed originals also unchanged. Full before/after harness, bundle and preserved test-storage hashes match; original tracked probes equal HEAD.

## Unchanged browser workload

12 synthetic 960×640 PNGs plus actual Canon UI import, desktop → mobile → laptop; n=3 except retries/RAW Develop n=1. Service caches and edits carry across viewports. Action-to-DOM/image-ready, not compositor paint. All exact samples, medians, p95 maxima and deltas are in `aggregate.json`. Small-n p95 is the maximum, not a tail estimate.

| Flow (median ms, before → final) | 1440×900 | 390×844 | 1280×720 |
|---|---:|---:|---:|
| library_load | 104.08 → 103.20 | 105.05 → 103.85 | 105.42 → 107.49 |
| search | 14.36 → 15.18 | 14.52 → 13.87 | 14.41 → 14.15 |
| keyboard_cull | 14.97 → 15.99 | 15.03 → 15.55 | 15.00 → 15.09 |
| develop | 137.62 → 136.87 | 135.43 → 136.58 | 136.13 → 136.55 |
| detail100 | 335.79 → 338.02 | 229.09 → 229.64 | 336.10 → 335.42 |
| back_to_library | 22.58 → 37.15 | 29.21 → 27.55 | 21.26 → 20.66 |
| review_retry | 53.67 → 53.88 | 61.76 → 61.73 | 66.09 → 65.54 |
| save_retry | 62.63 → 62.34 | 51.77 → 52.44 | 51.74 → 54.12 |
| raw_develop | 244.46 → 244.73 | 245.22 → 244.68 | 242.51 → 244.04 |
| raw_detail100 | 864.72 → 865.91 | 341.11 → 338.19 | 851.41 → 854.22 |
| detail_retry | 356.01 → 354.69 | 129.22 → 128.26 | 246.03 → 245.35 |

Actual RAW UI import n=1: 1956.47 → 1964.33 ms.

Requests **279 → 285** (93→95 per viewport); thumbnails **165 → 165** (55 raw / 13 unique per viewport). Exact added work: one target metadata GET after injected autosave failure and one before Retry save, per viewport. No added preview/detail/thumbnail requests in this workload. Three hidden Develop previews per Library reload sequence persist; search/culling still issue no image work. Baseline harness does not measure concurrency or per-request duration.

Desktop return-to-Library median increased **14.57 ms / 64.54%** (n=3); retain this observed regression, without causal/significance inference. Other small timing shifts are likewise uncontrolled-host observations.

## Backend cache / resources

Three application-cache-cold cycles, two independent linked copies of one real Canon scene; fixed 512×512 regions at x/y1000. Not OS-cache cold, not two-scene quality evidence.

| Phase | n | Before median / p95 ms | Final median / p95 ms | Native decodes |
|---|---:|---:|---:|---:|
| cold_pair | 6 | 2051.60 / 2056.58 | 2048.47 / 2071.39 | 6 → 6 |
| warm_alternating_pair | 6 | 182.02 / 182.40 | 182.26 / 182.61 | 0 → 0 |
| same_B_warm | 6 | 181.95 / 182.16 | 181.66 / 182.22 | 0 → 0 |

Pair-sum medians n=3: cold_pair 4098.45→4096.93ms; warm_alternating_pair 364.02→364.74ms. No demonstrated native-decode slowdown in this finite probe; cold median slightly lower, warm alternating slightly higher, same-B slightly lower. This does not establish general performance equivalence.

Cache including descriptors remains [269166684, 538333368] bytes; `cache.json`, `cache-2.json`, `source.npy`, `source-2.npy`. Warm alternating and same-photo reads perform zero native decodes.

20ms-sampled backend peak RSS: 843,452,416→843,833,344 bytes; final post-request range [294850560, 299241472]. Browser uvicorn sampled maximum 814,477,312 bytes (1328 samples at20ms). Feature uvicorn maximum 188,805,120 bytes; managed disk sampled maximum 29,523,508 bytes (1210 RSS samples at50ms, disk250ms). Browser/feature samples exclude Chromium/children; sampled peaks are not allocation bounds. Backend disk is cache-only; no unchanged-browser total-disk sampler.

## Feature workload

Four fresh synthetic photos per size (desktop → laptop → mobile). Copy selects only Exposure; category/preset applies target B/C, with metadata readback. Timings include automation: Copy covers menu/dialog/category selection; preset-create includes name/category inputs and POST/readiness; applies cover Apply click to terminal two-target results, not image paint.

| Size | Copy median / max ms | Apply median / max ms | Preset create median / max ms | Preset apply median / max ms |
|---|---:|---:|---:|---:|
| 1440 | 630.34 / 635.21 | 141.76 / 142.83 | 561.93 / 562.29 | 114.77 / 115.12 |
| 1280 | 488.50 / 503.77 | 116.56 / 117.67 | 432.47 / 445.22 | 95.64 / 96.16 |
| 390 | 298.44 / 300.52 | 74.83 / 78.59 | 278.84 / 278.85 | 73.74 / 77.18 |

**Each cell n=3; all36 timed samples retained.** Rename/export/import equality, canceled and confirmed deletion, retained preset after reload, selected-target/query/grid-scroll preservation and original hashes verified.

| Size | Raw requests | Thumbnails raw / unique | Catalog / preset lists | Max apply / all browser in-flight |
|---|---:|---:|---:|---:|
| 1440 | 100 | 37 / 4 | 2 / 8 | 1 / 5 |
| 1280 | 100 | 37 / 4 | 2 / 8 | 1 / 5 |
| 390 | 100 | 37 / 4 | 2 / 8 | 1 / 5 |

Feature browser total **300**. Per viewport: category copy0 requests; category applies6 apply+6 thumbnail; preset creates3 POST; preset applies6 apply+6 thumbnail. Active Develop apply:1 apply+1 preview+1 thumbnail, zero detail. Changed B/C get one thumbnail refetch per target/operation, not preview fan-out. Raw duplicate requests count; exact method/endpoint/phase/target totals and request-duration stats are retained. In-flight counts derive from browser request/start/finish events, not native parallelism. Browser totals exclude API-context fixtures/readbacks/cleanup; complete server-log request/status counts are separate in aggregate. No compare-swap refetch or large-library performance conclusion: neither is exercised here.

Injected422 partial failure preserves B, allows C. Held first request cancellation admits exactly1 request and preserves both skipped targets; the gate is before server dispatch, proving sequential UI admission, not native interruption.

## Final geometry (before any control auto-scroll)

| Size | Develop / Catalog Copy x | Presets scrollTop (both) | Cancel admission / reopen y |
|---|---:|---:|---:|
| 1440 | 25 / 29 | 0 / 0 | 781 / 781 |
| 1280 | 25 / 29 | 0 / 0 | 601 / 601 |
| 390 | 17 / 17 | 0 / 0 | 707 / 707 |

- Every menu/item is contained and center-hit-testable in Develop and Catalog. Native Presets focus is the single Cancel; title/close/first selector/Cancel visible and hit-testable. Header/Cancel remain reachable after deliberate body scroll and real preset save.
- Mobile Cancel is y707→747, initially and after hide/reopen at scrollY0. Separate13-target case keeps the toast, scrolls page to400, hides/reopens/cancels without additional page scroll; exactly1 admitted request, all13 metadata records checked,12 unchanged skipped records. All13 rows remain; independent list height202.546875/scrollHeight468; last row and Close hit-testable.
- Original baseline and final photo geometry match **exactly at every size**. Mobile fitted373.9921875×249.328125: viewport y193.703125 at scrollY33, normalized document y226.703125. Separate final zero-scroll probe confirms y226.703125. Prefinal normalized y271.703125: the introduced45px row is gone, not an extra33px scroll artifact. Desktop688.5×459 and laptop418.5×279 unchanged.
- Pre-existing friction remains: mobile Library first card y690→876.5 on844px screen; scroll-heavy footer, small laptop photo and hidden Library previews. Geometry/focus tests do not imply image-quality or physical-mobile validation.

## Errors, evidence and cleanup

- Baseline:0 page errors,0 transport failures;9 expected injected503 console messages. Feature:0 page errors,3 expected injected422 console messages. **Three DELETE-preset `net::ERR_ABORTED` transport events remain after HTTP204**, one per size; verified collection absence and retained records, no deletion failure observed. Full events retained, not filtered.
- All measurement/layout runs succeeded first attempt; no failed product sample discarded. A later inline post-aggregation verifier had a syntax error before execution; its retained `verification-attempt-1.txt` and corrected passing `verification.json` distinguish this observer error from product results. Both browser server logs record12 `PNG file does not have exif data.` fixture messages; no server traceback. Vision attempt failed with `ValidationException: This model doesn't support the temperature field. Remove temperature and try again.` Exact error in `vision-attempt.json`; no visual-model/image-quality inspection claimed.
- Screenshots: 48 unchanged workload + 36 feature + 29 layout. Raw JSON, request/status logs, exported presets and exact aggregate are retained. Linux ARM64/Node22/Chromium153; no throttling/cache flush or controlled host load. Not Mac, Safari, physical mobile or screen-reader evidence.
- Bundle/harness hashes unchanged across all work. Baseline/feature scratch removed; feature image/preset catalogs read back empty. Layout owned images deleted/404 verified; retained layout storage has0 files, prior test storage restored hash-equal. Recorded backend/browser/server PIDs gone; no live uvicorn and no8000 listener; reuse-aware bind succeeds. `cleanup.json` and `layout-verification/isolation.json` retain proof. Port8000/native/browser ownership released.

### Exact rerun commands (use a new directory; no build)

```sh
.venv/bin/python -c "from pathlib import Path; import runpy; out=Path('docs/audits/NEW'); out.mkdir(exist_ok=False); d=runpy.run_path('docs/audits/reuse-baseline/run_baseline.py'); d['main'].__globals__['OUT']=out.resolve(); d['main']()"
/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/reuse_feature_review.mjs docs/audits/NEW/feature
NODE22=/tmp/raw-folder-node22/node_modules/node/bin/node .venv/bin/python docs/audits/run_isolated_browser.py "$PWD/docs/audits/NEW/layout-verification" e2e/edit-reuse-layout.spec.js
```
