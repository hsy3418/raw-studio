# Radial local exposure — second finite slice of #13

## Delivery status and scope

Radial work on `feat/radial-exposure-mask`, based on fetched `origin/main` `3368b23a75c80b1d425f704edebc7a70ca5dd8a4`. PR #55 (linear masks) merged at **2026-09-29 09:48:27 UTC**; the tree-equal branch reanchor removes the stale pre-squash ancestry. The roadmap's M3 order and issues #25/#13 support linear first, then radial/brush tools. This slice implements **radial exposure only**; #13 remains open for brush/eraser and remaining promised adjustments. Peanut's independent review and final read-only technical review found no introduced blockers. This document records local verification; the PR's exact-commit checks are authoritative for remote CI and publication status. No radial merge is claimed.

## Additive wire and coordinate contract

The existing version-1 group and linear item shape remain unchanged. Items are a strict discriminated union keyed by `kind`. A radial item has the same required `id`, `name`, `enabled`, `inverted`, `start`, `end`, `exposure` fields, plus `kind: "radial"` and required finite numeric `feather` in [0,1]. Linear items still reject `feather`; radial items reject missing/unknown fields. Both kinds share the eight-item, unique-UUID, strict-name/boolean and ±4 EV limits.

For radial items, `start` is the top-left bounding-box corner and `end` the bottom-right. Each x/y is a normalized pixel-edge position on the upright lens-corrected pre-Frame source-sized canvas. Both `end.x-start.x` and `end.y-start.y` must be at least 0.001; reversed/collapsed axes are rejected. New radial masks use bounds (0.25,0.25)–(0.75,0.75), feather 0.5, exposure +1 EV, name `Radial mask N`, enabled and not inverted. Width and height vary independently. No independent ellipse-angle control is claimed.

With center C=(A+B)/2 and radii R=(B-A)/2 in corrected source-pixel coordinates, evaluate `r=hypot((P.x-C.x)/R.x,(P.y-C.y)/R.y)`. For feather f>0, weight=`clip((1-r)/f,0,1)`. The interior through radius 1-f is full effect; radius 1 and the outside are zero. At f=0 use the hard-edge indicator `r<1`, with zero at the exact boundary. Invert uses 1-weight. This ellipse metric scales each axis by its source-pixel radius; it does not reuse the linear gradient's directional dot product.

Shared behavior remains: inverse-map absolute framed output pixel centers to corrected source coordinates, sum active local EV in stable UUID order, clip the combined sum to ±8 EV and apply `2**EV` at the existing local-exposure stage. Mask arrays never mutate sources or derived masters. Tile coordinate/weight allocations remain at most 256×256; native full decoding and output allocations are separate existing budgets. Empty/disabled/zero-EV items use the exact legacy render path.

The shared [linear contract](LOCAL-MASKS-CONTRACT.md) still defines lens/Frame/detail ordering, Before and WB exclusions, saved thumbnails, histogram, inspection/comparison, source/stack preservation, guarded save, current/saved export snapshots, removal recovery and global preset-transfer policy. Existing records and pre-mask complete export snapshots load unchanged. Older clients do not understand radial metadata; back up app state before downgrading rather than editing new records with an old client.

## UX and interaction ownership

No new Develop toolbar row: **Local adjustments → Add radial mask** joins the existing contextual dialog. The same shared dialog/canvas owns image decode readiness, preview debounce/coalescing, lifecycle fences, pointer capture, staged numeric drafts and history; there is no second competing preview scheduler.

The whole corrected source remains visible so cropped-out handles are reachable. A bounding box connects the two resize-corner handles; outer/inner ellipses mark zero/full-effect boundaries. Drag either corner or the center, use ordinary arrows (Shift finer), or enter numeric bounds/center. Pointer release is one history patch; Escape, capture loss, pointer cancellation, true identity/history/disabled transitions discard drafts. Ordinary replacement previews must not cancel an active gesture. Feather commits on Enter/blur, not each typed digit.

The pink overlay is selected-mask weight, not final brightness; disabling the mask or setting zero EV hides it. Show mask overlay is transient and does not change saved edits. Invert, exposure, rename, select, delete/reset, undo/redo and Done reuse existing controls. Done closes, not an assertion that persistence succeeded. See [user guide](LOCAL-MASKS.md).

## Limits

Ellipse bounds cannot extend outside the source photograph. Dragging a corner past the minimum size currently restores the original shape rather than clamping the corner; this is a nonblocking follow-up. Center-plus-size controls and independent ellipse rotation are outside this slice.

## Final wording review

The UI now consistently uses **Add linear mask / Add radial mask**, **Linear mask / Radial mask** canvas and accessible control names, and `Linear mask N` / `Radial mask N` for newly created masks. Existing saved/custom names and wire kinds `linear` / `radial` are unchanged. Short Feather and kind-specific Invert explanations are always present beside the controls and linked by `aria-describedby`; long placement help stays collapsed. Completion actions remain outside the scrolling body.

Fresh final artifacts are under `.artifacts/radial-final-review/`; the earlier measurements and suite totals in the historical section below are not reruns of this wording bundle.

The final responsive checks cover both kinds at 1280×800, 1366×768 and 390×844 in Chromium and Firefox. At a body scroll offset of zero and again after keyboard-expanding help and scrolling the body to a positive offset, header and Done remain hit-testable and stationary. Done is at y=727–761, 695–729 and 775–819 respectively in both browsers; positive body offsets range from 326 to 896px across these cases. `final-ux-measurements.json` contains the exact per-case geometry. Separate mouse/keyboard × Done/Close/Escape checks confirm immediate focus return and stable later samples.

A first Firefox targeted run had **11 passes / 1 failure**, and the exact 1366px linear case reproduced **3 passes / 2 failures**. It clicked Add while the initial preview was recentering the dialog, so no mask was created. A held-response diagnostic confirmed the button moved from y=298.75 to y=189.5 between pointerdown and pointerup, with pointerup/click landing on the fieldset. The layout test now explicitly waits for the initial decoded preview and asserts mask creation before measuring the loaded dialog; the exact case then passed five repeats and the complete Firefox UX/focus containing run passed all 12 cases. The original failure traces and diagnostic are retained. This is a measurement-readiness correction, **not a production fix for clicking across initial preview recentering**; that loading-time interaction remains a separate limitation.

### Main-versus-radial loading attribution

An isolated build of pinned main `3368b23a75c80b1d425f704edebc7a70ca5dd8a4` reproduces the same lost initial Add click. At 1366×768 on Linux Firefox 155.0 and Chromium 153.0.8010.12, three held-response repetitions per build/browser all fail the exactly-one-persisted-mask assertion; three loaded-preview controls per build/browser all pass: **24 diagnostic cases, 12 failures and 12 passes**, with no setup errors/skips. These intentional RED diagnostics are separate from the passing acceptance suites below.

The initial preview grows from 240px to about 493.44px high and the centered dialog moves upward. Add moves vertically from y=283.25 to 189.5 on main Firefox, 292.25 to 189.5 on main Chromium, and 298.75 to 189.5 on radial in both browsers. Its x=950 and width=300 stay unchanged; the measured scroll containers do not narrow. This establishes an inherited vertical-recentering defect, not a radial-only regression or measured horizontal scrollbar shift. It does not establish behavior for every scrollbar configuration or on a physical Mac.

No production fix was included: the agreed scope reserves this inherited defect for a separate PR. Current feature source and production bundle remained identical to the final passing runs; the unrun loading-test draft and executed differential live only under ignored `.artifacts/radial-main-differential/`. Its `FINAL-REPORT.md`, `summary.json`, native event/geometry captures, source/bundle manifests and browser reports record the isolated baseline and current-build evidence.

### Fresh final verification — 2026-09-29

All counts below are parsed from saved reports for this review, not copied from historical results:

| Gate | Fresh result | Artifact under `.artifacts/radial-final-review/` |
| --- | --- | --- |
| Naming TDD | 2 expected failures, then 2 passes (8 unrelated cases filtered out) | `naming-red.xml`, `naming-green.xml` |
| Inline explanation TDD | 3 expected failures (10 unrelated cases filtered out); green in focused suite | `help-red.xml`, `focused-green.xml` |
| Focused frontend | 142 passed in 6 files | `focused-green.xml` |
| Complete frontend | 1,360 passed in 88 files, zero failures/errors/skips | `frontend.xml` |
| Production typecheck/build | Passed; Vite warns about the >500kB minified chunk | `build.log` |
| Preview decoder workers | 28 passed, zero failed/cancelled/skipped | `preview-worker.log` |
| Production Chromium targeted | 20 passed, zero skipped/flaky/failed | `targeted-chromium-final/report.json` |
| Production Firefox UX/focus | 12 passed, zero skipped/flaky/failed | `targeted-firefox-final/report.json` |
| Complete backend | 2,027 passed, zero failures/errors/skips | `backend.xml` |
| Complete fresh-storage Chromium | 172 passed, zero skipped/flaky/failed, 12.2 minutes | `full-chromium/report.json` |

Runs were serial: frontend/build/workers, targeted browser checks, complete backend, then complete suite-managed Chromium. Final source/test manifests match before/after; both browsers and the complete Chromium run used an identical unchanged production bundle. The served JS asset was verified byte-for-byte against `frontend/dist` (`production-health.json`). The suite-owned service stopped; the previous browser storage was restored with identical **133-entry** file/type/size/SHA-256 manifests (`full-chromium/restoration.json`). All nine untracked radial feature files remain present. Ruff for changed backend files and tracked/untracked authored whitespace checks pass; nothing was staged, committed, pushed or merged.

Runtime: **Linux arm64, kernel 7.0.0-1012-aws; Node 22.23.2; Python 3.12.3; Playwright 1.63.0; Chromium headless shell 153.0.8010.12; Firefox 155.0**. `runtime.json` and `browser-launch.log` distinguish registered full Chromium from the actual default headless-shell executable. Disk-backed scratch had ample space (441G available at initial preflight). Resource-check caveat: the initial cgroup preflight inspected the launcher; the actual background test scope was confirmed later during execution to have a **4GiB** limit, with zero OOM/OOM-kill events at that sample (`actual-suite-cgroup.json`). This is not a claim that the worker-specific limit was captured before launching the suites.

At the local-verification snapshot, exact-head Linux/macOS CI and Heaven's physical Mac Chrome/Firefox were **unrun**. Local automated focus/geometry and supplied Canon regression results do not establish physical-Mac performance, broader camera-mode support or aesthetic quality. Final read-only technical review passed with no introduced security or logic blockers; subsequent remote results belong to the PR's exact-commit checks.

## Historical verification record (before final wording review)

Local artifacts are retained outside the tracked diff under `.artifacts/radial-mask/` (workspace-local Git exclude). They include production baseline/RED screenshots and traces, genuine measured JSON, test logs/JUnit, isolated server storage and failure evidence. No camera screenshot or imported RAW is intended for commit.

- Before implementation: full frontend **1,341 passed**; production typecheck/build passed; existing local-mask backend suites **163 passed**; corrected production-browser baseline **8 passed**, including supplied Canon RAW. The original baseline browser run was **7 passed / 1 failed** because the server's scratch environment expanded to the wrong directory; storage was preserved, moved into the owned artifact directory, and the same containing run passed with explicit paths. No application fix was made for that harness error.
- RED: backend rejected the missing radial kind/feather; frontend lacked the radial constructor; the unchanged production bundle failed at the missing **Add radial mask** button at desktop/mobile and actual Canon import. An initial numeric-filter command hit a tool false positive; the complete test-file invocation recorded the actual browser RED instead.
- Focused backend: **218 passed**, including strict shape/edge/feather math, mixed-mask EV clamp, Frame turns/flips/straighten, reduced coordinates, bounded/neutral paths, real HTTP/storage/current and saved exports, lens+detail adjacent PNG parity, actual supplied CR2 and original/master preservation. Integration reuses established assertions with a radial fixture factory; no production API or renderer is mocked.
- Full frontend **1,351 passed in 88 files**, Node 22; production typecheck/build passed. Added radial tests cover validation, weight, immutable movement, staged feather cancellation, source-sized SVG, mixed-kind limit, keyboard patches, request coalescing and stale decode fencing.
- Production radial browser suite and shared preview-race suite **7 passed**: pointer→keyboard without scripted focus, one-step undo, Escape cancellation, feather/invert/enable/overlay, mixed types/delete/reset, persistence/reload, failed-save current PNG export, delayed locating response during an active radial drag, actual Canon Frame/reload and exact PNG-detail pixels with source/imported-copy hashes. Two initial new-test harness errors (save-status wording; polling a briefly empty mask array) were corrected without production changes and their containing suite rerun.

### Review-driven Local adjustments correction

An overlapping foreground/subagent edit interrupted the first UX pass. Duplicate formatter, observer and modal wrappers were reconciled under one writer; the pre-UX browser result is not used as final UI evidence. The intermediate collision and failing test logs remain local rather than being reported as passing source verification.

- Header and Undo/Redo/Done stay outside an independently scrolling body. Placement help is collapsed initially; no bottom autofocus or sticky overlay is used to hide overflow.
- Handles retain a minimum 16px circle (approximately 18px including stroke) and 44px hit region in screen space. Existing nearest-handle resolution still governs overlapping panorama targets.
- Numeric display rounds to at most three decimals. Untouched blur does not change the full-precision persisted coordinates; explicit typed edits still use the strict wire validator.
- The lifecycle scheduler, one-release history rule and pointer/keyboard cancellation model remain shared with linear masks. No unrelated rating, export, toast or global modal redesign is included.

Reproduced before the UX correction: Done below the laptop viewport, undersized visible phone handles and long pointer-generated decimals. The then-current six browser cases cover both mask kinds at 1280×800, **1366×768** and 390×844: header and Done are hit-testable before any scroll and after expanding help/scrolling the body; numeric and active-pointer Escape cancel drafts; Done, clean Escape and Close return focus to the actual launch control. These initial checks used Chromium 153. A subsequent differential run reproduced Peanut's focus-loss report on Chromium 147; the targeted correction and evidence are recorded below.

Measured Done bounds are y=695–729 at 1366×768 and y=775–819 at 390×844; header bounds do not move while the body scrolls. Phone handles measure approximately 18px visible / 44px hit area. See [raw synthetic measurements](radial-masks-ux-measurements.json).

Repeat-edit preview latency (six samples per run, existing 250ms debounce included): baseline linear **507.6–514.0ms**, final linear **507.9–514.2ms**, final radial **504.3–512.5ms**. Each edit made two preview requests total: one locating preview and one underlying Develop preview, not duplicate locating requests. Polling intervals were 10/20/30ms. The mobile fitted locator stayed 277.99×185.33 at y=98.5 without horizontal overflow. JS heap samples are not total browser/native RSS. These synthetic Linux observations establish neither a sub-200ms feedback guarantee nor Mac performance.

Pre-focus-correction verification: fresh backend run **2,027 passed**, zero failures/errors/skips (`.artifacts/radial-final/backend.xml`). Frontend at that stage: **1,352 passed across 88 files**, Node22; production typecheck/build passed. Six expanded UX/close/cancel checks passed. The fresh, complete production-browser suite on that stage’s unchanged bundle passed **166 tests in 12.3 minutes** (`.artifacts/radial-final/full-browser.log`). Its owned service stopped, and the previous browser-test storage was restored with an identical 133-entry file/type/size/SHA-256 manifest. Decoder-worker checks passed **28 tests**; changed-backend Ruff and authored diff whitespace checks passed. Review host preview is available on loopback port 8011 using separate test storage; it is not a public deployment. Parent independent review, Peanut's final UX recheck, and eventual exact-head Linux/macOS CI remain gates before publication. No target-Mac Chrome/Firefox interactive performance, real-scene aesthetic quality, broad Canon mode support or exact-head CI result is asserted by local Linux testing.

### Focus follow-up: Chromium-version differential

Peanut's recheck was correct. The same production flow returns focus to BODY on **Chromium 147.0.7727.0**, but to the opener on **153.0.8010.12** (both its full browser and headless shell). This is not merely a timing/polling disagreement: immediate and settled `document.activeElement` snapshots after the dialog is detached disagree consistently across versions.

A minimal native page proves the cause: focus a button, then set `button.disabled=true`. Chromium 147 synchronously moves focus to BODY; Chromium 153 retains the button as activeElement. The app disables the Local adjustments trigger when opening the modal, before `Dialog`'s effect records the previous activeElement. Thus the old browser records/restores BODY. Event instrumentation and unmodified-browser regression tests independently reproduced all mouse/keyboard × Done/Close/Escape failures.

The correction is scoped to **Local adjustments in App**: capture the actual opener from the launch event before disabling it, and restore it after the close commit re-enables it, provided it is still connected/enabled and no different modal is active. The shared Dialog, Export and Remove are unchanged.

- Three deterministic App integration regressions reproduce the legacy native blur boundary; all failed before the correction and passed after. Frontend at that stage **1,355 passed**, with production typecheck/build passing.
- New `e2e/local-mask-focus.spec.js`: six mouse/keyboard × Done/Close/Escape cases assert the captured element is active immediately after dialog removal and stays active in later samples, without retrying the focus assertion. All six failed with the reviewer's Chromium 147 before the fix; all six pass after, as do Chromium 153 runs. Optional `RAW_STUDIO_TEST_CHROMIUM_EXECUTABLE` selects a differential executable for this file only; it does not change the application's browser support or CI defaults.
- **Firefox 155.0:** the same six focus cases passed locally with `npx playwright test local-mask-focus.spec.js --browser=firefox`. Chromium's six cases also run in the complete default suite. CI now installs both browsers and schedules these focus checks on Linux and macOS; those remote jobs have not run because the changes remain uncommitted/unpushed. Local Linux results do not establish Heaven's physical Mac Firefox/Chrome behavior.
- The existing six responsive UX cases also remain green. The fresh complete Chromium suite on the focus-corrected, unchanged bundle passed **172 tests in 12.3 minutes**. Its service stopped and prior browser-test storage was restored with identical 133-entry manifests. The backend files are hash-identical to the earlier 2,027-pass run; backend code was not changed in this focus correction. Focus/DOM event logs, Firefox results and the complete run are retained in `.artifacts/radial-focus/`. The mask-render timing measurements above precede this focus-only correction; no new rendering-performance claim is inferred from it.

The focus correction did not include Peanut's wording or inline-help requests. Those are implemented in the final wording review below. Center-plus-size UI remains deferred. Dropped ratings remain a separate next bug; this slice does not alter classification or export flows.
