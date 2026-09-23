# Duplicate-aware import — first of two Library safety slices

Baseline: merged PR52, main 02892f6f933e9d8d399c0b8fcb28d3c9e724df25, identical tracked tree to CI-verified 8ed28f6. Prior full gates: Linux1605backend/1078frontend/132browser and macOS872passed3skipped. No dependency changes. Browser RED captured at /tmp/raw-duplicate-red.log: renamed identical bytes returned201 and created a duplicate instead of200. Before audit /tmp/raw-duplicate-audit-before contains six real file-chooser actions across desktop/laptop/mobile before writers.

## Scope and behavior

Exact-byte duplicate-aware file import; preserve all existing records, edits and source bytes. Default app behavior skips duplicates and reports them separately from additions/failures. Explicit per-file Import another copy creates a new independent imported record with defaults, without overwriting the existing edit. Renamed identical bytes are duplicates; same filenames with different bytes are not. This is not visual similarity or a virtual-copy feature. Second separate PR will implement Recently removed/restore/permanent deletion; no trash implementation here.

## Frozen backend/API contract

Existing POST /api/images remains the upload endpoint. Optional header `X-Import-Duplicate-Policy` is strictly `skip` or `copy`; omitted header keeps legacy copy behavior so direct existing API consumers/fixture imports remain compatible. Frontend api.import explicitly sends skip by default; copy is sent only for explicit user choice.

- New record: HTTP201 + `X-Import-Outcome: added`, body ordinary ImageRecord.
- Confirmed existing match: HTTP200 + `X-Import-Outcome: duplicate`, body the selected existing ImageRecord. No new record and no edit reset.
- Reject invalid policies. No advisory preflight-only race: fingerprint/check and publication share the existing single-process import admission/HEAVY_LOCK.
- Hash upload bytes in bounded chunks while enforcing existing limits. Reject candidate substitutions/symlinks, preserve directory/descriptor ownership and clean only owned incoming scratch. Duplicate path must not invoke RAW decode or allocate its full image array.
- Find legacy imported records as well as newly fingerprinted records. Prefer bounded stat/size filtering and cached source fingerprints bound to source identity; do not hydrate/rewrite old adjustments just to add hash metadata. Any legacy backfill must be atomic, preserve unrelated fields and have failure tests. Do not trust an outdated hash after file replacement.
- Existing linked records carry source.fingerprint.sha256, but a stored fingerprint alone cannot make an offline/changed source usable. Match a linked candidate only after the current held-source validation succeeds; otherwise importing an independent working copy must remain possible. Clearly document actual supported match scope.
- Bound metadata/hash work. If duplicate checking cannot safely finish, report an explicit failure rather than silently importing a presumed nonduplicate or claiming complete duplicate detection. Never read arbitrary external paths through this new code path.

Frontend api.ts adds exported `DuplicateImport extends Error { image: ImageRecord }`. `api.import(file, policy?: 'skip'|'copy'): Promise<ImageRecord>` sends skip by default, returns ordinary record on201, and throws DuplicateImport only on verified200/duplicate response. Existing stubs returning ImageRecord remain valid. Ordinary failures remain APIError; unexpected200 without duplicate marker is not success.

## Frozen editor/UI contract

`ImportResult` gains optional `duplicates?: {file: File; image: ImageRecord}[]` to preserve legacy exact no-duplicate result shape. File references are temporary, not browser-storage payloads. Editor `importFiles(files, options?: {activate?: boolean; duplicatePolicy?: 'skip'|'copy'})` catches DuplicateImport separately and never adds its image to addedIds or resets that record's existing draft/history. Default calls api.import(file) (no unnecessary second argument); explicit override calls api.import(file,'copy'). At most a bounded set of duplicate File references are retained for explicit retry; guard/report oversized batches consistently.

ImportResults reports `N duplicate(s) skipped` separately, keeps default feedback compact, and exposes named duplicate rows through `Review duplicates`. It offers exact button `Import another copy` for each retained file (accessible context disambiguates rows). A confirmed copy replaces/updates that row and cannot be double-submitted; successful files/other unresolved duplicates from the batch must remain discoverable. Provide `Show existing photos` for confirmed duplicates, preserving current Develop drafts and using the established explicit Catalog reveal path. New copies use normal Show imported photos. Old result callbacks cannot reimport after replacement/navigation/disposal; scope copy to the retained immutable File, not whatever is currently selected.

Keep Add photos available, type-specific errors, keyboard result focus, default collapsed successful Develop feedback and non-obstructing narrow-screen results. Duplicate-only outcomes must be visible even in Develop, because there was no new activation to communicate success. No automatic resends for unknown outcomes. Do not call skipped duplicates failures or count them as newly added.

## Review-driven refinements

Recognized `503 / X-Import-Outcome: check-incomplete` is a distinct prepublication rejection exposed only after successful incoming-scratch cleanup. `ImportCheckIncomplete` preserves a File in optional `ImportResult.checkIncomplete`; only these named files gain an explicit copy override through `Review incomplete checks`. Generic failures/unknown outcomes never gain that override. A duplicate response for a changed linked generation goes through session invalidation; retained old-generation matches cannot reveal a newer record just because the ID matches.

Staging records exact created-file identities; cleanup preserves foreign, substituted and unknown entries. Raw descriptors are guarded through constructors/partial fdopen; metadata publication uses atomic no-replace linking. Only initial metadata-open absence means unpublished scratch; failed post-read validation means uncertainty. The folder thumbnail regression discovered during the full frontend run now resets failure state only on a changed revision before commit, not via an unconditional mount effect that can erase an early image error.

## Ownership

- Backend worker: backend/raw_studio/app.py, new dedicated backend import module if appropriate, new backend tests. No frontend or e2e writes.
- Frontend worker: api.ts/editor.ts/App.tsx/ImportResults.tsx/LibraryManagement.css and new focused frontend tests; existing UI tests only if API semantics legitimately require it. No backend/e2e/other docs writes.
- Parent: e2e/duplicate-import.spec.js, e2e/audit-duplicate-import.mjs, existing e2e fixture adjustments where needed, docs, builds/browser/full gates/PR.

## Verification

TDD backend/API/editor/UI. Exact-byte rename, same-name-different-bytes, legacy metadata, explicit copy preserving old edits, duplicate within same batch, concurrent skip calls, missing/changed/offline linked candidate, corrupted candidate/cache, upload limit, cleanup and fsync failures, unknown outcomes, repeated clicks and disposal. Real Canon CR2 duplicate should skip decode. Existing synthetic browser fixtures that intentionally create independent copies must either use genuinely distinct source bytes or make an explicit copy choice; never weaken original pixel/history assertions just to make counts pass. Parent owns rebuilds/browser after writers finish; serialize heavy suites and retain prior test storage.
