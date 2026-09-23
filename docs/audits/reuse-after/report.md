# Selective edit reuse — after audit of frozen pre-final-fix bundle

## Scope / identity

Measured frozen pre-final-source-fix production bundle index-FXo9wAt1.js/index-BJJKp7bi.css. Independent source-only autosave deferred422 retry fix announced mid-audit; not compiled or measured here. Targeted frontend tests could run on host; load uncontrolled.

- Baseline HEAD: `3893817889167c21ff6430f881a2f82332abdf85`; working tree contains uncommitted implementation. HEAD alone does not identify measured implementation. Full SHA-256 maps in `baseline-execution.json`, `browser.json`, and `feature/feature.json` match across both runs.
- Measured JS SHA-256 `b33c6b1138ef69b9a561b393c4c4116b7fb1238594ec96f5f5dd47a253f15f92`; CSS SHA-256 `bfd4eef9dea8e048808141ed81285df8b0d072be773dc111321f52ae43a24958`.
- No build, production/e2e changes, full suites, commits or pushes by this auditor. Existing original browser/backend probe files and sequences unchanged. Backend then browser ran serially with fresh storage. Feature probe ran separately.
- Linux ARM64 headless Chromium; not Mac, physical mobile, Safari, screen-reader, compositor-paint or image-quality validation. No cache flush or load control. Small n timings are observations, not significance/tail estimates.

## Unchanged browser workload: paired medians

12 synthetic 960×640 PNGs plus actual Canon CR2; viewport order desktop → mobile → short laptop; three repetitions, service/cache and edits carry between viewport contexts, as baseline. Original Canon source/import hashes unchanged. Times include automation and readiness waits.

| Size | Flow | n | Before ms | After ms | Delta ms | Delta % |
|---|---|---:|---:|---:|---:|---:|
| 1440 | library_load | 3 | 104.08 | 103.37 | -0.70 | -0.68% |
| 1440 | search | 3 | 14.36 | 14.70 | +0.34 | +2.38% |
| 1440 | keyboard_cull | 3 | 14.97 | 14.85 | -0.13 | -0.84% |
| 1440 | develop | 3 | 137.62 | 138.83 | +1.21 | +0.88% |
| 1440 | detail100 | 3 | 335.79 | 338.21 | +2.42 | +0.72% |
| 1440 | back_to_library | 3 | 22.58 | 35.69 | +13.12 | +58.09% |
| 1440 | review_retry | 1 | 53.67 | 53.74 | +0.07 | +0.13% |
| 1440 | save_retry | 1 | 62.63 | 63.24 | +0.60 | +0.96% |
| 1440 | raw_develop | 1 | 244.46 | 247.08 | +2.61 | +1.07% |
| 1440 | raw_detail100 | 3 | 864.72 | 864.64 | -0.08 | -0.01% |
| 1440 | detail_retry | 1 | 356.01 | 355.55 | -0.46 | -0.13% |
| 390 | library_load | 3 | 105.05 | 90.49 | -14.56 | -13.86% |
| 390 | search | 3 | 14.52 | 13.62 | -0.90 | -6.23% |
| 390 | keyboard_cull | 3 | 15.03 | 15.06 | +0.03 | +0.20% |
| 390 | develop | 3 | 135.43 | 138.47 | +3.04 | +2.24% |
| 390 | detail100 | 3 | 229.09 | 229.59 | +0.50 | +0.22% |
| 390 | back_to_library | 3 | 29.21 | 27.65 | -1.56 | -5.32% |
| 390 | review_retry | 1 | 61.76 | 62.37 | +0.61 | +0.98% |
| 390 | save_retry | 1 | 51.77 | 68.51 | +16.74 | +32.34% |
| 390 | raw_develop | 1 | 245.22 | 245.59 | +0.37 | +0.15% |
| 390 | raw_detail100 | 3 | 341.11 | 339.58 | -1.53 | -0.45% |
| 390 | detail_retry | 1 | 129.22 | 130.16 | +0.94 | +0.73% |
| 1280 | library_load | 3 | 105.42 | 91.07 | -14.35 | -13.61% |
| 1280 | search | 3 | 14.41 | 13.64 | -0.77 | -5.32% |
| 1280 | keyboard_cull | 3 | 15.00 | 14.95 | -0.05 | -0.31% |
| 1280 | develop | 3 | 136.13 | 136.91 | +0.77 | +0.57% |
| 1280 | detail100 | 3 | 336.10 | 336.44 | +0.34 | +0.10% |
| 1280 | back_to_library | 3 | 21.26 | 21.14 | -0.12 | -0.55% |
| 1280 | review_retry | 1 | 66.09 | 65.33 | -0.76 | -1.15% |
| 1280 | save_retry | 1 | 51.74 | 53.31 | +1.57 | +3.03% |
| 1280 | raw_develop | 1 | 242.51 | 247.31 | +4.80 | +1.98% |
| 1280 | raw_detail100 | 3 | 851.41 | 853.35 | +1.94 | +0.23% |
| 1280 | detail_retry | 1 | 246.03 | 245.69 | -0.34 | -0.14% |

Actual Canon UI import n=1: 1956.47 → 1964.06 ms. All raw samples and p95 maxima are retained in aggregate/browser JSON.

Requests: **279 → 285**, 93→95 per viewport; thumbnails **165 → 165**, 55 raw / 13 unique per viewport unchanged. The added two requests per viewport are exact-target metadata GETs: one after the injected failed autosave and one before Retry save. This is bounded reconciliation/recovery overhead, not render amplification. Hidden Develop preview on Library reload remains 3 per viewport; search/culling issue no preview/detail/thumbnail work.

After baseline has 0 page errors and 0 transport failures. The 9 console errors are expected injected 503s. Keyboard culling/Enter/query-return and retries passed.

Desktop return-to-Library median increased 22.58→35.69ms (+13.12ms, n=3); mobile Retry save 51.77→68.51ms (+16.74ms, n=1) includes new metadata-read work. Other timing shifts cannot establish causality on this shared host. No demonstrated native-decode slowdown.

## Backend paired probe

Unchanged three cycles, two independent linked copies of one Canon scene, fixed 512×512 detail regions at x/y=1000. Application cache cleared each cycle; not OS cold or two-scene quality evidence.

| Phase | n requests | Before median / p95 ms | After median / p95 ms | After native decodes |
|---|---:|---:|---:|---:|
| cold_pair | 6 | 2051.60 / 2056.58 | 2047.18 / 2105.92 | 6 |
| warm_alternating_pair | 6 | 182.02 / 182.40 | 181.88 / 182.48 | 0 |
| same_B_warm | 6 | 181.95 / 182.16 | 181.78 / 182.18 | 0 |

Pair sums n=3: cold_pair: 4098.45→4107.94ms median; warm_alternating_pair: 364.02→363.70ms median.

After cache sizes including descriptors: [269166684, 538333368] bytes, unchanged filenames/budget; warm alternating and same-photo reads still perform zero native decodes.
Backend 20ms sampled peak RSS 843,452,416→843,845,632 bytes; browser uvicorn sampled maximum 865,079,296 bytes (1356 samples). Samples exclude browser/child decoders and are not hard memory bounds.

## Feature workload and results

New `../reuse_feature_review.mjs`: desktop1440×900 → short1280×720 → mobile390×844; fresh four-photo 960×640/640×960 synthetic library per viewport, cleanup between sizes. Source Exposure changes every repetition; Copy explicitly selects Exposure, Paste applies only to B/C. Presets use a different Exposure and apply to B/C. Every server write is verified by metadata readback. This is not the unchanged baseline workload.

Copy timings cover menu/dialog opening, unchecking categories, selecting Exposure, and confirming dialog closure. Preset-create timings include typing name/category controls, POST and selected-option readiness. Apply timings start on Apply edits click after dialog/category preparation and end at terminal result controls (two sequential targets), not photo paint. Checkbox/browser-action overhead is included; do not interpret these as backend request latency.

| Viewport | Copy median / max ms | Apply median / max ms | Preset create median / max ms | Preset apply median / max ms |
|---|---:|---:|---:|---:|
| 1440 | 635.92 / 636.79 | 143.95 / 145.25 | 562.07 / 562.22 | 114.98 / 115.24 |
| 1280 | 490.67 / 506.44 | 117.61 / 132.59 | 429.84 / 444.27 | 95.28 / 96.95 |
| 390 | 315.98 / 317.05 | 75.64 / 78.00 | 278.82 / 279.07 | 76.98 / 77.84 |

Each cell n=3; 36 timed samples verified. Preset rename, export/download JSON, import equality/new record, cancel deletion, confirmed deletion and retained preset after page reload passed at each size. Original managed-image hashes unchanged. Two-target selection, query and nested grid scroll match before/after all ordinary category applies.

### Requests, resources, and failures

| Size | Raw browser requests | Thumbnails raw / unique | Catalog / preset lists | Max apply in-flight |
|---|---:|---:|---:|---:|
| 1440 | 100 | 37 / 4 | 2 / 8 | 1 |
| 1280 | 100 | 37 / 4 | 2 / 8 | 1 |
| 390 | 100 | 37 / 4 | 2 / 8 | 1 |

Per viewport: category copy emits **0** requests; three category applies emit **6 apply + 6 thumbnail**, no preview/detail. Three preset creates emit **3 POSTs**; three preset applies emit **6 apply + 6 thumbnail**, no preview/detail. Thus each B/C changed target gets one apply and one thumbnail per operation, not one preview per target. Active Develop apply emits one apply, one preview and one thumbnail for only the active target; zero detail. Per-target counts, full request bodies/statuses/durations, console and transport events are in feature JSON / aggregate JSON; duplicate URLs are not deduped out of raw totals. Browser request totals exclude API-context fixture/setup/readback/cleanup calls; those are retained in server.log. Mounted initial library cards: four per viewport. This is not large-library scaling evidence.

Injected partial failure at each size: B returns explicit 422 unchanged, C succeeds; results show both filenames and error. Cancel probe holds the first browser route before server dispatch, waits for actual request arrival, clicks Cancel applying, then releases it: exactly one apply request, current target completes, next two skipped and unchanged. This proves UI cancellation/sequential admission, not native interruption.

Final feature run: zero uncaught page errors; three intentional 422 console errors. Three DELETE-preset requestfailed events (`net::ERR_ABORTED`) occur **after HTTP 204**, one per viewport; metadata absence and retained other records verified. They are recorded transport observations, not silently filtered, and no deletion failure was observed. Feature uvicorn RSS sampled max **188,882,944 bytes**, managed disk sampled max **29,526,347 bytes** (1215 RSS samples at 50ms, disk updates 250ms; excludes Chromium/children).

## Introduced geometry / actionable repros (no production fixes made)

1. **Develop Edit reuse menu is off the left viewport edge at all three widths.** Open any developed source → focus Edit reuse with keyboard → Enter. Copy edits rect x=-62.97, width150 at desktop and short laptop; x=-70.97, width150 mobile. The trigger is x25 / x17. Focus/Enter work, but left part of every menu label is outside viewport. DOM width checks alone miss negative-left overflow. New CSS right-aligns a 160px menu to the narrow left-positioned trigger (`frontend/src/EditReuse.css:3`). Evidence: `feature/{1440,1280,390}-menu-before-control-scroll.png` and keyboard/menu geometry. This is introduced feature geometry, not baseline friction.

2. **Presets opens already scrolled, hiding heading/top controls on short laptop and mobile.** Develop → Edit reuse → Presets, snapshot before any category/input click. At1280 dialog y16,h688, scrollTop151; Close dialog y=-108→-74.5. At390 dialog y8,h828, scrollTop38; Close dialog y=-13→20.5. Native initial Cancel focus scrolls the long dialog to its lower controls. Save/Cancel/Apply remain reachable and keyboard Escape works; not an inaccessible modal claim. Desktop h839 fits in900. New-feature initial-orientation friction. Evidence: `feature/*-presets-before-control-scroll.png`.

3. **Mobile cancellation/results initially below fold.** Copy source; select three Library targets; Paste → Apply while first route held. At390, Cancel applying y1362.09→1396.09 on844px screen, document scroll0; not initially hit-testable. Playwright click scrolls to it and cancellation succeeds, so passing e2e does not establish discoverability. Desktop cancel y832→866 and laptop y652→686 are in viewport. Evidence captured before auto-click scroll: `feature/390-cancel-before-control-scroll.png`.

4. **Paired unchanged baseline mobile Develop photo shifted down45px.** Same source/sequence: fitted image y193.70→238.70, same374×249.33 CSS size. New history/reuse content consumes vertical space; desktop and short-laptop baseline photo dimensions/coordinates unchanged. This is introduced placement cost, not photo-resolution loss. Feature result panel also consumes Develop height while open; immediate after-close geometry is retained but not used as settled-layout evidence.

### Pre-existing / unchanged friction

- Mobile Library first card remains y690→876.5 at844px viewport, filename below fold; identical before/after, measured before activation. No positive horizontal document overflow in baseline at any size.
- Short laptop baseline fitted photo remains418.5×279; desktop688.5×459, mobile≈374×249.33. Baseline footer scrolling and hidden Library preview work persist.
- Real Tab/Shift+Tab produces focus-visible 2px outline at reuse trigger; Enter focuses Copy menu item; dialog initially focuses Cancel; Tab reaches confirm; Escape restores trigger at all sizes. These passing focus checks do not cancel the offscreen menu finding.

## Evidence, attempts, limitations, cleanup

48 unchanged-probe PNGs plus 36 final feature PNGs retained. Screenshots captured at live geometry checkpoints before control clicks (native focus itself may scroll). Vision attempted on mobile Presets and desktop clipped-menu images; both provider failures: `ValidationException: This model doesn't support the temperature field. Remove temperature and try again.` No vision/image-quality inspection claimed; findings use live DOM/CSS/hit-testing.

Feature attempt1 completed all36 samples but its init script accessed localStorage on cleanup about:blank, causing one harness page error per viewport. Its phase labels also let setup traffic fall under previous measured flows. Preserved in `feature-attempt-1/`; excluded from aggregate. Only observer changes: gate localStorage init to http documents, explicitly tag source/selection/activation setup, add menu and after-close screenshots. Final fresh rerun completed36 samples with zero page errors. No unfavorable product sample was discarded. Both attempts reproduced menu clipping, preset initial scroll and below-fold mobile cancellation.

Unchanged baseline run succeeded first attempt. No denied commands or tool failures beyond the recorded vision provider errors. Existing browser/backend/e2e files were read-only. Source-only fix announced during audit was not rebuilt; all results identify the frozen pre-fix bundle, not parent final verification.

Every owned server/browser/API context closed. Original-probe scratch before/after empty. Feature final and first-attempt scratch removed, image/preset catalogs read back empty before removal. Server PIDs gone; :8000 listener check and reuse-aware bind passed; bundle hashes unchanged. **Port8000/browser/native audit ownership released to parent.**

### Re-run serially (no build)

```sh
.venv/bin/python -c "from pathlib import Path; import runpy; d=runpy.run_path('docs/audits/reuse-baseline/run_baseline.py'); d['main'].__globals__['OUT']=Path('docs/audits/reuse-after').resolve(); d['main']()"
/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/reuse_feature_review.mjs docs/audits/reuse-after/feature
.venv/bin/python docs/audits/reuse-after/summarize.py
```

Use a new evidence directory / archive this run before measuring a rebuilt bundle. Do not overwrite frozen-bundle evidence or mix it with final-fix results.
