# Choose keepers without deleting photographs

Use **Library → Catalog** to classify imported photographs, added disk-linked photos and completed stack results. Classification is manual metadata, independent of rendering edits. Browse folders remains a source chooser: add photos before classifying them in Catalog.

## Pick, reject and rate

- Select a photo, or use the existing Ctrl/Cmd-toggle and Shift-range selection across result pages. **Pick**, **Reject** and **Clear flag** affect only selected photos still in the current query.
- **Reject never deletes photographs.** It is a reversible label, not a file operation. Pick or Clear flag reverses rejection.
- **Set rating** optionally assigns 1–5 stars; **Clear stars** assigns 0. Stars and flags are independent: clearing a flag retains stars, and clearing stars retains its flag.
- Actions support up to **200 selected photographs**. Larger selections show a limit instead of silently changing a subset. One classification batch runs at a time; requests are sequential and not a multi-record transaction.
- Classification results name successes and failures. A failed photo does not roll back successful updates or automatically retry. Use the explicit controls to retry or change a label. Hide/reopen results without clearing labels.
- Labels persist in app-managed metadata through reload and service restart. They do not write EXIF/XMP into originals, copy disk-linked files, regenerate thumbnails or change Develop history. Offline linked records can be classified, but opening/editing/exporting their unavailable sources remains restricted.

## Keyboard culling

Focus a Catalog photo card, then use:

- **P**: Pick; **X**: Reject; **U**: Clear flag.
- **0–5**: Clear stars or assign that rating.
- **Arrows/Home/End**: existing selection/navigation; Shift extends selection and Ctrl/Cmd movement can change focus without changing the set.

Shortcuts apply to the selected set, not an unselected focused card. They are inactive while typing in search/controls, in dialogs, in Develop and in Browse folders. Holding a key does not repeat classification requests. Open **Culling keyboard help** for the reminder.

**Auto-advance** starts off. Enable it for successful single-photo classification to focus the next photograph in query order, including the next page. It does not advance a batch selection or after failures. Navigating or changing selection while a request is pending prevents that completion from moving focus back.

## Find the chosen set

- **Flag filter**: All flags, Unflagged, Picked or Rejected.
- **Rating filter**: All ratings, Unrated or an at-least threshold (for example 4+ stars).
- **Sort by → Rating/Flag** works with ascending/descending order. Flag order ascending is Unflagged → Picked → Rejected. Equal keys retain existing catalog order.
- These filters compose with filenames, type and saved-edit filters before pagination. Ratings and flags do not count as rendering edits for **Edited only**.
- Query/filter/sort settings survive reload. **Clear search and filters** clears classification filters too. No matches means an empty query result, not deleted files.

## Boundaries

The grid remains capped at 48 cards per page. The catalog metadata API still returns all records; this is not constant-memory archive management. Current browser-session selection and unfinished classification queues are not resumed after reload; already completed server writes persist.

Durable storage uses atomic metadata replacement. A failure after rename (for example directory fsync) is reported as an error even if the replacement is already visible; no rollback or all-or-nothing batch guarantee is claimed. One local server process is supported. Keep independent backups of originals and app-managed metadata.

If a linked original is deleted/replaced and reindexed under the same ID, its old edit session/history is invalidated rather than applied to the replacement. A visible source-changed error discloses clearing obsolete unsaved edits, and the replacement must be explicitly selected again. Late responses cannot restore the old session.

No automatic quality scoring, reject-to-delete action, albums, comparison, edit presets or batch export is included here. See [API/interaction contract](CULLING-CONTRACT.md) and [verification](VERIFICATION.md) for the current delivery gates. Physical-drive, target-Mac performance and Safari testing remain separate from Linux/CI browser checks.
