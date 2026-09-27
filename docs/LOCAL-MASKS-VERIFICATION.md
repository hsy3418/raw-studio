# Linear-gradient verification

## Scope and automated evidence

First slice of #13: up to eight named, enabled/inverted linear **exposure** gradients. Radial/brush/eraser tools and additional local adjustment types are not implemented. Baseline `ff74d63` is tree-identical to verified recovery commit `1dfb67d`.

- Final local backend: **1,972 passed**, no failures/errors/skips, fresh disk-backed scratch; two existing dependency-deprecation warnings.
- Final local frontend: **1,341 passed in 86 files**, Node 22; production typecheck/build passed.
- Targeted production Chromium: **12 passed**, including the existing mobile layout suite and a delayed-response active-drag race, plus decoded preview/export effects, one-gesture history, normal pointer-to-keyboard continuation, mobile panorama endpoint targeting, Frame-invariant stored endpoints, save failure/current-snapshot export, explicit preview retry and actual supplied Canon CR2 detail/export equality with source hashes retained.
- Final complete production Chromium suite: **154 passed in 11.1 minutes**, on the unchanged release bundle and fresh suite-managed backend/storage. Prior test storage was restored with verified SHA-256 file-manifest equality. Exact-commit Linux/macOS CI is recorded separately in the PR.

Numerical/API coverage includes strict shape/count/UUID/name/flag/range constraints; non-square isotropic fields; absolute tile and adjacent-region coordinates; crop/turn/flip/straighten and lens/detail composition; enabled/inverted/overlapping exposure; empty/neutral behavior; histogram pixels; saved thumbnail invalidation; original/HDR/focus/noise defaults; WB/Before/stack exclusions; guarded save/reopen; current and saved export capture; and unchanged source/master/preview bytes. Independent baseline comparisons found no pixel changes in 96 empty-mask rendering combinations. A complete pre-mask export snapshot hydrates only the absent new mask group; malformed explicit masks and missing old fields remain rejected.

Independent review found two preview recovery/request issues. Real mobile browser probes additionally reproduced overlapping panorama handles and missing keyboard focus after pointer use. Corrected component tests cover identical-URL decode retry, stale events, rapid-keyboard debouncing, pending-request coalescing, nearest-handle targeting and focus. Browser regressions exercise the latter two with actual pointer input rather than forced focus. A later re-review caught decode events crossing a disabled/re-enabled lifecycle; explicit generation fences now cover both API and image callbacks while preserving ordinary replacement-time drags. The complete initial browser run was 152 passed / 1 failed: an added toolbar button pushed the mobile photograph down by 77 px. Moving the trigger into Develop adjustments preserves the original compact toolbar; the unchanged geometry assertions now pass in the containing layout suite.

## Before/after common workflow

`e2e/audit-duplicate-import.mjs` uses **Import/Add photos and the real file chooser**, synthetic PNGs and a renamed exact-byte duplicate. [Structured observations](local-masks-import-audit.json) contain six before and six after samples; there were no page errors and owned-record cleanup preserved the original Catalog membership.

- 1366×900: initial import 99.6 → 95.2 ms; duplicate skip 46.9 → 46.0 ms.
- 1280×800: initial import 67.8 → 65.1 ms; duplicate skip 47.6 → 47.1 ms.
- 390×844: initial import 77.0 → 65.2 ms; duplicate skip 56.1 → 57.8 ms.
- First filenames stayed hit-testable at document scroll zero, with unchanged bottom coordinates of 585.73 / 575 / 826.5 CSS px respectively.

These are single observations per scenario, not statistical speedup claims. The after-import probe preceded the final preview/focus corrections; those corrections do not establish a new import benchmark.

## Mask-specific probe and limits

`e2e/audit-local-masks.mjs` drives actual modal opening, gradient addition and numeric commits using a synthetic 1200×800 PNG at the same three viewport sizes. It records debounce-inclusive preview/save readiness, raw request paths, layout/hit tests and Chrome JS-heap samples. Poll intervals are explicitly 10/20/30 ms to avoid the coarse assertion-polling quantization in earlier exploratory measurements. Final [measurements](local-masks-workflow-audit.json): modal open 158–159 ms; add-to-preview 529–564 ms; add-to-saved 757–773 ms; six repeated numeric updates 507–516 ms. These include the intentional 250 ms coalescing delay and do not meet a general 200 ms image-feedback target. Handles update locally before the rendered image. Each observed numeric update made two preview requests (main Develop plus locating preview), not a request per intermediate pointer position. Chrome JS heap is recorded per sample, not promoted to a peak-RSS guarantee.

JS heap is not total browser or native-service RSS. The analytic field adds bounded ≤256×256 coordinate/weight tiles; native RAW decoding and export RGB allocation retain their separate whole-image budgets. The modal deliberately shows the complete corrected source, not the current crop, and uses ordinary scrolling on narrow screens.

Linux headless/CI timing is not interactive MacBook, Safari, physical-drive or perceptual-quality validation. The supplied Canon CR2 verifies one real decoding/editing path, not universal camera support or a matched stacking sequence. Fit/thumbnail pixels remain affected by reduced-source processing and JPEG; exact pixel equality is asserted for full-resolution detail versus unresized lossless PNG output, not for arbitrary previews.
