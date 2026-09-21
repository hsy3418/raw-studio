# Photo-first workspace

## Start or resume

Fresh profiles still open Develop. Without a photograph, **Open photos** is the primary action, with an explanation that the local service keeps working copies while your original files remain untouched. Empty editing panels and Frame/history controls are not shown. There is no mandatory catalog setup or genre choice.

Returning users retain their last Library/Develop workspace and active edit. Empty Library has its own **Open photos** button and accepts file drops; dragging a file does not navigate the browser away. Imports retain the Library workspace and reopen the Develop filmstrip if it was hidden.

## Open controls when needed

The histogram remains available in Develop. **Light** opens initially; **Color**, **Levels** and **Curves** are native keyboard-accessible disclosures. Color includes the neutral WB picker/reset and **Warmth**, Tint and Saturation. Warmth is still the relative `temperature` setting internally—not calibrated Kelvin. Frame and genuine **100%** inspection remain available as working actions; there are no placeholder local-mask or lens controls.

Disclosure state survives ordinary adjustment/photo updates while the workspace remains mounted. It is not saved across page reload or Library/Develop unmounts; the documented default groups return without changing saved edits.

## Merge photographs

In **Library → Catalog**, select compatible originals, then **Merge** opens HDR merge, Focus stack and Noise stack with those sources and the primary reference. It is absent from Develop and Browse folders. Arrow keys move through the menu; Enter/Space activate the focused item. Escape closes the menu and restores focus to Merge. The existing processing dialogs, source validation, cancellation and master downloads are unchanged. **Stack progress** remains independently accessible, even when a job's dialog was hidden.

## Cached filmstrip

The Develop filmstrip opens by default. Every visible card requests the same saved-edit thumbnail infrastructure as Library, including photographs that have never been opened individually. Cards retain filename and RAW/IMAGE/HDR/FOCUS/NOISE labels; a failed thumbnail shows an honest placeholder and explicit retry.

At most **24 cards** are mounted per page. Larger catalogs show **Previous photos**, **Next photos** and the visible range/total. Single-page libraries omit unused pagination to preserve photograph space; the Library heading still shows the total. Paging alone does not change the active edit. ArrowLeft/ArrowRight/Home/End select across pages, and selection/refresh reveals the active card without scrolling the whole document. Autosave refreshes the image URL without remounting the focused card.

The metadata API still loads the full catalog. This bounds filmstrip DOM/thumbnail traffic, not metadata memory. Catalog opens now carry the filtered/sorted outing sequence into Develop previous/next and this filmstrip; see the [Library guide](LIBRARY.md).

## Verification and observations

- Parent-run complete suites: **636 backend tests, 347 frontend tests and 56 production-browser tests passed**; production build, backend Ruff and diff checks passed. Existing dependency/Node warnings remain.
- Seven new browser scenarios cover desktop/mobile onboarding, actual picker import and Library file drops, native disclosures and saved edits, keyboard Merge navigation/focus return, 30-image bounded filmstrip traffic, page-boundary keyboard selection, and stable focus/node identity through delayed autosave.
- Existing real Canon CR2 import/edit/export, 100% pixel-parity, WB, stacking/cancellation, deletion/source-preservation and Library layout regressions remain in the full run. Tests now explicitly open the relevant disclosure/menu instead of relying on every control being globally visible.
- Native thumbnail pagination initially reduced the laptop photograph below the existing 400px fitted-height floor. The test caught this; removing unused single-page pagination restored the original acceptance check. A separate regression preserves selected-card visibility when newly discovered catalog records shift its page.
- At 1440×900, the synthetic 1200×800 photograph was displayed at 757.5×505 CSS pixels. At 390×844 it was 374×249.328125. Both retained their size and unobscured center after opening the adjustment groups, with no horizontal document overflow. CSS-visible enabled controls rose from 23 to 41 when all disclosures were opened; this count includes controls outside the viewport in scrollable panels, not just physically on-screen controls.
- These are Linux/Chromium geometry/count observations, not target-Mac speed, Safari/touch-device certification or an aesthetic quality claim. The earlier backend reruns stalled while filesystem space was nearly exhausted by abandoned pytest scratch; clearing only the inactive test directories allowed the unchanged backend suite to finish.

See [workspace contract](WORKSPACE-CONTRACT.md), [Library contract](LIBRARY-CONTRACT.md) and [verification history](VERIFICATION.md).
