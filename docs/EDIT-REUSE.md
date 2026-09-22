# Reuse edits without retargeting photographs

Implementation is local and under verification in the current feature branch. Publication/CI evidence is recorded separately in VERIFICATION.md and the PR.

## Copy and paste

1. Open **Edit reuse → Copy edits** in Develop, or select exactly one Catalog photograph and use the same menu. Copy reads the live edit session, including unsaved changes; it does not save the source.
2. Choose categories and **Copy selected categories**. Exposure, White balance, Frame, Lens and HDR tone mapping start off; opt into each deliberately. White balance is the existing decoded-linear neutral correction, while creative Warmth/Tint are in Color.
3. Select the target photograph in Develop, or explicitly select up to 200 Catalog photographs. **Edit reuse → Paste edits** names the captured targets; review their filenames and categories, then **Apply edits**.
4. Results name every target. Application is sequential, not an atomic batch; successful photos remain changed if a later photo fails. **Cancel applying** finishes the in-flight target and skips the rest. Results can hide/reopen without discarding outcomes.

Only categories included in the copied transfer are offered when pasting. Sensitive categories start off again in Paste—even if the clipboard/preset contains them. An empty category selection cannot apply. Copying complete normalized framing does not register scenes or refit composition to another aspect ratio. Lens applicability is checked per target; HDR tone mapping transfers only to HDR records. Unsupported versions/settings fail rather than being silently dropped.

A successful change adds one Undo step to each target's existing history and clears that target's redo branch; unchanged live settings add no step. Other photos retain their history and drafts. Undo history remains page-session-local, as before; saved settings survive restart. Applying Catalog B/C never silently switches Develop A or exports A.

## Named presets

**Edit reuse → Presets** saves selected source categories under a name. Use the preset selector to apply, rename, export or delete. Apply goes through the same explicit-target/category confirmation as Paste. Delete names the preset and initially focuses Cancel.

Import accepts a versioned `.json` preset, validates it and creates a new UUID record; it never overwrites another preset by name. Duplicate names are permitted. Export is a browser download of a portable name/transfer document, with no internal IDs, paths or revision bookkeeping. Names are at most 80 characters; input/file bodies at most 64 KiB; local preset storage holds at most 200 records. Corrupt stored records are reported without hiding valid peers. Presets live in the local service's app-managed `.presets` directory, not browser storage or a cloud account. The in-page clipboard does not survive reload.

## Saves, conflicts and uncertain outcomes

New frontend saves and apply requests include the expected source generation and saved settings. A conflict returns without overwriting the current record; drafts are retained. Older external clients may still use the legacy unguarded PUT, so single-process guarded checks are not a filesystem-wide lock or a cross-client guarantee against later legacy writes.

A lost response or persistence error may occur after metadata becomes visible. The editor reads back the exact target but does **not** treat visibility as proof of durable storage. Automatic writes to that target stop. Explicit **Retry save** saves the preserved current draft with a fresh guard; it does not silently retry an unconfirmed transfer. If independent saved changes are observed, **Save my draft** requires explicit conflict handling. Read all named result/error text before deciding; no rollback or all-or-nothing batch promise is made.

Successful export does not mean a failed save was persisted. Original and derived-master bytes are never changed by copying, applying or managing presets. Metadata application alone does not prove a linked original is currently online/unchanged; preview/detail/export still use their existing source-validation boundaries.

## Verification and limits

The production-browser acceptance tests exercise dirty-source copy, selective exposure and frame application, explicit Library targets, independent Undo/Redo, retained source hashes, changed decoded export pixels/dimensions, partial failures, cancellation, keyboard/mobile access and preset create/reload/rename/export/import/apply/delete. Synthetic fixtures establish workflow/pixel invariants, not real-scene color or camera-quality judgments. A supplied Canon CR2 transfer/render smoke is separate from full camera/stack quality validation.

See [contract](EDIT-REUSE-CONTRACT.md), [baseline](audits/reuse-baseline/report.md), and [performance process](PERFORMANCE-UX.md). Target-Mac interactive speed, Safari, physical drives, touch ergonomics, screen-reader behavior and broader camera quality remain separate checks. Batch export is the next feature, not part of edit presets.
