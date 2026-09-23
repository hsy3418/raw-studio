# Library photo-management correction

Status: implemented and locally verified: 1,601 backend tests, 1,078 frontend tests, and all 132 production-browser tests passed. Independent review, TypeScript/production build and Ruff passed. Publication/CI evidence belongs to the PR; this document does not claim a merge or deployment.
Baseline: merged main 315f53262a65ce0bee80ad0172c923de147c97b4 (tree-identical to verified PR51 head 62de0ba). Photographer audit: /tmp/raw-library-ux-20260923; production browser RED: /tmp/raw-library-fix-browser-red.log (missing Add photos, missing Catalog Remove selected, initial mobile filename bottom 867.5 > 844). Baseline frontend passes on CI's Node22; host Node26 produces pre-existing Web Storage failures.

## Scope

Fix the reported Library loop: repeatable visible addition; safe single/multiple Catalog removal; visible import outcomes and explicit reveal through filters/folder mode; accurate file-error recovery; reduce photo-grid obstruction. Preserve Develop, culling, compare, edit reuse, exports, linked-source safety and all original bytes. No platform rewrite. Duplicate-detection policy is a separate follow-up: do not silently deduplicate independent edits or claim that it is solved by import feedback.

## Frozen implementation interfaces

Editor owner exports from editor.ts:
- `ImportResult { addedIds: string[]; failed: { filename: string; message: string }[] }`.
- `importFiles(files: File[], options?: { activate?: boolean }): Promise<ImportResult | null>`: backward-compatible default Develop activation and legacy error behavior. `activate:false` is Catalog import: preserve the active Develop session, return explicit outcomes, do not silently switch/render it or use a global Reconnect error for damaged files. Busy/refused attempts return null. No automatic resend of uncertain uploads; messages explain checking Catalog before retry when outcome is unknown.
- `RemovalResult { removed: string[]; failed: { id: string; filename: string; message: string }[] }`.
- `removeImages(targets: readonly ImageRecord[], replacementScope?: readonly string[]): Promise<RemovalResult | null>`: 1–200 unique frozen target records; reserve deleting before awaits; validate current identities; await their existing writers without starting new conflicting ones; retain unrelated dirty drafts/history and active photo. Return per-target results, no automatic retries. Remove only successful records from state; preserve failures for explicit recovery. If the active photo is removed, restore an appropriate surviving member of the supplied outing (or clear honestly), never substitute an unrelated Catalog record. Guard linked generation at the backend mutation lock, not only through frontend validation.
- `api.remove(id: string, expectedGeneration?: string)`: omit second argument for existing legacy callers; guarded calls pass linked generation or empty string for unlinked. Backend DELETE accepts optional `expected_generation` query; when present, compare against loaded record's `source.generation` (empty for unlinked) under image_lock before deleting. Preserve job source guards and source-byte safety.

## UI contract

- Header Import remains compatible. Catalog toolbar always offers exact button name `Add photos`, disabled only when operation conflicts or service is unavailable/loading, with an explanation for busy states.
- Catalog contextual exact button `Remove selected` acts only on current Catalog selection. At most 200; no inferred active Develop target. Delete/Backspace on focused photo cards may invoke the same confirmation; never intercept text fields, repeats/modifiers/composition or dialogs.
- Exact confirmation dialog `Remove from library?`; target filenames/count; original files untouched; app-managed copies/caches AND edits removed; irreversible warning. Exact safe initial `Cancel`; exact confirm `Remove from library`. Freeze named targets when opened. Validate current records/generations again before execution. Preserve existing Develop delete dialog behavior.
- Import completion displays added/failed counts and filenames in a bounded, hideable result area. Exact button `Show imported photos` is present when additions survive. Clicking it switches to Catalog, explicitly clears restricting filters/search and resets import-date descending/page/scroll, selects the newly added surviving IDs and reveals them without changing Develop. Explain that this action changes the current view. Do not switch views or discard filters automatically during a later import. For first import into an empty Catalog, reveal/select additions automatically only if originating view remains current.
- App guards stale import callbacks, navigation during import and repeated clicks. Import while Browse folders remains in that view, but result gives an explicit Catalog destination. Preserve active Develop edits while browsing/importing.
- Separate file errors from connectivity errors. Keep known successes in mixed batches; invalid files get Import more/Choose another file, not Reconnect. Unknown outcomes are labelled and never automatically retried.
- Compact Library controls: search and primary actions remain visible; advanced filters use a `Filters` disclosure and active filters remain indicated. Culling/merge/reuse remain available and keyboard accessible; hide verbose default help. Photo thumbnail dimensions must not shrink to manufacture layout gains. First full card including filename must fit initial 390x844 viewport. Preserve #library-export-help and existing useful selectors where reasonable; update tests explicitly for disclosure interactions without weakening their assertions.

## Ownership

- Editor/backend worker: editor.ts, api.ts, backend/raw_studio/app.py and new focused editor/backend tests. No App, Library or e2e writes.
- UI worker: App.tsx, Library.tsx, Library.css, any new UI components/styles and frontend UI tests; existing e2e tests only for legitimate disclosure changes. No editor/api/backend writes; do not edit e2e/library-management.spec.js.
- Parent: new e2e/library-management.spec.js, docs, audit probes, integration execution/review/publication. Own production bundle rebuilds and browser runs after worker edits finish; no concurrent browser output/storage reuse.

## Verification gates

1. Preserve browser RED evidence before writers. Reuse exact-tree successful prior backend CI as baseline; fresh Node22 frontend baseline.
2. TDD at editor, App and backend guard seams. Target mismatch, stale generation, dirty/in-flight writes, failed/remnant deletion, last photo, partial import, first/repeated import, filter/folder reveal, disabled busy controls.
3. New production-browser end-to-end workflow; existing Library/Develop/selection/culling/query/export/compare/reuse tests retain meaningful checks. Actual Canon RAW import, filenames/pixels and source hashes; synthetic fixtures explicitly labelled.
4. Before/after zero-scroll geometry, focus and pointer hit tests at 1366x900,1280x800,390x844; small and paginated catalogs. Record readiness/request counts without claiming Mac performance.
5. Independent review, focused then full local regression gates where resources permit, fresh complete Linux/macOS CI on pushed head. No merge by agent. Report duplicate detection and any remaining target-Mac limits explicitly.
