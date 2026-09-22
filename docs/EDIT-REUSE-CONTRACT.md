# Selective edit reuse and presets — implementation contract (#11)

## Scope and delivery

Implement selective copy/paste first, then named versioned presets using the same transfer/application path. Original and derived photographs are explicit targets; no source/master writes or scene matching. History remains independent per photo and session-local (as before); saved settings and presets survive restart. Batch export is a separate next PR (#12), not this implementation.

Baseline is merged PR #49, commit `3893817889167c21ff6430f881a2f82332abdf85`, tracked-tree-identical to CI-verified `28f62dc0756b06d5dd15b7a18ea31d38716d2344`. Fresh before/after performance/UX checks and production-browser RED precede writers.

## Transfer V1 (strict, portable, bounded)

`{format: "raw-studio-edit-transfer", version: 1, categories: {...}}`.
Only included category keys are present; at least one is required. Every included group is complete:

- `exposure`: `{exposure}`.
- `light`: `{contrast, highlights, shadows}`.
- `white_balance`: `{white_balance_red, white_balance_blue}` — decoded-linear correction, not calibrated Kelvin.
- `color`: `{temperature, tint, saturation}` — creative Warmth/Tint, separate from neutral WB.
- `levels`: `{black_point, white_point, gamma}`.
- `curve`: `{curve}` — complete existing point list.
- `detail`: `{detail}` — complete existing spatial settings.
- `lens`: `{lens}` — complete profile/settings, validated against each target.
- `frame`: `{frame}` — complete normalized safe-canvas coordinates/rotation/flips/aspect hint. Copy values without refitting; composition can differ with source dimensions.
- `hdr`: `{tone_mapping, hdr_white_point}` — target must be HDR.

Ranges/nested invariants equal existing Adjustments. Reject unknown format/version/category/keys, incomplete groups, strings/booleans in numbers, nonfinite numbers, invalid curve/frame. No silent migration or dropping unsupported settings. Existing 64KiB request bound applies. Lens applicability and enabled corrections are checked on target; image algorithms unchanged.

Checkbox labels: `Exposure`, `Light`, `White balance`, `Color`, `Levels`, `Curve`, `Detail`, `Lens`, `Frame`, `HDR tone mapping`.
Exposure, White balance, Frame, Lens and HDR start UNCHECKED on each new Copy or Paste dialog, even if available in a preset. Light/Color/Levels/Curve/Detail may default checked when available. Sensitive categories require explicit individual opt-in; no select-all action silently adds them. Disable confirmation for an empty selection. Paste can choose only categories present in its captured transfer.

## Backend API

1. `POST /api/images/{uuid}/apply-edits`: `{transfer, expected_generation: string|null, expected_adjustments: Adjustments, base_adjustments: Adjustments}` (all required). Response `{image: ImageRecord, changed: boolean}`.
2. `GET /api/images/{uuid}`: authoritative metadata read for exact-target reconciliation (no native render/decode).
3. Existing `PUT /api/images/{uuid}/adjustments` accepts legacy Adjustments OR a guarded envelope `{adjustments, expected_generation: string|null, expected_adjustments: Adjustments}`. New frontend sends guarded envelopes, retaining legacy API compatibility; legacy callers do not gain concurrency guarantees.

Under existing `HEAVY_LOCK -> image_lock`, load raw metadata, compare exact source generation and normalized persisted settings with expected. Conflict is 409 without mutation. Merge transfer fields onto supplied live base, validate whole result/target. Preserve raw unselected adjustment representation: publish selected keys and fields whose live base differs from expected; preserve review/provenance/source. No-op apply avoids write/history. Guarded regular saves compare the same generation/settings before normal replacement. Metadata-only application does not establish source availability or current disk identity; actual render/export boundaries still validate those.

404 missing, 409 conflict, 422 invalid/inapplicable, actionable 5xx persistence errors. Post-rename fsync/transport failure may leave metadata visible; no rollback promise. On an uncertain write, read exact target and expose outcome uncertainty; do not blindly retry with fresh expectations, auto-save stale state, erase history or label durable success based only on visibility. Preserve source and target live drafts. Block further writes to an unresolved target until explicit recovery; a verified guarded re-save may establish durable success. Conflict must not auto-refresh away a draft.

## Editor transaction

Copy deep-clones live selected-session settings, including unsaved values; it never saves or alters history. Clipboard is page-session memory. Library Copy requires exactly one explicit reconciled selection; Develop uses active image, never an unrelated browse ID.

Apply freezes transfer, ordered unique 1–200 target IDs/names/generations. Library targets come only from current reconciled selection; Develop target only current active image. Reserve sessions before awaiting, settle existing writers, clear relevant timers, and block conflicting edits/undo/redo/save/delete/import/stack/activation until transaction finishes. Background browsing may remain available but cannot change captured targets. Every session tracks its authoritative persisted snapshot separately from live present for CAS.

Apply sequentially, report per-photo succeeded/unchanged/failed/uncertain/skipped with filenames. Continue independent targets after failure. Optional cancellation finishes the in-flight request and skips the remainder; no silent partial success or atomic-batch claim. No automatic retry.

Confirmed changed success appends the previous live base once to that photo's capped history, clears redo, installs returned settings/persisted snapshot and marks saved. No-op is no history entry. Late results require reserved session identity AND generation. Preserve review sequence merging and unrelated sessions. Update changed catalog rows; at most the active Develop preview is requested, never every target. Failed targets retain history/draft and honest save state.

## Preset API and storage

Portable document: `{format:"raw-studio-preset",version:1,name:string,transfer:EditTransferV1}`.
Server record: portable fields plus `id: UUID`, `revision: positive integer`, `created_at`, `updated_at`.

- `GET /api/presets` -> `{presets: PresetRecord[], errors: {id:string,message:string}[]}`; corruption in one file must not hide others.
- `POST /api/presets` accepts portable document; returns new record. Save/import never overwrites by name.
- `PATCH /api/presets/{uuid}` accepts `{name, expected_revision}`; returns renamed record.
- `DELETE /api/presets/{uuid}?expected_revision=N` -> 204.
- `GET /api/presets/{uuid}/export` -> portable JSON, no internal paths/IDs/revision.

Names: trimmed 1–80 characters, no controls. Duplicate names allowed with explicit IDs/disambiguation. Server UUID filenames only in `storage/.presets/`, separate from image globs; never use names/paths from import. Dedicated lock, atomic exclusive staging + file/directory fsync, finite <=200 presets and <=64KiB per file, no symlinks/nonregular reads. Bound directory enumeration/diagnostics and cleanup. Reject corrupted/unsupported imported documents before creation. Deletion syncs directory. No external/cloud service or browser filesystem authority. Exports are user-triggered browser downloads.

## UI contract and ownership

Use existing native Dialog (Cancel initial focus via `data-initial-focus`, focus restoration, locked during mutation). A compact `Edit reuse` disclosure/menu goes in Library actions and Develop history area; no extra permanent toolbar row. Entries: `Copy edits`, `Paste edits`, `Presets`. No keyboard shortcut interception required.

Copy title `Copy edits`, confirmation `Copy selected categories`; source filename and unsaved/saved label. Paste title `Paste edits`, confirmation `Apply edits`; source/preset label, explicit count and scrollable target filename list, category checkboxes. Results section aria-label `Edit reuse results`, progress/current filename, per-photo outcomes, `Cancel applying` if supported and `Close` when complete. Show excluded categories and framing/WB caveats in compact help.

Presets title `Presets`; named collection with `Preset` combobox, `Preset name` textbox, `Save preset` (uses captured source transfer), `Apply preset` (opens Paste selecting explicit targets), `Rename preset`, `Delete preset` (explicit named confirmation), `Export preset`, and file input `Import preset`. Accessible role/name semantics must match these labels. Invalid import feedback stays visible, not silent console errors. Selection/copy/apply source/targets never inferred from stale Develop context when in Library.

Shared types live in new `frontend/src/edit-transfer.ts` (frontend domain owner). UI props contract:
- EditReuseMenu: `{disabled:boolean, canCopy:boolean, canPaste:boolean, onCopy:()=>void, onPaste:()=>void, onPresets:()=>void}`.
- EditTransferDialog: `{mode:'copy'|'paste', sourceLabel:string, transfer:EditTransfer, targets:readonly {id:string,filename:string}[], busy:boolean, error?:string|null, onConfirm:(transfer:EditTransfer)=>void, onClose:()=>void}`. Parent passes candidate all-category transfer for Copy and captured available transfer for Paste. Dialog filters chosen categories and confirms.
- PresetDialog: `{sourceTransfer:EditTransfer|null, sourceLabel:string, canApply:boolean, onApply:(transfer:EditTransfer,label:string)=>void, onClose:()=>void}`. UI owns fetching/preset CRUD using `preset-api.ts` and API types imported from edit-transfer.ts; sourceTransfer is current all-category copy candidate, save uses an embedded category selection (same safe defaults), not a silent all-category save.

Backend owner: app.py/models.py, new edit_transfer.py/presets.py, backend tests only. Avoid storage.py edits unless necessary.
Frontend domain/integration owner: editor.ts/api.ts/types.ts/App.tsx, edit-transfer.ts + domain/editor/integration tests; defines shared PresetRecord/PortablePreset/EditTransfer types. Own existing tests requiring integration updates. No UI component files.
UI owner: EditReuseMenu/EditTransferDialog/PresetDialog/preset-api plus dedicated tests/CSS only. No editor/App/api/types/edit-transfer.ts edits.
Browser/docs owner (parent initially): e2e/edit-reuse.spec.js/presets.spec.js, docs/README, performance evidence. Baseline auditor owns initial browser tracer until handoff. No concurrent Playwright/build/audit/native suites; writers may run lightweight targeted unit tests after RED handoff. Parent owns final build/full suites and Git publication.

## Acceptance

- Independently opt-in exposure/WB/frame; unselected values preserved; no unknown/inapplicable setting silently dropped.
- Live dirty copying and dirty destination preservation; per-photo one-step undo/redo; repeated identical apply no extra step.
- Explicit Library B/C while Develop A remains unchanged; filters/selection/scroll preserved; no render storm.
- Delayed saves, conflict, replaced linked generation, deletion, failed/uncertain storage/transport, cancellation and partial outcomes.
- Preset create/reload/rename/delete/export/import roundtrip; unsupported schema, malformed/oversized JSON, corrupted stored record and bounded storage.
- Real production-browser download pixels/dimensions demonstrate effect; originals/master hashes unchanged. Actual CR2 transfer/render smoke, separate from camera-quality claims.
- Desktop/laptop/mobile and real keyboard focus/error recovery; unchanged baseline probes rerun with reported latency/request/resource tradeoffs. Full backend/frontend/build/browser suites and independent review; pushed exact-head Linux/macOS CI; no merge by agent.
