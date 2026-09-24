# Recently removed verification

## Evidence scope

The implementation is based on duplicate-import parent `7c9e085`. The PR is stacked while that parent remains unmerged. Local results below are not CI results; the PR records exact-commit CI evidence separately.

The focused Linux recovery run initially passed 125 backend tests (temporary on-disk storage), 1,192 frontend tests under Node 22, 28 isolated decoder-worker tests and a production build. Twenty targeted Chromium tests exercised Catalog/Develop removal, saved and dirty targets, failed-save refusal, corrupt tracking, typed capacity rejection, named Cancel/restore/purge, mobile hit testing and the supplied Canon CR2. Independent review then found additional durability/accounting and explicit-recovery edge cases; these were fixed with regressions, passed independent re-review and were included in the complete runs below.

After the four review fixes, the complete frontend suite passed **1,196 tests in 81 files**, with a fresh production build. The complete backend suite passed **1,809 tests**, zero failures/errors/skips, in **278.06 seconds** on fresh disk-backed temporary storage. Ruff passed for the new storage/recovery modules and tests. The final production-browser rerun passed **146 tests in 10.1 minutes** against the unchanged rebuilt UI and fresh suite-managed service/storage. Prior test storage was restored with a verified SHA-256 file manifest. The synthetic 2,000-record scale probe mounted 48 grid images and made exactly 48 thumbnail requests for 48 unique IDs; navigation to first thumbnail was 572 ms. This bounds thumbnail traffic/DOM, not full-catalog metadata memory.

The first complete backend attempt was interrupted with exit 137 before a JUnit report was emitted. Its progress log contained a real test failure: master-quota scanning rejected an unrelated regular `clean.dng` at the storage root. The existing native noise test reproduced HTTP500; a new small regression reproduced the namespace error. The fix ignores ordinary root files while retaining symlink/nonregular rejection and active/retained master accounting. The focused native group then passed eight tests, followed by the complete 1,809-test pass above. Do not count the interrupted run as passing. The cause of its termination remains unconfirmed: service-local OOM counters were zero; ancestor counters contained historical events without enough evidence to attribute them to this run.

An exploratory frontend run under host Node 26 failed because native localStorage interfered with jsdom cleanup; Node 22 is the documented/CI runtime and passes. This is not a Node 26 compatibility claim.

## Repeatable before/after import and layout probe

`e2e/audit-duplicate-import.mjs` drives **Add photos** and the real file chooser against the production app with a synthetic 96×64 PNG. The second file has identical bytes and a changed name. The [raw observations](recently-removed-import-audit.json) omit private photographs and paths. Baseline observations were collected before recovery implementation; final import/layout observations were collected before the last review corrections.

- 1366×900: initial import 90.4 → 78.9 ms; duplicate skip 46.2 → 47.1 ms.
- 1280×800: initial import 76.7 → 65.5 ms; duplicate skip 49.2 → 47.7 ms.
- 390×844: initial import 72.1 → 66.1 ms; duplicate skip 56.8 → 57.1 ms.
- Each stage has six observations, one per case; these are not statistical speedup estimates or RAW timing claims.
- All observations were at document scroll zero, with first filename hit-tested successfully. Filename bottom stayed at 585.73, 575 and 826.5 CSS px for the respective viewport sizes. No page errors occurred; imported fixture records were cleaned up with baseline Catalog IDs preserved.

The targeted production-browser checks separately verify mobile restore Cancel is initially focused, at zero dialog scroll, inside the viewport and hit-testable. Restore reveals the retained photo while preserving saved exposure and original source hashes; permanently deleting app-managed retention leaves the source fixture unchanged. Typed-capacity and save-failure cases use explicit HTTP fault injection and are not real disk-full tests.

Linux headless timings do not establish interactive MacBook/Safari performance, filesystem power-loss durability or photographic color quality. Native macOS tests exercise real filesystem/descriptor behavior in CI, not the user's physical external drive. The supplied single CR2 is not a matched stack sequence. Retention does not add camera support or improve stacking quality.
