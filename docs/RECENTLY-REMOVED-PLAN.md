# Recently removed — second approved Library safety slice

Baseline: duplicate-import commit `7c9e085e898264cd0529d581536ed2c85800b081`; prior local verification was 1,677 backend / 1,129 frontend / 138 browser tests. PR #53 CI is separate; this branch is stacked on it until merge. This document defines the implemented recovery contract. See [user guide](RECENTLY-REMOVED.md) and [verification evidence](RECENTLY-REMOVED-VERIFICATION.md) for exercised behavior and remaining limits.

## User behavior

Both Catalog and Develop removal move app-managed photos, edits, review/provenance and derived masters to **Recently removed**. External sources stay untouched. No automatic expiry or startup purge. This is not an off-machine backup.

Persist target drafts with guarded saves before moving, or fail that target explicitly; never silently discard unsaved edits under a recovery promise. Settle existing writers without automatically retrying a failed write; unrelated Develop drafts remain unchanged. The named confirmation remains **Remove from library?** / **Remove from library**, with safe Cancel and new recoverability wording. Develop may retain its existing visible Delete selected label for compatibility only if its confirmation clearly describes a recoverable move.

Library source navigation adds exact **Recently removed** button, discoverable when empty/populated. Region **Recently removed** lists paginated metadata-only entries (48 default, max200), filename/time/retained bytes/state. No unsafe source_context on trash directories. Row checkbox accessible name **Select {filename}**; row data-removal-id attribute. Exact **Restore selected** opens **Restore photographs?**, safe Cancel, exact **Restore** confirmation. Exact **Delete permanently** opens **Delete permanently?**, safe Cancel and exact **Delete permanently** confirmation. Show successful restores via exact **Show restored photos**, without replacing the current Develop draft. Partial failures remain named.

Explicit restore preserves independent edits even if another active imported copy has identical bytes; do not silently deduplicate recovery. An occupied original image ID (including linked reindex) is a conflict: preserve both, never overwrite a directory/symlink/active record. Offer Show existing where actionable. Restoring linked metadata is allowed offline; actual Develop/export source validation remains mandatory and does not rewrite its old fingerprint.

## Frozen public types/routes

Use these shape names for backend/frontend alignment (timestamps ISO UTC):

```
RemovedEntry {
 removal_id: string; image_id: string; image: ImageRecord | null;
 removed_at: string; managed_bytes: number | null;
 state: 'removed' | 'pending' | 'recovery_required' | 'delete_failed';
 error?: string;
}
RemovalStatus {
 removal_id: string; image_id: string;
 state: 'pending' | 'removed' | 'restored' | 'deleted' | 'failed' | 'recovery_required' | 'delete_failed';
 entry?: RemovedEntry; error?: string;
}
RemoveRequest { removal_id: UUID; expected_generation: string; expected_record_token: string }
RemovedListing { items: RemovedEntry[]; total: number; managed_bytes: number; receipt_count: number; receipt_limit: number; accounting_complete: boolean }
```

- POST `/api/images/{image_id}/remove` with RemoveRequest -> RemovalStatus,200 only for confirmed completion/current idempotent receipt. Same removal_id/request never removes a later restoration.
- GET `/api/removed-images?offset=0&limit=48` -> RemovedListing.
- GET `/api/removed-images/{removal_id}` -> RemovalStatus. Status reads must remain responsive and truthful; missing lookup is ambiguous if POST can still arrive.
- POST `/api/removed-images/{removal_id}/reconcile` -> RemovalStatus. Explicit locked reconciliation may finish safe bookkeeping/fsync for a known directory identity; never moves, restores or deletes payloads. GET stays read-only.
- POST `/api/removed-images/{removal_id}/restore` -> RemovalStatus (state restored on confirmed success). Frontend refreshes authoritative Catalog; never installs an old stored record solely because an old restore receipt exists.
- DELETE `/api/removed-images/{removal_id}` ->204 only after permanent payload cleanup and sync. Keep a minimal deleted receipt for delayed-request safety.
- All reads no-store. Structured HTTP errors `{code,message}` allowed; extend APIError compatibly while retaining old string/validation-list support.

Existing DELETE `/api/images/{id}` remains permanent for legacy low-level clients and fixture cleanup; **neither user-facing remove path may call it** after this change.

Frontend new `trash-api.ts` exports `trashApi.list(offset?,limit?)`, `status(removalId)`, `reconcile(removalId)`, `remove(imageId,request)`, `restore(removalId)`, `purge(removalId)` with above types in `trash-types.ts`. api.ts remains owner of generic errors and guarded mutation headers. Editor owns batch removal and target-draft safety; App/new RecentlyRemoved component owns view and restore/purge outcomes. Parent writes browser tests against these accessible names.

## Incarnation and stale actions

Add optional `ImageRecord.record_token` and equivalent backend/frontend helper: explicit record_token, else source.generation, else record.id. Derive legacy tokens without rewriting metadata. Restore assigns a fresh persisted token, preserving image ID, external source fingerprint/generation, created_at and edits/provenance.

New UI guarded save/apply-edits/review requests carry `X-Record-Token`, checked under image_lock. Preserve existing expected_generation/adjustment CAS behavior. Add `expected_record_token?` to frontend SaveGuard if useful, but do not accidentally send unsupported body fields: API helper may move it to the header. applyEdits/review may accept an optional third token argument. Backend omitted-header behavior remains explicitly legacy; current UI must send tokens.

Session-current/replacement and retained capture identities must include the token. Invalidate old same-ID responses/writers/compare/reveal after restoration; preserve same-token unrelated drafts/history. Thumbnail publication/key must fence restored incarnations so old background work cannot publish into a replacement. Trace remaining mutation/export captures and protect them where they can act on a restored identity; do not assume linked generation alone covers imported/derived records.

## Storage / state transitions

Lazy private `.trash/<removal_id>/record/` retains the entire app-managed directory, with versioned manifest beside it. Validate confined UUID names/types and refuse symlinks. Same-filesystem rename only; no shutil.move copy/delete fallback. Write/fsync intent before movement, establish retained file durability, then sync source/destination parents before success. Restore never overwrites any existing destination; use no-replace primitive or explicitly document the trusted single-writer locked fallback, not os.replace.

Manifest/receipt states track move/restore/purge intent. Recover startup by inspecting actual source/payload locations under locks: never roll back by deleting an uncertain side. Conflicts/invalid manifests remain visible recovery_required. Partial purge remains delete_failed with residual bytes and no false Restore success. No cleanup of unknown ownership or automatic expiry.

Keep bounded metadata reads/listing and a conservative finite intent/receipt cap (document chosen value). At capacity reject new removal, never evict retained photos or fall back to permanent deletion. Retain terminal receipts so reused/delayed IDs cannot mutate a later incarnation. Explicit status reconciliation may finish interrupted safe bookkeeping; distinguish observed namespace state from confirmed durability. Do not fabricate a missing POST as successful removal.

## Concurrency / accounting

All four stack/export source-in-use guards remain before/after HEAVY_LOCK. Freeze lock order; image locks are striped/non-reentrant, so avoid same-stripe double acquisition. Close mappings before moving. Do not place huge file operations inside metadata listings.

Shared stack master quota must include active + removed + partial-purge masters. Current root-only glob would permit remove-and-stack quota bypass. No new arbitrary upload-library quota. Same-filesystem movement does not duplicate payload bytes. Open downloads can defer disk reclamation after purge; report retained managed bytes, not promised immediate free space.

## Ownership and verification

- Backend worker: new trash modules/models, app routes, storage token/transition helpers, guarded mutation validation, shared master accounting, thumbnail publication fencing, new backend tests. No frontend/e2e writes.
- Frontend worker: trash-types/API/view, shared ImageRecord/SaveGuard/token helpers, api/editor/App, removal and mutation-guard tests. Own frontend updates needed for the intentional soft-remove/token semantics. No backend/e2e writes.
- Parent: new e2e/recently-removed.spec.js; updates to prior removal assertions; before/after audit, docs, integration/review/CI/publication. Legacy direct DELETE cleanup remains unchanged.

TDD round trips for uploaded PNG/Canon, linked offline/changed sources and all derived kinds, exact source/master hashes and edits/review/provenance; stale tokens after restore, destination directory/symlink conflict, duplicate content preservation, all job guards, target-save failure/unknown outcomes, unrelated dirty session, every rename/fsync/intent failure and restart, partial purge and master quota retention. Browser visible controls/Cancel/keyboard/reload/Show restored and desktop/mobile hit tests. Re-run full suites and exact-head Linux/macOS CI. Keep restored photo data separate from UI-only undo history, which is not promised across reload.
