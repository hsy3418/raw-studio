# Library-management performance and UX verification

This is a before/after production-Chromium audit on Linux, not a target-Mac speed or camera-quality claim. Baseline is merged main `315f532`; before/after use the same committed `e2e/audit-library-management.mjs` probe, synthetic 640×426 PNGs, isolated storage and viewports. Setup imports are excluded from navigation measurements.

Each phase contains 11 measured actions: three fresh-browser-context Catalog navigations at each of three viewports, plus two visible-header import actions. Eight real API-imported photos form the catalog; two more are imported through the browser file chooser. All ten owned records are removed and original baseline catalog IDs read back after each phase. Raw measurements include every sample and request path.

## Observed default-layout changes

- **1366px wide:** grid top 434 → 363px; first filename bottom 656.73 → 585.73px. Navigation-to-decoded-thumbnails median 125.66 → 125.32ms, n=3 per phase.
- **1280px wide:** grid top 434 → 363px; first filename bottom 646.00 → 575.00px. Navigation-to-decoded-thumbnails median 125.10 → 126.65ms, n=3 per phase.
- **390px wide:** grid top 678 → 554.5px; first filename bottom 867.50 → 744.00px. Navigation-to-decoded-thumbnails median 121.37 → 122.94ms, n=3 per phase.

Thumbnail dimensions are unchanged in all three viewports. Each measured navigation made 11 API requests in both phases. At 390×844 the first filename now fits and is hit-testable before any card click, focus or automation scroll. These small timing differences do not establish a speedup; the verified gain is less toolbar obstruction, not native decode acceleration.

## Functional photographer acceptance

Production-browser tests now cover persistent Add photos; correct single/multiple Catalog removal while a different photo is active in Develop; named Cancel-safe confirmation; typing Backspace in Search; filtered imports; Browse folders import destination; explicit reveal/selection; mixed valid/corrupt files; original Canon CR2 import and source hash preservation; post-import mobile filename/card hit targets; and legacy Develop filmstrip removal/export targeting. The focused gate passed 14 tests after integration corrections.

The full backend gate passed 1,601 tests. Node22 frontend gate passed 1,078 tests across 72 files. TypeScript/production build and backend Ruff passed. A fresh complete production-browser run passed **all 132 tests, no skips**, with prior test storage restored hash-identically (129 files). Exact pushed-head CI is recorded separately in the PR; local verification does not imply CI success.

## Review corrections and run history

- Initial browser RED reproduced missing Add photos/Remove selected and the below-viewport mobile filename. These were implementation failures, not mocked assertions.
- Review caught retained-import reveal always returning to page 1 and simultaneous result panels. Both received regressions and corrections: reveal computes a target's page; result panels are mutually exclusive and reopenable with focus restoration.
- Browser integration caught the first result panel covering the Develop filmstrip. Successful Develop imports now retain collapsed results; errors remain available. Mobile feedback uses compact header flow; a physical hit-test caught and corrected additional padding pressure without shrinking photos or 40px controls.
- Existing HDR tests were updated to expect background Import disabled while a native modal is open, and explicitly enabled after closing it. Same-dialog retry/cancellation checks remain.
- First broad frontend pass had two intentional-modal expectation mismatches and one non-reproduced folder-preview failure. The containing folder suite passed six separate runs without alteration; later complete frontend runs passed. No claim is made that the isolated passes explained that first folder failure. Final complete-suite success is the delivery gate.
- One integration invocation omitted RAW_STUDIO_TEST_DATA_DIR for an external test service; those export checks failed at their fixture prerequisite. They passed after using the actual isolated service storage. A timed-out obstructed filmstrip test retained two test copies; their metadata/ownership was verified and the isolated catalog cleaned before retesting.
- The initial backend launcher could not find uv in its background PATH. An absolute project Python invocation then ran against RAM-backed scratch but was killed by its worker memory cgroup near the RAW tests (kernel OOM evidence retained locally). The RAM-backed scratch was removed only after its PIDs exited. A fresh complete disk-backed run passed all 1,601 tests; the interrupted run is not counted as success.
- Host Node26 exposes incompatible native Web Storage behavior in the existing test setup. Baseline and final frontend verification use CI's Node22.

## Limits

Expanded filters and long error lists may still require scrolling; duplicate detection, recycle-bin/undo removal and external-original deletion are not implemented. Import outcomes are temporary UI state, not resumable server jobs. Physical disks, Safari and a person's actual Mac interaction/performance remain separate validation targets.

Screenshots are captured evidence. The image-analysis provider failed during the original exploratory audit, so assertions are grounded in DOM geometry, decoded-image readiness, native browser interactions and hit tests—not claimed visual-model inspection. No photograph quality score is inferred from synthetic fixtures.
