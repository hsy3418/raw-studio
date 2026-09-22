# Edit reuse layout regression fixes

## Outcome

All four regressions fixed and exercised in production Chromium at **1440×900, 1280×720 and 390×844**. Final verification: **13 targeted browser tests passed**, **881 frontend tests passed (61 files)**, production typecheck/build passed. No full browser or native suite was run.

- `frontend/src/EditReuse.css`: left-anchor the menus; separate preset body scrolling from persistent header/actions; bounded fixed foreground reuse results and reopen button; hide only mobile Undo/Redo visual labels and tighten toolbar gaps. Undo/Redo retain accessible names and 30×35px mobile targets.
- `frontend/src/PresetDialog.tsx`: wrap the form in an independently scrollable body. Keep one initial-focus Cancel outside that body. Native `Dialog.showModal()`/focus behavior unchanged.
- `frontend/src/App.tsx`: move reuse results out of classification-results/page grid flow; group foreground controls ahead of the scrollable full result list; make the transient reopen control fixed rather than adding a header row. No editor/admission/navigation logic changes.
- New `frontend/src/EditReuse.layout.test.jsx`: four focused CSS/component regressions.
- New `e2e/edit-reuse-layout.spec.js`: three viewport probes plus a finite 13-target overflow/cancel test. Existing e2e files unchanged.

`editor.ts`, preset API, and backend were not edited by this fix. The final build includes the previously completed writer fix: source SHA-256 `f50be8880e77665bb1a3af66b6efde8c6198432d1706710153f20cf79c2fd6a7` stayed unchanged throughout. Full frontend verification includes the three new writer tests.

## Measured RED → GREEN

Core RED ran against frozen `index-FXo9wAt1.js` / `index-BJJKp7bi.css` **before production source changes or rebuild**. `red-final/`: three failing browser cases, four failing component/style tests. All browser cases completed cancellation and exact metadata/cleanup verification despite soft geometry failures. Previous audit folders were not modified.

| Viewport | Develop Copy x, before → after | Preset initial scrollTop, before → after | Cancel y on admission, before → after | Cancel y after reopen |
|---|---:|---:|---:|---:|
| 1440×900 | −62.97 → 25 | 0 → 0 | 832 → 781 | 781 |
| 1280×720 | −62.97 → 25 | 151 → 0 | 652 → 601 | 601 |
| 390×844 | −70.97 → 17 | 21 → 0 | 1362.09 → 707 | 707 |

Catalog Copy x after fix is 29/29/17px. Every menu and menu item is fully viewport-contained and center-hit-testable in both workspaces at every size. Real Tab/Shift+Tab focus-visible, Enter, menu navigation, Copy/Presets dialog opening, Cancel focus, Escape and focus restoration pass.

Preset height/initial scroll depends on source-label length and loading content: retained long-filename RED (`red-long-filename-toast/`) also shows mobile scrollTop42 with negative-top close/title, matching the original reported clipping; final short-source RED records scrollTop21. GREEN title, close, first select, and focused Cancel are visible/hit-testable, with dialog scrollTop0 in both workspaces at all sizes. A deliberate body scroll then saves only Exposure through the real preset API, verifies exact stored categories and opt-in reset, and rechecks header/Cancel reachability. All existing lifecycle/import/export/delete/category workflows pass.

### Photo geometry: important original-audit scroll correction

The original paired audit's **193.70px** photo top was measured at **document scrollY=33**, not zero (see original `reuse-baseline/browser.json` and `reuse-after/browser.json`). No extra 33px of production layout was removed to manufacture that value.

- Identical zero-scroll mobile fixture: y **271.703 → 226.703**, exactly the introduced 45px row removed.
- Identical baseline scrollY33: y **238.703 → 193.703**.
- Photo size unchanged: **373.992×249.328px**. Both coordinates are asserted and captured separately.
- This finite fixture's desktop/laptop photo coordinates and sizes are unchanged. They differ from the larger original baseline workload and are not presented as equivalent desktop fixture dimensions.

### Cancellation: avoid automation false positives

All rects and `elementFromPoint` checks precede locator clicks. RED mobile **Cancel applying** was at y1362.09 and not hit-testable; its successful Playwright click changed document scrollY **0→639**. RED Hide scrolled **0→537**, and header Reopen scrolled **537→0**. Thus a passing click alone hid the regression.

GREEN admission and hide/reopen remain at scrollY0, with Cancel at y707 and progress visible before interaction. Each three-target gate waits for the actual first request, expires after 20 seconds if cleanup fails, cancels before release, verifies **exactly one admitted request**, verifies completed metadata, and verifies both skipped targets plus source unchanged. Selection count/query/grid scroll are preserved. This is browser sequential-admission cancellation, not native request interruption.

The additional mobile test uses **13 finite synthetic targets**, retains the copy toast, scrolls the document to400, hides/reopens and cancels without navigation or further document scrolling. Exactly one request is admitted; all 13 metadata records are checked. All 13 result rows remain in the list. The list is **202.55px high / 468px scrollHeight**; scrolling it reaches and hit-tests the last row while Close remains visible. The result panel/reopen control are transient overlays, not a permanent toolbar row or a fitted-photo size reduction.

## Verification and artifacts

Final production artifacts:

- `index-HkwtLN6g.js`: `cca0c77a3e1423741d2c1e8f33a00a12537f095ab26088df56a86bb6f7203e46`
- `index-DQ0G4saP.css`: `62efc0db7f04db7a5c40f23bf788b723acda22d00ad0c874453a0ca2bfa2f54a`

`green/browser.log`: **13 passed, 39.7s** — unchanged `edit-reuse.spec.js`, `edit-reuse-flow.spec.js`, `presets.spec.js`, plus four new layout cases. `green/frontend-all.log`: **881 passed, 15.88s**. `green/build.log`: successful TypeScript/Vite production build. `summary.json` contains exact geometry, hashes and counts. `green/` contains **29 screenshots** and four raw probe JSON files. Core viewport cases have zero page errors.

Retained attempts are not silently discarded:

- `red-observer-attempt1/`: observer wrongly expected disabled Copy to have initial focus on multi-selection; corrected to first enabled menu item. Evidence originally written one directory above the repo was moved here; temporary empty parent directories removed.
- `red-long-filename-toast/`: real negative-left menus, native preset scroll/clipping and below-fold Cancel; desktop Hide click intercepted by the persistent copy toast. This is retained as an additional observed overlap, not called a source-independent failure. Final foreground panel sits above that toast; 13-target test retains it.
- `red-medium-filename/`, `red/`, `red-geometry/`: preserved photo-coordinate investigation. These proved the extra 33px was **observer scroll normalization**, not filename geometry or a second product regression.
- `red-final/`: normalized core RED, all three workflows completed. Later GREEN coverage additionally saves presets through the bounded body and exercises the long result list.
- `green-attempt1/`: menus/presets/cancel passed, but hiding labels alone still wrapped Before. Tightening only toolbar gaps removed the remaining wrap; final run passed unchanged geometry requirements.

Screenshots were captured, but the vision provider rejected inspection with `ValidationException: This model doesn't support the temperature field. Remove temperature and try again.` Findings are based on live browser DOM/CSS/focus/hit testing, not claimed visual or image-quality review. Linux headless Chromium with synthetic PNGs; not physical mobile, Mac, Safari, screen-reader or RAW-quality validation.

## Cleanup and rerun

Suite ran serialized with `CI=1`, owned fresh `.local-data/browser-tests` storage and no external server. Prior test storage was renamed aside, then restored with file-hash equality after the owned fresh storage was verified empty. Every new test deletes its owned images and reads back404; preset tests read back collection absence. All recorded suite server PIDs are gone; port8000 reuse-aware bind passes (`cleanup.json`). No server/browser/build job remains. No commits or pushes.

Run from repository root, with exclusive suite storage/build ownership (archive the output directory first):

```sh
PATH=/tmp/raw-folder-node22/node_modules/node/bin:$PATH npm --prefix frontend run build
CI=1 REUSE_LAYOUT_EVIDENCE="$PWD/docs/audits/reuse-layout/new-run" \
  /tmp/raw-folder-node22/node_modules/node/bin/node e2e/node_modules/@playwright/test/cli.js test \
  -c e2e/playwright.config.js e2e/edit-reuse.spec.js e2e/edit-reuse-flow.spec.js \
  e2e/presets.spec.js e2e/edit-reuse-layout.spec.js --output=docs/audits/reuse-layout/new-run/playwright
PATH=/tmp/raw-folder-node22/node_modules/node/bin:$PATH npm --prefix frontend test
```
