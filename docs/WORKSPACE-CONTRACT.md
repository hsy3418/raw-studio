# Calm photo-first workspace — #28

## Scope

UI-only on the merged inspection/WB base. No schema or processing changes, lens tools, local masks, multi-selection or batch export. Keep existing Library/Develop browsing versus editing state and saved-workspace behavior. Fresh profiles still start in Develop, now with focused onboarding rather than disabled editing controls. The merged main tree is byte-identical to the previously verified #10 tree (636 backend,329 frontend,49 browser tests); capture a build before new RED browser tests.

## Onboarding / import

- With no active photograph, omit the adjustment/curve panel and edit-only toolbar. Show a primary **Open photos** action plus explicit local working-copy and untouched-original explanation. Global **Import** remains available. Header Export is disabled without a Develop target; do not show fake controls.
- Empty Library has its own **Open photos** action and local-copy explanation. Implement intentional Library drag-over/drop handling: prevent browser file navigation, import actual files only when allowed, show a drop indicator, retain Library workspace. Keep catalog/query state semantics; do not silently switch browsing into editing.
- Returning users retain workspace and active edit. Imported files reopen the default-visible Develop filmstrip. No forced archive setup or genre choice.

## Adjustment disclosure

- Keep histogram accessible/visible when a photograph is active. Controls use native keyboard-accessible `<details>`/`<summary>` groups: **Light** open initially; **Color** and **Levels** closed initially. Color contains the existing WB picker/reset plus relative color controls. Keep existing tone values/ranges and one-step undo semantics.
- Parent App wraps the existing CurveEditor in a separate native **Curves** disclosure closed initially; retain the graph and numeric controls unchanged.
- Rename the visible `Temperature` control to **Warmth** (numeric **Warmth value**), keeping persisted/API `temperature` unchanged and explicit non-Kelvin semantics. Frame and 100% inspection remain working toolbar actions. No fake Detail-adjustment or Local-adjustment sections.
- Ordinary photo switching must not remount all groups or drop saved edits. No mandatory group-preference persistence; default disclosure on reload is documented.

## Merge launcher (parent-owned)

One header **Merge** button, `aria-haspopup="menu"`, `aria-expanded`. Menu items **HDR merge**, **Focus stack**, **Noise stack** launch the existing dialogs; preserve functionality. Arrow-key navigation, Enter/Space activation, Escape/outside-click close, and focus restoration to Merge after dialog close. Disable launcher under existing busy/loading guards; close a menu if becoming busy. **Stack progress** remains independently reopenable outside the menu. Existing dialog titles and internal controls remain unchanged.

## Develop filmstrip (component worker-owned)

New `Filmstrip` component props:
`{images:ImageRecord[], selectedId:string|null, disabled:boolean, onSelect:(id:string)=>void}`.
Parent keeps the existing Library section/heading, Hide/Show filmstrip, refresh and Delete selected. Component contains the current `id="library-filmstrip"`, `data-testid="image-list"` horizontal scroller. Parent unmounts component when hidden but retains the container's hidden semantics as needed for existing tests.

- At most **24 `.film-card` buttons** mounted per page, stable image-ID keys and accessible name exactly filename (`aria-label`). Reuse `/thumbnail` with `thumbnailURL` from Library; never new RAW decode or preview-on-select placeholders for unvisited records.
- Cards show RAW/IMAGE/HDR/FOCUS/NOISE badge, filename and actual saved-edit thumbnails. Honest unavailable placeholder and explicit retry after errors; retry state resets when saved-edit URL changes, not an unbounded request loop.
- For multi-page catalogs, **Previous photos**, **Next photos** controls outside `image-list`, and an accurate visible range/total status. Omit unused paging UI for a single page; the parent Library heading retains the total count. Manual paging does not change the active editor. A changed selected ID reveals its page and scrolls that card fully inside the horizontal scroller, without scrolling the whole document. Clamp after catalog changes. Keep total catalog metadata semantics explicit (DOM/requests bounded, not server-side metadata pagination).
- ArrowLeft/ArrowRight/Home/End keyboard selection, including across page boundaries, with focus on the selected card after navigation. Respect modifier keys; disabled prevents conflicting selections.
- Autosave updates thumbnail source without replacing the focused card node. Keep selected-card visibility and image area with filmstrip shown/hidden and at narrow widths. Filmstrip starts visible on every page load, preserving prior preference.

## Ownership / checks

Controls worker: `Controls.tsx`, its tests, new controls/disclosure CSS only. No App, Filmstrip, e2e or global styles edits.
Filmstrip worker: new `Filmstrip.tsx`, `Filmstrip.css`, `Filmstrip.test.tsx` only. No App/Library/e2e/global styles edits.
Parent: App integration, MergeMenu, Library import/drop, shared responsive styles, all existing browser-test adaptation, new browser regressions, docs and publishing. Nobody builds until parent releases the RED-test hold.

Existing tests must explicitly open Color/Levels/Curves and Merge where needed; update selectors to Warmth without dropping the original pixel/save/undo/source-preservation assertions. Update the old filmstrip placeholder expectation to actual decoded thumbnails. Large-Library benchmark must start directly in persisted Library workspace so it measures Library traffic rather than an intentional initial Develop filmstrip warmup.

New production-browser checks at 1440×900 and 390×844: empty onboarding/import/drop, no horizontal document overflow, fitted-image bounds/hit-testing, visible-control count and photo area measurements, native disclosure keyboard use, Merge keyboard/dialog focus return, retained edits/workspace, automatically populated bounded filmstrip, page/keyboard selection and focus across delayed autosave. Use real synthetic imports; label geometry/counts as Linux browser observations, not target-Mac speed. Run full suites and independent review before PR.
