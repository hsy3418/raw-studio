# Performance and UX review with every feature

Feature delivery includes a before/after performance check and an exploratory UX pass, not just test totals. The current comparison review is the first repeatable baseline: [before](audits/comparison-baseline/report.md), [after](audits/comparison-after/report.md).

## Repeatable checks

1. Record the checkout/bundle identity, machine/OS/browser, fixture hashes, storage isolation, and whether other heavy work is running. Use the same fixture/order/harness before and after; do not compare Linux figures as if they were target-Mac measurements.
2. Measure Library load/search/culling, Develop entry, genuine 100%, return navigation and the new feature's primary actions. Keep raw samples and sample count; label DOM/image readiness versus actual paint timing. Separate application-cold, workload-warm and same-image-warm behavior; do not imply OS caches were flushed.
3. Count all requests as well as unique paths, concurrent in-flight work, native decode calls, cache/staging bytes and sampled memory. Report the tradeoff when actual disk use grows even if its ceiling is unchanged. Sampled RSS is not a hard or exact peak bound.
4. Exercise desktop, short-laptop and mobile dimensions, keyboard-only entry/exit, focus restoration, two-photo/large-catalog navigation, and failed save/load/retry/cancellation paths. Measure visible photographs and controls before automation scrolls them into view. Check console errors and preserve screenshots/traces.
5. Fix reproducible regressions caused by the feature before delivery. Keep speculative timing changes and pre-existing friction separate. Re-run the complete browser suite on the final unchanged bundle; passing scripted tests alone does not establish a good overall experience.
6. Put measured results and remaining friction in the PR. Retain raw JSON and reusable probes in `docs/audits/` and `backend/benchmarks/`. Small n=3 p95 values are maxima, not reliable tail estimates; remeasure uncertain changes with more samples before optimization decisions.

## Current evidence and priorities

### Unified single/batch export

[Final export audit](audits/batch-final/report.md) retains 119 samples across 29 preparations, including one partial batch, real RAW cancellation at all three sizes and 200 real tiny records for dialog layout only. The unchanged workload remains285 requests/165 thumbnails with identical photo/grid geometry. No native cache-budget or demonstrated decoding regression was found in the finite probe.

Desktop tiny single/pair preparation-to-ready medians were1427.94/1417.79ms; UI polling and instrumentation contribute materially. The two-identity Canon JPEG batch at long edge256 took5435.45ms to ready, with74.17ms download separately. Cancel acknowledgment was54.45–87.58ms while native completion still took1106.83–1391.66ms. These are observed Linux timings, not Mac guarantees. Sampled server/tree RSS peaked846,229,504 bytes; small-output spool peaks do not prove worst-case memory/disk behavior.

Remaining friction is explicit: one current result requires named discard before another export, polling adds readiness delay for tiny images, and large target sets require sequential metadata capture and nested scrolling. Native attachment, partial success, source preservation and viewport/keyboard checks passed; all expected discard diagnostics remain attached to exact wire evidence.

### Selective reuse and presets

[Final before/after report](audits/reuse-final/report.md): desktop two-target paste median 141.76ms and preset apply 114.77ms (n=3, automation-inclusive click-to-terminal readiness). One apply in flight; each changed Catalog target refetches one thumbnail, never a full preview/detail. Baseline traffic 279→285 with thumbnails unchanged at 165: six exact-target recovery GETs. Native decode counts/cache bounds unchanged. Desktop return median 22.58→37.15ms is retained as an observed cost needing more controlled samples, not disguised as an improvement.

The audit found and corrected negative-left menus, initially scrolled Presets, below-fold mobile cancellation and an added mobile toolbar row. Final fitted-photo geometry matches the baseline at all three viewports. [Layout RED→GREEN](audits/reuse-layout/report.md) records the scroll-normalization correction and live pre-click hit tests. Existing Library density/hidden-preview work remain. Generated error-context Markdown has trailing whitespace normalized for repository checks; raw JSON/screenshots/trace archives are unchanged.

### Addressed with comparison

- Two-photo RAW cache thrashing: fixed-size 512×512 alternating pair median fell from 4,117.28 to 365.19 ms in three Linux cycles; six warm native decodes became zero. Cold pair stayed about 4.1 s. This is two copies of one Canon scene, not broad camera performance evidence.
- Cache ceiling did not increase. Actual two-entry usage grew from about one payload to two: 269,166,684 to 538,333,368 bytes including descriptors. Only one mapping remains active. Full bounds are in the comparison contract.
- Real pair scheduling stayed at one in-flight image request and coalesced eight-key bursts into two linked or one unlinked detail request. Separate browser parity tests validate actual displayed pixels against exports.

### Next UX/performance work to prioritize

- **Mobile comparison efficiency:** stacked panes are reachable, but both photographs are not simultaneously visible at 390×844. Evaluate a deliberate compact/toggle layout with actual touch-device testing rather than shrinking controls blindly.
- **Remaining RAW detail latency:** the measured desktop cold browser pair took about 4.7 s, and warm larger-region linked gestures about 0.87 s. Profile region rendering/encoding and scheduling before changing resource limits.
- **Swap reacquisition:** swapping retains per-photo state but refetches both regions. A future optimization should preserve generation/request identity without unnecessary reloading.
- **Existing Library density:** the first mobile card's filename extends below the initial viewport; the photograph itself is visible. Short-laptop Develop space is also limited. These rectangles did not worsen in the comparison audit.
- **Existing background work:** Library reload still requests one hidden Develop preview. Search and culling remain render-free.
- **Existing keyboard distance:** search to the first photo takes eleven Tab presses through filters. Consider an explicit, documented jump-to-grid action.
- **Uncertain timing change:** desktop/short-laptop return-to-Library medians rose in three samples while p95, requests and geometry stayed stable. Repeat before declaring a regression.

No MacBook, physical-drive, Safari, touch ergonomics, screen-reader or color-quality claim is made by these Linux checks. Image-analysis tooling failed during the comparison audit; observations are grounded in live DOM/CSS, focus, hit tests and request logs, with screenshots retained but no visual-model review claimed.
