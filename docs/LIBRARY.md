# Library workspace

Implemented for [issue #1](https://github.com/hsy3418/raw-studio/issues/1). Verification results are recorded in [VERIFICATION.md](VERIFICATION.md); synthetic catalog checks are not a real-camera or Mac benchmark claim.

## Browse and edit

- Use **Library** to browse a paginated thumbnail grid. Use **Thumbnail size** to choose Small, Medium or Large.
- Each page contains at most 48 photographs. Previous/next controls move through the catalog without loading every thumbnail at once.
- Select a photograph, then **Open in Develop**, or open it with a double-click/Enter. Develop retains the existing filmstrip and nondestructive editing controls.
- Return to Library to continue browsing. Workspace, browsing selection, page, thumbnail size and scroll position are retained locally, including across reloads when browser storage is available.
- Thumbnails represent saved edits. An edit still being saved may not yet appear in the grid. Originals and HDR/focus/noise results have distinct badges.
- A failed thumbnail is shown honestly with a retry action, rather than an unrelated or invented image.

## While stacking

Use **Hide progress** to browse the library while a stack runs, then **Stack progress** to reopen progress/cancellation. Browsing does not change the job's source selection. Changes that conflict with the active job remain guarded.

## Storage and limits

Original files are not moved, renamed or modified. The library continues to manage local imported copies; no cloud service is needed. Thumbnail JPEGs are disposable local caches generated from the existing reduced-resolution linear preview, not full-resolution detail proofs.

The UI limits thumbnail traffic and grid elements through pagination. The compatible catalog API still returns all metadata: this release does not claim constant-memory catalog loading or an unlimited-size catalog. No Mac performance claim should be inferred from synthetic Linux measurements.

Search/sort/filter, ratings, albums, multi-selection into stacking, and full-resolution comparison have separate roadmap issues. They are not part of this release.
