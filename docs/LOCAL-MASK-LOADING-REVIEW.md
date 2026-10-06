# Independent UX review: final frozen build

The following is Peanut’s scoped final review, retained separately from the parent’s full-suite evidence. Earlier revisions and faulty harness summaries are not acceptance evidence for this build. Parent verified that the source/bundle manifest matches the reviewed version.

## Revision 6 (2026-10-06 00:1x UTC) - ACCEPTED (scope: loading/feedback fix)
Build: manifest revision 6 (v1-v5 retained), 0 mismatches; served index 4f7d74edf434, index-DihLcTWZ.js 653160a2f3be, index-C9BtZgjf.css 813bad452c41 (CSS unchanged vs rev5); own rebuild (rebuild6/) byte-identical. Delta vs rev5: retryPreview() guard only (+ tests); CSS, e2e specs, ci.yml unchanged.
Component evidence (my copy, vitest): LinearGradientDialog.test.tsx 77/77 pass on rev6; same test file against rev5 source: 2 failed (preserves focus outside error region on Done / Add radial) -> guard tests are real RED->GREEN.
Browser (headless Chromium): reach 24/24; probe 61 PASS, remaining FAILs = known harness artifacts (hit.vh rows, 3 keyboard viewport-y rows); midpress/503-held x4 PASS. Focus (before -> window click-capture focus -> after): keyboard Retry -> Retry -> Add linear (844 CR2, 390, 320); mouse from Close -> Retry (native) -> Add linear (1366, 844 CR2); existing-mask update failure -> SELECT (1366, 844 CR2, injection on crop 1/masks 1); refail keeps Add linear; user to Done stays Done; Escape in-flight -> opener. Alert = short label only, mounted with error (not persistent).
Unverified: Firefox, Safari, target Mac, real touch, screen reader announcement, Retry->busy real UI path, full regression. 1920 re-center separate.
