# Duplicate import: measured workflow audit

Baseline is merged PR52 (`02892f6`), compared with the duplicate-aware import implementation. Same `e2e/audit-duplicate-import.mjs` actions, production Chromium, synthetic PNGs and isolated Catalog storage. Each viewport imports a new file and then renamed identical bytes via the visible Add photos/file chooser. Setup/readback/cleanup requests are not claimed as user latency. No visual-similarity or target-Mac speed claim.

## Results

Before, all six requests created new records (201); afterward each first import returned201 and each renamed repeat returned200/duplicate. The audit created six records before versus three after, and cleaned up only its owned IDs, restoring the prior catalog. No browser page errors were recorded. Explicit-copy behavior and existing-edit preservation are verified separately by browser tests.

- **1366px viewport:** repeated-import action to enabled state 48.19 → 46.66ms (one observation each); first filename bottom 585.73px, hit-testable at zero scroll.
- **1280px viewport:** repeated-import action to enabled state 49.05 → 47.31ms (one observation each); first filename bottom 575.00px, hit-testable at zero scroll.
- **390px viewport:** repeated-import action to enabled state 59.33 → 56.99ms (one observation each); first filename bottom 826.50px, hit-testable at zero scroll.

Small timings on tiny synthetic files are not a performance guarantee. Exact-byte matching avoids decoding a confirmed duplicate but can still read/hash candidates; the bounded candidate-scan limits are documented in the guide. The real Canon CR2 backend test forbids decode and metadata parsing on a confirmed repeated file. The production-browser test confirms actual Canon matching and unchanged original source bytes, not camera-quality improvement.

## Verification and preserved evidence

- Complete backend: **1,677 passed**, zero failures/skips. Complete frontend: **1,129 passed across 76 files** on Node22. TypeScript/production build and backend Ruff passed.
- Targeted production browser: **17 passed**, including renamed duplicate skip, explicit copies preserving edits, same-name different bytes, remaining mixed-batch choices, real Canon source integrity, strict check-incomplete recovery versus generic unknown outcomes, mobile primary controls, and existing add/remove workflows.
- Independent final read-only review passed after rollback/descriptor/generation/recovery fixes.
- **All 138 production-browser tests passed**, no failures/skips, on a fresh isolated complete rerun. Prior test storage restored hash-identically (129 files). Exact-head CI remains a separate gate recorded in the PR.
- The first complete run passed137 and failed one navigation fixture that intentionally needed independent records but reused identical bytes. Its fixture now contains unique PNG text metadata with unchanged decoded pixels; the containing suite and fresh complete run passed. Pixel-parity and history/navigation assertions were retained.

## Corrections discovered during implementation

Initial RED reproduced a renamed repeat creating another record. Additional REDs covered missing recovery controls and the expanded result panel pushing the first mobile filename below the screen. Compact default feedback now keeps Show existing photos reachable and presents per-file actions under explicit Review disclosures; photo/control sizes were not reduced.

Backend review found rollback deleting unowned entries, metadata overwrite, raw-descriptor constructor leaks and post-read disappearance being mistaken for unpublished scratch. Tests reproduced those boundaries. Cleanup now tracks created identities; metadata publishes without overwrite; all raw-FD handoffs are guarded; unknown ownership remains for inspection. Check-incomplete override is granted only for a recognized prepublication rejection after successful scratch cleanup.

Frontend review found missing explicit recovery for a bounded-check rejection and ID-only handling of replaced linked generations. Typed recovery now retains only eligible Files, and stale generations go through session invalidation rather than resetting same-generation edits or revealing a different incarnation.

The recurring folder-preview failure was reproduced deterministically: an error before the mount passive effect was erased by the unconditional reset. FolderCard now resets only when its own source revision changes before commit; Profiler tests cover mount, source refresh and rescan while retaining no-unrelated-retry assertions.

Earlier layout tests used identical synthetic buffers to represent multiple photographs. Those fixtures now encode explicit identity metadata or distinct colors, preserving their original geometry, source-retention and navigation assertions. Dedicated duplicate tests continue using identical bytes, including renamed inputs. No duplicate assertion was weakened to make old record-count tests pass.

## Limits

Private, trusted, single-writer app storage; no arbitrary same-UID namespace atomicity. Unknown scratch may need operator inspection. Candidate work/bytes are bounded, not constant-time or a filesystem-stall deadline. Legacy direct POST without the policy header keeps copy semantics; the application sends skip explicitly. Derived masters are not duplicate originals. Results/File handles are not durable across reload. Recoverable removal is the next separate slice and is not implemented by this PR. Screenshots are evidence captures; claims use DOM geometry/hit tests and real browser actions, not visual-model scoring.
