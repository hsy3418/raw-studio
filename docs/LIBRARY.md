# Library workspace

Implemented for [issue #1](https://github.com/hsy3418/raw-studio/issues/1) and [search/sort/filter issue #2](https://github.com/hsy3418/raw-studio/issues/2). Verification results are recorded in [VERIFICATION.md](VERIFICATION.md); synthetic catalog checks are not a real-camera or Mac benchmark claim.

## Browse and edit

- Use **Library** to browse a paginated thumbnail grid. Use **Thumbnail size** to choose Small, Medium or Large.
- Each page contains at most 48 photographs. Previous/next controls move through the catalog without loading every thumbnail at once.
- Select a photograph, then **Open in Develop**, or open it with a double-click/Enter. Develop retains the existing filmstrip and nondestructive editing controls.
- **Export** is available only in Develop and names the active photograph before download. In Library, first use **Open in Develop**; simply selecting a card never changes the active edit or its export target. Library batch export is not implemented.
- Return to Library to continue browsing. Workspace, primary browsing photograph, page, thumbnail size and scroll position are retained locally when browser storage is available. Multi-selection is retained during workspace navigation, but reload restores only the remembered primary photograph, not the full set.
- Thumbnails represent saved edits. An edit still being saved may not yet appear in the grid. Originals and HDR/focus/noise results have distinct badges.
- A failed thumbnail is shown honestly with a retry action, rather than an unrelated or invented image.

## Find photographs

- **Search filenames** matches a literal, case-insensitive substring across the full catalog, not just the visible page. Spaces around the query are ignored for matching.
- **Sort by** offers Import date, Capture date, Filename, Rating or Flag, with explicit ascending/descending direction. Default: newest imports first. Equal keys retain catalog order; unusable dates sort last.
- Capture dates come from EXIF at import time. Missing/invalid capture dates, legacy imports and derived stack results fall back to import/creation date. Existing photos are not re-decoded to backfill EXIF. If a camera recorded no timezone, its wall-clock time is interpreted in the browser's local timezone; cross-timezone chronology is not guaranteed.
- Select **Originals**, **HDR**, **Focus** or **Noise** to include any of those types; none selected includes all types. Filename search and **Edited only** further narrow the result.
- **Edited only** reflects successfully saved adjustments differing from the defaults for that image kind. Default HDR tone mapping is not an edit. Pending/failed saves do not change membership; resetting and saving removes an image from this filter.
- The result count distinguishes matches from total photographs. No matches does not mean any files were deleted. **Clear search and filters** restores all types/search results while retaining sort and thumbnail size.
- Query, sorting and filters survive Library/Develop navigation and reload when browser storage is available. Query changes reset the page/scroll. Filtering never changes the active Develop photo or stack sources, and a hidden browsing selection cannot be opened through the Library button.

## Select and merge

In **Library → Catalog**:

- Plain click selects one photograph; Ctrl/Cmd-click toggles a photograph; Shift-click selects a range in the full filtered/sorted results, across pages. Ctrl/Cmd+Shift adds a range.
- Arrows move selection and focus; Shift+arrows/Home/End extends the range. Ctrl/Cmd+arrows moves focus without changing the selected set. Space toggles the focused card; Enter opens it; Escape clears selection. Ctrl/Cmd+A selects all results only while a card has focus, never while typing in search.
- **Select all results** and **Clear selection** provide pointer/touch alternatives. The count includes all selected matching results, not just mounted cards. Clear selection does not delete files or edits.
- Sorting resets the range anchor. Search/type/edited filters remove selected photographs that no longer match and show a notice. Hidden photographs cannot silently enter a new job.
- **Merge** is available only here, not in Develop or Browse folders. Select compatible originals: HDR accepts 2–7; focus/noise accepts 2–12. Derived results, mismatched oriented dimensions and oversized sets are rejected rather than silently trimmed. Scene/exposure compatibility still requires the existing dialog and processing checks.
- A merge dialog receives an ordered selection snapshot and initially uses the primary photograph as reference (or the first selected photograph). You can change the reference, source checkboxes and options; only originals from the current result snapshot are offered. Reopening job progress does not seed or start a new job.

Indexed disk-linked originals participate in Catalog selection without copying originals. **Browse folders** now has its own direct folder chooser and explicit multi-photo addition: previews do not auto-index a directory, and **Develop added photos** carries the successful added set into navigation. Folder Shift ranges apply within a page, unlike Catalog’s full-result ranges. See the [folder workflow guide](FOLDERS.md).

## Choose keepers

**Pick**, **Reject**, **Clear flag** and optional **Set rating** update only explicitly selected Catalog photos (up to 200), including added linked photographs. Reject never deletes anything. Card-only P/X/U and 0–5 shortcuts, optional single-photo auto-advance, flag/rating filters and durable badges support a manual culling pass. Labels and stars are independent of each other and of saved rendering edits. See [keyboard workflow, reversible updates and limits](CULLING.md).

## Compare a pair

Select exactly two explicit Catalog results and choose **Compare selected**. Left/right follow query order and carry separate edit snapshots; **Before** never copies settings between them. Use linked/unlinked pan/zoom and true **100%** detail, or return with **Back to Library** to preserve selection, query, page and scroll. **Edit left/right** targets the displayed record and respects failed-save protection. See [comparison workflow and performance limits](COMPARISON.md).

## Develop an outing

Opening a Catalog photograph explicitly captures the full filtered/sorted result sequence, not only the selected set. **Previous photograph**, **Next photograph** and the paged filmstrip follow that sequence; at most 24 filmstrip cards are mounted. Returning restores Library selection and position. An unsuccessful save blocks switching rather than discarding edits.

Reload reconstructs navigation from the saved query/sort instead of persisting an unbounded ID list. A photo outside that reconstructed sequence remains editable. A new import restores catalog navigation; opening a folder photo or a completed stack starts a single-photo sequence rather than inheriting an unrelated Catalog outing. Later query changes do not silently replace the active sequence until another explicit Catalog open.

## While stacking

Use **Hide progress** to browse the library while a stack runs, then **Stack progress** to reopen progress/cancellation. Browsing does not change the job's source selection. Changes that conflict with the active job remain guarded.

## Storage and limits

Original files are not moved, renamed or modified. The library continues to manage local imported copies; no cloud service is needed. Thumbnail JPEGs are disposable local caches generated from the existing reduced-resolution linear preview, not full-resolution detail proofs.

The UI limits thumbnail traffic and grid elements through pagination. The compatible catalog API still returns all metadata: this release does not claim constant-memory catalog loading or an unlimited-size catalog. No Mac performance claim should be inferred from synthetic Linux measurements.

Albums, selective copy/paste and batch export remain separate roadmap issues. Selection is reusable UI state, not automatic batch editing.
