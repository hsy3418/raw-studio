# UI review: photo-first landscape/street workflow

**Historical review:** the observations below describe the named review commit, not the current UI. Frame, full-resolution inspection, neutral WB/tones and the photo-first workspace have since shipped; see [current workspace behavior](WORKSPACE.md) and [verification](VERIFICATION.md). Filtered outing navigation remains #3.

## Scope and evidence

Reviewed source and the freshly built production UI at commit `85e2a21ee765d20a7d3a2fde7cfb3781e366c46b` (merged Library search/filter work), served by the real local backend. Chromium interactions used isolated app-managed storage and two deliberately synthetic PNGs: a 1200×800 landscape rectangle and an 800×1200 portrait rectangle. No private camera photographs were needed.

Exercised: fresh empty Develop, empty Library, file-picker import, Library/Develop switching, two distinct selections, Export dialog targeting, filename search/no-results/clear, reload retention, and desktop 1440×900 plus narrow 390×844 layouts. The successful run recorded no browser console errors or uncaught page errors; document width matched viewport width in those checked states. This was a focused UI/workflow review, not the full test suite, an accessibility audit, a RAW-quality comparison or a target-Mac benchmark.

Evidence is based on actual DOM text, accessible controls, interactions and measured element bounds. Screenshot capture succeeded in the final run; automated visual image analysis was unavailable, so aesthetic judgments are not presented as visually verified defects. [Structured browser evidence](ui-review/evidence.json) and the two synthetic screenshots below preserve the observations.

The first audit attempt used port 8010, which the app's restrictive origin policy correctly rejected for mutations. The successful run used the documented port 8000; security was not weakened to make the test pass.

## Summary

One reproduced functional/workflow defect and five product/UI improvement findings are mapped below. Improvement findings are design recommendations, not evidence of measured user frustration. The established Library/Develop split, original-preserving storage, visible filenames, save status, histogram, numeric controls and explicit export metadata policy should be retained.

## F1 — Export can target a different photo from the Library selection

**Severity at review: High · Functional/UX · [#27](https://github.com/hsy3418/raw-studio/issues/27), now fixed.**

Resolution: single-photo Export is disabled in Library with a visible Open in Develop instruction. The baseline reproduction/screenshot below is historical, not current behavior. See [verification](VERIFICATION.md#export-target-safety-27) for the regression and downloaded-pixel checks.

Reproduce:
1. Import `synthetic-outing-A.png` and `synthetic-outing-B.png`.
2. Open A in Develop.
3. Return to Library and single-click B; B is visibly selected (`aria-pressed=true`).
4. Click the global Export button.

Expected: export targets an explicit, context-consistent photograph, or the action is unavailable until the selected photograph is opened in Develop.

Actual: the dialog says “A full-resolution copy of synthetic-outing-A.png” although B is the selected Library card. The filename is disclosed, so this is not a claim of silent file corruption, but the context mismatch can lead to the wrong output. No download or source mutation was necessary to reproduce the dialog defect.

Source: `frontend/src/App.tsx:20–36, 86–94, 103–113, 174–181`. `browseId` and editor `selectedId` are correctly separate for browsing, but the global export action uses only the latter.

Recommended immediate fix: restrict single-photo Export to Develop, preserving unsaved edit state and passive Library browsing. Later selection-aware batch export belongs to #12. Add a regression that checks actual downloaded filename, dimensions and pixels, not only the dialog.

![Synthetic Library selection/export mismatch](ui-review/export-target.png)

## F2 — First-use and empty Library states do not foreground the same next action

**Severity: Medium · UX improvement · [#28](https://github.com/hsy3418/raw-studio/issues/28).**

Fresh local storage opens Develop, with disabled adjustment controls and the master-curve editor still present around the empty canvas. The central Choose photographs action exists there. Switch to empty Library: it says “Import photographs to start your library” but has no import action within the empty state; import remains available in the global header.

Source: `library-state.ts:16`; `App.tsx:131–165`; `Library.tsx:51–71`. Drag/drop handling is attached to the Develop stage (`App.tsx:121–124`), not the Library view.

Recommendation: consistent in-context Open photos and intentional Library drag/drop, with concise local-copy/storage explanation. Foreground the empty-state action rather than inactive editing controls. Restore the last working context for returning users; no forced album setup or genre picker. Test failed imports and reload as well as the happy path.

![Synthetic empty Library state](ui-review/empty-library.png)

## F3 — Specialist merge launchers occupy every workspace

**Severity: Medium · UX improvement · [#28](https://github.com/hsy3418/raw-studio/issues/28) then [#3](https://github.com/hsy3418/raw-studio/issues/3).**

HDR merge, Focus stack and Noise stack remain global header actions on empty Library, ordinary single-image Develop and the narrow layout. The measured header height was 56 px at desktop and 99 px at 390 px width; no horizontal document overflow was observed. These measurements do not establish a performance issue.

Source: `App.tsx:103–110`. Existing dialogs are real functionality and must remain accessible.

Recommendation: one accessible Merge menu initially; after #3, contextual actions from an explicit compatible multi-selection. Keep independent access to running-job progress/cancellation, and preserve incompatible-source explanations rather than automatically guessing a stack type.

## F4 — Adjustment hierarchy needs progressive disclosure, not reduced control

**Severity: Medium · UX improvement · [#28](https://github.com/hsy3418/raw-studio/issues/28), [#8](https://github.com/hsy3418/raw-studio/issues/8), [#10](https://github.com/hsy3418/raw-studio/issues/10), [#34](https://github.com/hsy3418/raw-studio/issues/34).**

The current panel renders histogram, Light, Color, Levels and the master-curve numeric editor together. Light contains exposure/contrast, while highlight/shadow controls and framing are not yet implemented. The slider label says Temperature, although a note correctly states it is relative warmth/tint, not Kelvin.

Source: `Controls.tsx:4–18, 29–36`; `App.tsx:146–165`. The reduced-preview zoom is honestly labeled “% of fit” in `PhotoViewer.tsx:54–59`; preserve that distinction until #7 delivers actual 1:1.

Recommendation: add Frame first, then Light/Color/Detail/Local adjustment groups as working capabilities arrive. Keep histogram and advanced curves accessible, with numeric/keyboard equivalents and state preservation. Rename relative Temperature to Warmth until calibrated behavior is validated. Avoid placeholder controls for unimplemented features. Separate essential WB/light (#10) from richer creative color/B&W (#34).

## F5 — Develop filmstrip is less informative than the Library grid

**Severity: Medium · UX improvement · [#28](https://github.com/hsy3418/raw-studio/issues/28), [#6](https://github.com/hsy3418/raw-studio/issues/6).**

After importing two images and opening A, the Develop filmstrip showed B as “IMG / Select to preview”; the Library grid loaded saved-edit thumbnails for both. Library supports explicit kinds, but the filmstrip has a special badge only for noise results and mounts a button per catalog entry.

Source: `App.tsx:141–143`; `Library.tsx:6–24, 38–39`. The two-image run does not prove a large-library slowdown; unbounded filmstrip DOM is a code-level scalability risk, distinct from the already paginated Library grid.

Recommendation: reuse the saved-edit thumbnail cache with bounded filmstrip rendering/request load and consistent kind labels. The current Develop filmstrip also uses all catalog records rather than Library’s filtered/sorted result sequence; preserving that sequence into Develop is covered by #3, with named recent/resume outings optional under #5. Preserve stable card identity, keyboard focus, selected-card visibility and the default-visible filmstrip; don't solve clutter by making imported files appear missing. Grouping/provenance navigation remains #6, not a duplicate implementation inside #28.

## F6 — Export needs a finishing-workflow contract, not just more options

**Severity: Medium · Workflow expansion · [#12](https://github.com/hsy3418/raw-studio/issues/12), [#31](https://github.com/hsy3418/raw-studio/issues/31).**

The existing dialog usefully names the source and explains full resolution, JPEG/PNG, quality, 8-bit sRGB and omission of original EXIF/GPS. Format/quality live in component state; the dialog has no resize/naming preset workflow or batch target summary. Browser downloads use a generated object URL and anchor, not unrestricted filesystem access.

Source: `App.tsx:28–29, 86–94, 174–181`.

Recommendation: retain the explicit profile/privacy policy and add selected names/count, output dimensions, safe naming and basic presets to #12 with progress, cancellation and per-photo errors. Explain browser-controlled destination behavior; don't promise an arbitrary writable folder. Validate edited high-bit-depth/profile output separately under #31 before claiming print readiness. Fix F1 independently first.

## Acceptance and limits

- Keep #1 and #2 completed; do not replace their navigation, query, focus and thumbnail regressions during redesign.
- Prioritize F1 before new features, then crop/inspection/essential color and the bounded #28 workspace changes. No full aesthetic redesign or engine rewrite is required by this review.
- Real user task observations, image-quality assessment, Safari, actual Mac install/performance and matched camera-stack validation remain open under #30–#32.
- This review and the roadmap update change documentation and issue planning only; none of these fixes or proposed UI changes is claimed implemented.
