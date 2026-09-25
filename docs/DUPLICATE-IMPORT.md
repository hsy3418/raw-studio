# Duplicate-aware photo import

## Normal workflow

**Add photos** and the header **Import** now check whether the exact file bytes already exist in the active Catalog. Renaming a file does not bypass this check. Two different files with the same filename remain independent photographs; this is not visual-similarity detection.

A confirmed duplicate is **skipped**, not counted as an addition or failure. Existing saved edits, ratings, flags and active Develop drafts are not reset. **Show existing photos** reveals the matching current record(s) in Catalog without changing the Develop session. A retained match that has since been removed or replaced is labelled rather than revealing a different generation under the same ID.

For an intentional independent working copy, open **Review duplicates** and choose **Import another copy** beside the named file. That explicit action creates a fresh record with default edits and leaves the older edited record intact. Other successful additions and unresolved duplicate choices from the batch remain available. This is a full imported working copy, not a storage-sharing virtual copy.

Reports are compact by default so duplicate feedback does not push the first mobile photograph out of reach. Per-file choices are disclosed on request. File references and results are page-session state; reload retains the Catalog but does not retain local file handles or a resumable import queue.

## When a check cannot finish

Duplicate checking has bounded metadata and source-read work. A recognized **duplicate check incomplete** result means checking was rejected before publication and its incoming scratch was safely cleaned up. Open **Review incomplete checks** to explicitly import that named file as another copy without checking duplicates.

Generic server/storage failures or lost responses are different: the outcome may be unknown. They do not offer this override and are never automatically resent. Check Catalog before selecting the file again. Partially completed batches retain known successes and distinguish confirmed duplicates, incomplete checks and other failures.

Each browser import batch is limited to 200 files. Existing per-file upload/decoder limits remain enforced for skipped checks and explicit copies.

## Match scope and limits

- Active published original records, including older imported records without stored fingerprints, are candidates. Derived HDR/focus/noise masters are not treated as duplicate original uploads.
- Registered linked records are eligible only after current source validation; an offline/changed source is not made usable merely because an old fingerprint matches. Importing an independent working copy remains possible.
- Managed candidates use current no-follow descriptor reads and size filtering. No persistent hash index or metadata backfill is introduced; existing edit metadata is not rewritten merely to check a duplicate.
- Work is capped at 8,192 root entries, 4,096 UUID directories including incoming scratch, 256 KiB per metadata document, 16 MiB aggregate metadata and 512 MiB candidate hash reads in bounded chunks. Unsafe/unreadable candidates and exhausted budgets do not silently become presumed nonduplicates.
- These are bounded work/byte checks within the existing private single-writer storage model, not a filesystem-wide guarantee against arbitrary external writers or a deadline for a stalled filesystem.
- Failed setup with unknown ownership can retain scratch for operator inspection; the application does not delete foreign or substituted entries to force cleanup success.

## API compatibility

`POST /api/images` accepts `X-Import-Duplicate-Policy: skip` or `copy`. The app explicitly sends `skip` by default. Omitting the header preserves legacy low-level API copy behavior.

- New record: **201**, `X-Import-Outcome: added`, ordinary ImageRecord body.
- Confirmed duplicate: **200**, `X-Import-Outcome: duplicate`, existing ImageRecord body.
- Safely rejected duplicate check: **503**, `X-Import-Outcome: check-incomplete`; explicit override is allowed only for this exact contract, not arbitrary 503 responses.

The next separately reviewed slice adds Recently removed. This document does not claim that removal is already recoverable.
