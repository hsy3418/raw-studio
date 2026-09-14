# Library search, sorting and filters — issue #2

Implementation contract. Completion evidence belongs in VERIFICATION.md. This extends issue #1 without implementing multi-selection (#3).

## Catalog metadata

- `ImageRecord.captured_at?: string | null`: optional ISO 8601 capture timestamp from EXIF DateTimeOriginal (DateTimeDigitized only when Original is absent). Do not substitute EXIF file modification DateTime for capture time. Strictly validate dates; missing/malformed EXIF leaves null.
- Persist capture time when importing. Use a valid matching OffsetTimeOriginal/OffsetTimeDigitized if available; otherwise retain the camera wall-clock ISO time without a fabricated offset. Frontend sorting interprets offsetless times in browser local time; warn that unknown camera timezone cannot establish cross-timezone chronology.
- `created_at` remains import/derived-creation time. Existing records and derived HDR/focus/noise images without capture time use created_at for capture sorting. No RAW re-decoding, lazy metadata migration or heavy-operation lock in GET /api/images.
- Continue returning the full catalog array. Search/sort/filter run over full metadata before slicing to 48 thumbnails; this does not implement server pagination or constant-memory metadata loading.

## Query and interaction

- Accessible input label: `Search filenames`. Literal, case-insensitive filename substring matching; trim query for matching, cap stored input at 200 characters. No regex evaluation or filesystem interpretation.
- Accessible select `Sort by`: options `Import date` (value import), `Capture date` (capture), `Filename` (filename).
- Accessible select `Sort direction`: `Descending` (desc), `Ascending` (asc). Default import descending, preserving current behavior. Stable equal-key ordering retains catalog order. Invalid/missing timestamps sort last rather than passing NaN into comparison.
- Accessible type checkboxes: `Originals`, `HDR`, `Focus`, `Noise`; none checked means all types, checked types combine with OR. Missing legacy kind means original. Type filters AND with the search and `Edited only` checkbox. Explain combination semantics in the UI.
- Edited means persisted adjustments differ from defaults appropriate to that image kind; default HDR tone mapping is not an edit. Compare normalized known adjustment values/curve points, not JSON key order. Pending unsaved edits are excluded until save succeeds. Reset to defaults removes an item from Edited only.
- `Clear search and filters` clears query, type choices and edited-only, retaining current sort and thumbnail size.
- One live status within Library announces page and result count, e.g. `Page 1 of 2 · 55 of 100 photographs`. Keep total catalog size visible separately. Clear empty-results message `No photographs match your search and filters.` with reset action. Do not claim files were deleted or show Import-empty state when filters merely hide them.
- Changing query, type filters, edited-only, sort or direction resets result page and scroll. Recompute page bounds against filtered results after save/import/delete/catalog reload; do not clamp against the unfiltered catalog.
- Preserve bounded validated query/sort/filter state across Library/Develop navigation and reload, with legacy storage compatibility and blocked-storage fallback.
- Browse selection and active Develop session stay separate. Filtering must not switch Develop, render other photos, overwrite pending edits, alter stack sources, or lose the current editor session. A filtered-out browse selection cannot enable opening an invisible result; preserve the ID for restoration or clear it explicitly, without selecting a different Develop image.
- Search/sort/filter remain usable during a stack while job progress/cancel stays reachable. No keyboard shortcuts intercept search/select editing. Responsive controls must not overflow a 390px viewport.

## Ownership during parallel implementation

- Backend worker owns backend/raw_studio and backend/tests changes for capture timestamp only. No frontend, docs, e2e or git commits.
- Frontend worker owns frontend/src changes for query controls, pure query helpers, state, type addition and tests. No backend, docs, e2e, build output commits or git commits.
- Parent owns this contract, e2e/library-query.spec.js and documentation; integration testing and independent review follow workers' completion. Do not overwrite existing e2e regressions.

## Required verification

- Observed RED then GREEN tests for capture metadata and query/UI behavior.
- Pure query: literal case-insensitive search, stable sorting both directions, missing/invalid capture fallback, multiple-kind OR plus edited AND, kind-specific defaults, full-catalog-before-pagination and input nonmutation.
- UI/state: accurate counts, empty/reset, filtered-page clamping, navigation/reload persistence, filtered-out selection, failed/pending save safety, live saved-edit membership and busy-job browsing.
- Backend: real EXIF-bearing generated JPEG import and persisted metadata, invalid/missing tags, timezone validation, originals unchanged, legacy listing still nonblocking.
- Production browser: real HTTP imports, searchable items beyond first page, actual sort order/capture fallback, combined types/edited, navigation/reload, keyboard and narrow viewport. Seeded derived metadata used only in isolated test storage must be labeled catalog fixtures, not algorithm validation.
- Existing backend/frontend/browser suites remain passing; rerun actual RAW import/edit/export regression separately from synthetic metadata claims. Mac performance remains unverified.
