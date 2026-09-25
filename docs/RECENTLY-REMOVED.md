# Recently removed

## Remove, restore, or delete permanently

Catalog **Remove selected** and Develop **Delete selected** both open a named **Remove from library?** confirmation, with Cancel initially focused. Confirmation moves only those app-managed records into retention. Target drafts are saved first using guarded writes; a failed or unresolved save blocks that photo. Other Develop drafts are preserved.

Open **Library → Recently removed**, select filenames, then **Restore selected**. Confirm **Restore photographs?** to return the records, saved edits, classifications, provenance and derived masters to Catalog. **Show restored photos** reveals the authoritative restored records without replacing another Develop draft. Restore does not silently deduplicate equal-byte photos or overwrite an occupied record ID. Linked metadata can be restored offline, but Develop/export still validates the original source.

**Delete permanently** requires a separate named confirmation. It deletes retained app-managed data and cannot be undone. Neither removal, restore nor permanent deletion modifies external original files. Each photo has its own outcome; batches are not atomic. No automatic expiry or purge occurs.

## Interrupted operations

**Check removal status** uses the retained operation identity, never resubmits the original removal/restore/deletion. A missing lookup after a lost response is unknown, not permission to resend. Known interrupted operations can run a separate locked reconciliation that checks directory ownership and completes safe durability bookkeeping; it never performs the original move or deletion automatically.

If status remains unsafe, preserve storage and tracking, restart the local service, then seek operator investigation. Corrupt metadata or changed directory ownership cannot be repaired by repeated checks. Corrupt/unavailable browser session tracking blocks new removals but does not hide valid retained photos or prevent their explicit restore.

The pending-removal identity is stored in browser session storage before POST. It is not a cross-browser or guaranteed post-tab-close journal. Durable receipts remain server-side. A server-confirmed outcome and failure to clean up local tracking are reported separately.

## Deliberate storage limits

- The lifetime budget is **1,024 removal receipts**, including restored, permanently deleted and failed admitted operations. Restore/purge does **not** free receipt slots. At capacity, new removal is rejected before any move; retained data is not evicted. There is no in-app receipt-compaction or migration tool yet. Do not delete receipts manually: they fence delayed requests against restored records.
- Listing defaults to 48 metadata-only records per page (maximum 200); it does not render thumbnails or decode RAWs. Startup discovery is bounded by the same receipt budget; overflow returns an explicit error instead of a misleading partial listing.
- Each metadata file is bounded to 64 KiB and nested JSON to depth 64. Invalid receipts remain diagnostic rather than being silently discarded. Unknown retained sizes are labelled unknown; known-byte subtotals are not presented as complete accounting.
- Retained and partially deleted derived masters continue to count toward the shared master quota. Retained bytes are logical file sizes, not a promise of immediately reclaimable disk space; open files, hardlinks and filesystem behavior can differ.
- Same-filesystem atomic no-replace rename is required (Linux/macOS implementations); no cross-filesystem copy/delete fallback. File and directory sync failures are reported as uncertain even when movement is visible.
- Use one local service process. This does not protect against a malicious same-user filesystem writer, hardware failure or loss of the disk. Recently removed is **not a backup**. Back up the entire app-data directory and originals separately; do not back up only the active image directories.
- Restore preserves saved photo data, not the browser's transient undo history or older import-result panels. Legacy direct API DELETE remains permanent and bypasses Recently removed; neither user-facing removal path uses it.

See [wire contract and safety plan](RECENTLY-REMOVED-PLAN.md). Linux browser/real-RAW verification, macOS automated checks and interactive testing on the target Mac are distinct gates.
