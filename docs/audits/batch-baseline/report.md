# Batch export baseline and initial RED

Baseline commit: `d86f4f829651bb965d52ac30c5a6b95ef2aa58f4` (PR #50, selective reuse/presets). Batch implementation began on `feat/batch-export` only after the prior feature's complete local suites, independent reviews and final performance/UX audit. The tracked processing/frontend source was unchanged when the next branch and initial RED were created.

## Reused unchanged baseline evidence

The immediately preceding [reuse-final report](../reuse-final/report.md) is the before measurement for batch export, not a new duplicate measurement or Mac benchmark. Its final bundle was `index-HkwtLN6g.js` / `index-DQ0G4saP.css`. The original unmodified browser/backend probes are reused after batch integration. No old batch-job timing exists because the operation was not implemented; new preparation/download timings must be reported as new-feature observations, not a manufactured speedup.

Baseline local suites: 1,425 backend, 881 frontend across 61 files, production build, and all 113 production-browser tests. Subsequent exact-head [CI run 35697823495](https://github.com/hsy3418/raw-studio/actions/runs/35697823495) confirmed those Linux counts and 692 macOS passes / 3 skips on the same commit. The macOS smoke suite is not target-Mac interactive-performance evidence.

Baseline main measurements include 279 requests before edit reuse and 285 after edit reuse (the latter is batch's actual baseline), 165 thumbnails, unchanged fitted-photo geometry, and no image-request fan-out for selective reuse. Desktop Library/Develop/detail medians on batch's baseline: 103.20 / 136.87 / 338.02 ms. Desktop return-to-Library: 37.15 ms. Native fixed-region cold/warm medians: 2048.47 / 182.26 ms per request. Raw samples, fixture hashes, cache bytes and sampled RSS are retained in the linked report/JSON.

## Initial production-browser RED

`e2e/batch-export.spec.js` imported two synthetic photographs through real HTTP, opened Catalog, explicitly selected both, and expected the shared Export action to be enabled. On the unchanged baseline it failed exactly at that assertion: Export remained disabled in Library. The 2-second assertion failed after successful import/selection, not missing fixtures or server setup.

Run: 1 failed, 0 passed/skipped; duration 4135.854 ms. The fresh-storage browser runner confirmed unchanged bundle, restored pre-existing test storage with exact file-manifest equality, and released port8000. This RED was observed before implementation workers were dispatched. Later test adaptations must retain explicit-target, original-hash, decoded-pixel and current-versus-saved invariants.

The previous single-export UI tests were subsequently adapted to Export photographs → Prepare export → a native Download image/ZIP link. Legacy binary API export remains separately covered. Test-only transport failure uses real headers/partial bytes and verifies Download.failure; no fabricated encoded results or job responses are substituted.
