# Library workspace

Implemented for [issue #1](https://github.com/hsy3418/raw-studio/issues/1) and [search/sort/filter issue #2](https://github.com/hsy3418/raw-studio/issues/2). Verification results are recorded in [VERIFICATION.md](VERIFICATION.md); synthetic catalog checks are not a real-camera or Mac benchmark claim.

## Browse and edit

- Use **Library** to browse a paginated thumbnail grid. Use **Thumbnail size** to choose Small, Medium or Large.
- Each page contains at most 48 photographs. Previous/next controls move through the catalog without loading every thumbnail at once.
- Select a photograph, then **Open in Develop**, or open it with a double-click/Enter. Develop retains the existing filmstrip and nondestructive editing controls.
- **Export** is available only in Develop and names the active photograph before download. In Library, first use **Open in Develop**; simply selecting a card never changes the active edit or its export target. Library batch export is not implemented.
- Return to Library to continue browsing. Workspace, browsing selection, page, thumbnail size and scroll position are retained locally, including across reloads when browser storage is available.
- Thumbnails represent saved edits. An edit still being saved may not yet appear in the grid. Originals and HDR/focus/noise results have distinct badges.
- A failed thumbnail is shown honestly with a retry action, rather than an unrelated or invented image.

## Find photographs

- **Search filenames** matches a literal, case-insensitive substring across the full catalog, not just the visible page. Spaces around the query are ignored for matching.
- **Sort by** offers Import date, Capture date or Filename, with explicit ascending/descending direction. Default: newest imports first. Equal keys retain catalog order; unusable dates sort last.
- Capture dates come from EXIF at import time. Missing/invalid capture dates, legacy imports and derived stack results fall back to import/creation date. Existing photos are not re-decoded to backfill EXIF. If a camera recorded no timezone, its wall-clock time is interpreted in the browser's local timezone; cross-timezone chronology is not guaranteed.
- Select **Originals**, **HDR**, **Focus** or **Noise** to include any of those types; none selected includes all types. Filename search and **Edited only** further narrow the result.
- **Edited only** reflects successfully saved adjustments differing from the defaults for that image kind. Default HDR tone mapping is not an edit. Pending/failed saves do not change membership; resetting and saving removes an image from this filter.
- The result count distinguishes matches from total photographs. No matches does not mean any files were deleted. **Clear search and filters** restores all types/search results while retaining sort and thumbnail size.
- Query, sorting and filters survive Library/Develop navigation and reload when browser storage is available. Query changes reset the page/scroll. Filtering never changes the active Develop photo or stack sources, and a hidden browsing selection cannot be opened through the Library button.

## While stacking

Use **Hide progress** to browse the library while a stack runs, then **Stack progress** to reopen progress/cancellation. Browsing does not change the job's source selection. Changes that conflict with the active job remain guarded.

## Storage and limits

Original files are not moved, renamed or modified. The library continues to manage local imported copies; no cloud service is needed. Thumbnail JPEGs are disposable local caches generated from the existing reduced-resolution linear preview, not full-resolution detail proofs.

The UI limits thumbnail traffic and grid elements through pagination. The compatible catalog API still returns all metadata: this release does not claim constant-memory catalog loading or an unlimited-size catalog. No Mac performance claim should be inferred from synthetic Linux measurements.

Ratings, albums, multi-selection into stacking, and full-resolution comparison remain separate roadmap issues. They are not part of this release.
