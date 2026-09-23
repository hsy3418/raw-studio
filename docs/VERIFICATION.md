# Verification — Raw Studio

## Duplicate-aware importing — current branch

- **1,677 backend tests**, **1,129 frontend tests across 76 files**, and **all 138 production-browser tests** passed locally; final complete runs had no failures/skips. Node22, TypeScript/production build and backend Ruff passed.
- Independent final review passed after explicit ownership/no-overwrite/descriptor guards, generation-aware matches and strict check-incomplete recovery were verified. The repeated folder-preview failure now has deterministic Profiler regressions and a before-commit revision reset.
- Six real chooser actions before/after confirm renamed duplicate skipping, preserved default photo geometry and accessible mobile feedback. Real Canon matching bypasses decode in backend tests and preserves original bytes in browser coverage.
- Previous test storage restored hash-identically after the complete browser run. Exact pushed-head CI is recorded separately in the PR.
- [Workflow and limits](DUPLICATE-IMPORT.md) · [Audit and run history](audits/duplicate-import/report.md) · [Machine-readable results](audits/duplicate-import/verification.json).

## Library photo-management correction — prior feature

- **1,601 backend tests passed**, zero failures/errors/skips, including generation-guarded removal under the mutation lock and preservation of linked originals.
- **1,078 frontend tests across 72 files passed**, Node22; TypeScript/production build and backend Ruff passed.
- **All 132 production Chromium tests passed**, zero failures/skips (588.56s), on the final unchanged production bundle with fresh suite-owned storage. Prior test storage was restored hash-identically (129 files).
- Independent editor/backend and final UI reviews passed. Corrected retained-result pagination, overlapping result panels, keyboard focus continuity and post-import mobile/Develop photo obstruction.
- [Before/after UX evidence](audits/library-management/report.md): 11 samples per phase, unchanged thumbnail sizes and request counts; first narrow-screen filename now visible before any auto-scroll. No Mac speedup claim.
- [Machine-readable local verification](audits/library-management/verification.json) and [workflow/limits](LIBRARY-PHOTO-MANAGEMENT.md). Exact pushed-head CI is recorded in the PR; no merge or deployment is implied here.

The first complete browser run passed 130 cases and failed two stale keyboard-order expectations. Both were updated to verify the inserted Remove selected focus stop, absence of a deletion dialog merely on focus, then the previous Select all results destination. The affected tests passed, followed by the fresh complete 132-case passing run. No product assertions were replaced with looser visibility checks. Duplicate detection remains a separately scoped follow-up.

## Unified single/batch export (#12) — prior feature

- **1,592 backend tests passed**, zero failures/errors/skips (253.94s), including real Canon resized JPEG/PNG, source/master hashes, quotas/pins, source-vs-spool failures, admission/cancellation races, expiry/discard recovery, UNKNOWN identity and descriptor-constructor boundaries.
- **1,020 frontend tests across 68 files passed**, Node22; TypeScript/production build and backend Ruff passed. Ten observer-only audit classifier tests also pass.
- **124 production Chromium tests passed**, zero failures/skips/flaky (580.29s), on final post-metadata-guard code with fresh suite storage. Prior test storage was restored hash-identically and port8000 released. [Machine-readable results](audits/batch-final/verification.json).
- Independent frontend, backend/ownership and final metadata-constructor reviews pass. Exact pushed-head Linux/macOS CI is pending publication; no merge is performed by the agent.

[Final performance/UX report](audits/batch-final/report.md): 119 timing samples over 29 preparations (25 successful, one partial, three real active RAW cancellations). Unchanged baseline traffic remains285 requests/165 thumbnails; photograph/grid geometry matches at desktop, short laptop and mobile. Tiny-image readiness includes about one-second polling; explicit named discard before another export is retained workflow friction. The two-Canon-identity JPEG batch took5435.45ms to ready at long edge256; downloads and cancellation are measured separately. Sampled server/tree RSS peaked846,229,504 bytes; small-output spool observations are not quota stress or hard memory bounds. The feature audit includes the final metadata guard; an earlier complete browser run before that guard is retained separately and superseded by the final run above.

The initial Library Export RED was observed before implementation; legacy target-safety tests now prove actual B/C ZIP names/pixels instead of only disabling Library Export. Six initial browser failures were corrected observer assumptions: restored progress must close before another dialog, only primary selection survives reload, native download failure requires transport-level observation, and native Tab may visit browser chrome rather than a background app control. Pixel/original/partial/recovery invariants were retained. The final tests add ten explicit export/discard cycles and lost-before-admission cancellation rejecting a delayed original request.

Review led to coherent ownership states rather than a filesystem-wide atomicity claim. Incomplete creation retains UNKNOWN identity; later pathname reads cannot manufacture ownership. Verified absence and parent sync can release it; persistent unknown entries may require operator cleanup. All export-module FD/stream/response constructor handoffs are exception-safe, and failed discard restores recovery visibility. The configured spool/ancestors/permissions/ACLs and one application writer are trusted prerequisites, not protection against same-UID/privileged external writers. [Review resolution](BATCH-EXPORT-REVIEW-NOTES.md) and [contract](BATCH-EXPORT-CONTRACT.md).

Audit development history is retained locally: first run failed at HTTP CONNECT proxy setup; second completed flows/cleanup but treated confirmed DELETE204/subsequentGET404 diagnostics as unexpected. Classification now requires exact named-discard/wire evidence, keeps all events and has negative tests. An optional archive of earlier attempts was not approved; user explicitly authorized publication without it. Final raw audit evidence is committed. A report subagent timed out; the retained JSON was aggregated directly by a reproducible script. Vision provider rejected its temperature field, so screenshots support DOM/focus/hit-test findings, not claimed visual-model inspection.

No target-Mac interaction speed, physical drive, Safari, touch, screen-reader or broader camera/stack quality claim. Edited export remains8-bit sRGB with sourceEXIF/GPS stripped, browser-controlled destination, cooperative native cancellation, one current UI result and bounded temporary storage. Guide: [Batch export](BATCH-EXPORT.md).

## Selective copy/paste and versioned presets (#11) — prior feature

Local implementation uses guarded source-generation/saved-setting writes, independent per-photo Undo, sequential explicit-target application and bounded preset storage. Prior review caught interrupted preview/autosave work, unresolved saved-state labels and a deferred failed-writer retry; all have regression fixes and independent passing re-review. Metadata reconciliation now sends no-store; preset creation failure tests distinguish errors before publication from visible-but-uncertain results.

- Complete backend: **1,425 passed**, two existing dependency deprecation warnings (241.93s). Includes 48 transfer and 70 preset tests, actual supplied CR2 transfer/render smoke, source/master preservation and existing image/stack/security suites.
- Complete frontend: **881 passed across 61 files**, Node 22; production TypeScript/Vite build passed.
- Targeted production Chromium: **13 passed**, including dirty-source selective apply, independent Undo/Redo, partial failures/cancellation, real decoded export pixels/geometry, lost-success-response recovery and preset roundtrip. Four layout cases cover desktop/short-laptop/mobile before any auto-scroll and 13-target overflow.
- Complete final production Chromium: **113 passed, 0 failed/skipped**, 451.61s on the unchanged final bundle. The runner preserved pre-existing test storage, used a fresh suite-owned directory and restored the prior file manifest exactly afterward. [Machine-readable suite results](audits/reuse-verification/results.json).
- Exact-head CI for PR #50 passed at `d86f4f829651bb965d52ac30c5a6b95ef2aa58f4`: [run 35697823495](https://github.com/hsy3418/raw-studio/actions/runs/35697823495), Linux 1,425 backend / 881 frontend / 113 browser and production build; macOS 692 passed, 3 skipped. PR left open/unmerged when the next batch-export slice began.

TDD evidence includes the initial missing Edit reuse browser RED, deferred writer/unknown outcome tests, and live layout RED→GREEN. Audit discovered negative-left dropdowns, initially scrolled Presets, below-fold mobile Cancel, and one additional mobile toolbar row. Corrected all four, retaining source dimensions, category opt-in, initial Cancel focus, complete result rows and current-target cancellation. The original audit photo-top comparison needed document scroll normalization: baseline y193.70 was at scrollY33; zero-scroll y226.70 is separately checked, not manufactured by removing another 33px.

Evidence: [baseline](audits/reuse-baseline/report.md), [pre-final audit and retained failures](audits/reuse-after/report.md), [layout fixes and production checks](audits/reuse-layout/report.md), [guide](EDIT-REUSE.md), [contract](EDIT-REUSE-CONTRACT.md). Baseline reuse was proved by tracked-tree equality between merged `3893817889167c21ff6430f881a2f82332abdf85` and previously CI-verified `28f62dc0756b06d5dd15b7a18ea31d38716d2344`; fresh performance baseline preceded writers.

Run history is explicit: initial full frontend failed six old two-argument API expectations; updated them to assert the new exact CAS argument without removing old value checks. A later integration expectation forbade the now-required resumed active preview; replaced it with exact A/exposure0 then A/exposure2 requests, still forbidding B/C renders. Final complete frontend run above is green. During supplementary preset POST tests, initial directory-fsync injection hit directory creation rather than publication; the corrected test initializes storage through real create/delete before injecting publication failures. Final backend run above includes the corrected cases. The first full browser pass had 108 successes and five failures: three outdated explicit-recovery/keyboard focus expectations and two 413 responses because retained test-only folder registrations reached 128. Tests now assert explicit guarded recovery and the inserted Edit reuse focus stop without dropping their previous value/target invariants. The affected containing suites passed with fresh isolated storage, then the complete 113-case suite passed unchanged. Production folder limits were not raised. Inactive pytest-only scratch was removed after checking lock PIDs to make space; user libraries and originals were retained.

Undo/clipboard are page-session-local; saved edits/presets survive restart. Legacy unguarded external PUT remains compatible and is outside the new frontend CAS guarantee. Storage locks are single-process, not filesystem-wide CAS against arbitrary external writers. Metadata visibility after error is not durability; explicit recovery saves the preserved draft and never silently retries an unconfirmed transfer. These Linux/Chromium checks do not verify target-Mac interaction speed, Safari, physical drives, touch ergonomics, screen readers, or broader real-camera/stack quality. Vision provider rejected the temperature field; screenshots are retained but no visual-model inspection is claimed.

## Historical feature verification

The sections below preserve earlier runs and their original environments/counts, not the current branch totals. Historical foundation runs used Linux ARM64, Python 3.12.3, rawpy 0.27.1 / LibRaw 0.22.1, Node 26.8.2 and Chromium. Current edit-reuse frontend verification uses Node 22. This is functional verification, not a claim of Lightroom-equivalent rendering or Mac compatibility.

## Actual results

```text
.venv/bin/python -m pytest backend/tests -q
636 passed, 2 warnings in 97.84s

.venv/bin/ruff check backend
All checks passed!

npm --prefix frontend test -- --run
25 test files passed; 347 tests passed

npm --prefix frontend run build
TypeScript compilation and Vite production build passed

cd e2e && CI=1 npm test
56 passed (3.6m)
```

The final browser run started a fresh local service automatically and served the production build, not the Vite development server. It tested real HTTP APIs and Chromium. The export failure test injects a failed save and delays a real export response; the empty-catalog test explicitly mocks an empty metadata response. Successful imports, rendering and downloaded-image checks use the real backend. Frontend unit/component tests use explicit fetch mocks.

GitHub Actions runs backend tests, frontend tests/build, and Chromium integration tests on pushes and pull requests. Consult the repository Actions tab for the current remote run status; the above results are local execution results.

## Photo-first workspace (#28)

- The merged main tree was verified identical to the previously tested WB/inspection tree before implementation. Initial browser checks failed on missing Open photos and native disclosures; new component tests covered Merge and 24-card filmstrip behavior.
- Complete suites pass: 636 backend, 347 frontend and 56 production-browser cases; build/Ruff/diff checks pass. Seven new browser scenarios cover onboarding/import/drop, disclosure/edit retention, keyboard Merge navigation/activation/focus return, cached filmstrip bounds and delayed-autosave focus identity. A follow-up focused run also verified Space/Enter and Tab/Shift+Tab menu behavior.
- The original laptop fitted-photo test caught unnecessary single-page pagination reducing photo height to about 373px. Hiding unused paging controls restored its >400px default-visible-filmstrip criterion without weakening the test. Selected-page refresh and no-document-scroll regressions supplement stable ID keys.
- Synthetic 1200×800 photo observations: 757.5×505 CSS pixels at 1440×900 and 374×249.328125 at 390×844, unchanged after expanding controls, center unobscured and no horizontal document overflow. CSS-visible enabled controls were 23 with default disclosure and 41 expanded (includes controls below the viewport in scrollable panels). No target-Mac speed claim.
- Large Library benchmark starts directly in persisted Library; otherwise the intentionally loaded Develop filmstrip would contaminate its thumbnail-traffic measurement. The final 2,000-clone Library run retained 48 DOM images and 48 raw/unique thumbnail requests. The new 30-import Develop test bounds initial cards and raw/unique requests at 24.
- Two backend runner attempts stalled while the filesystem was nearly full of abandoned pytest scratch. The focused affected noise test passed; only inactive owned scratch directories were removed, and the unchanged full backend then passed. Imported user photos and app-managed libraries were not deleted.

See [workspace guide](WORKSPACE.md) and [contract](WORKSPACE-CONTRACT.md). Backend/rendering behavior and persisted edits are unchanged; #3 filtered outing sequence, lens/detail tools and target-Mac validation remain separate work.

## White balance and tonal essentials (#10)

- Based on the verified inspection commit, with legacy adjustment defaults, pointwise linear correction gains and monotone highlights/shadows; unity/zero defaults preserve existing rendering. The schema adds no original-file mutation or catalog rewrite on read. Reset restores WB gains independently of creative Temperature/Tint.
- Three initial production-browser cases failed on the missing picker before implementation. Five completed browser scenarios now pass: pointer sampling and neutral exported RGB on desktop/mobile, undo/redo, saved gains and tonal settings after reload, WB-only reset, rotated-crop clipped-patch rejection, numeric sampling/idempotence, and Cancel ignoring a delayed real successful response. Existing Library and inspection regressions also pass.
- Backend numerical/API checks cover strict sample coordinates, dark/clipped/nonfinite/textured/extreme-gain rejection, full-resolution Frame mapping for original/HDR/focus/noise, repeated base sampling without accumulation, PNG detail/export equality with new controls, JPEG preview tolerance, monotone gray ramps/endpoints, legacy hydration and unchanged source/master bytes. Sampler requests share native cancellation/admission with inspection; competing sampler/detail requests cannot overlap and metadata browsing stays responsive.
- The actual supplied Canon CR2 was imported and decoded, a deterministic bounded search located a mathematically suitable patch, and the sampler correction equalized its linear channel means. WB plus highlights/shadows were rendered into a full export and an exactly matching detail region; original hashes were unchanged. The chosen scene patch was **not** established as a physical neutral target, so this proves pipeline execution and mathematics, not calibrated real-scene white balance or camera-profile accuracy.
- Takeover verification caught an unfinished preview-cancellation test and added RED→GREEN regressions for disabled/photo transitions, including recovery for the next sample. The thumbnail-version test initially passed for the wrong reason (integer-vs-float JSON normalization); after normalizing the baseline it failed correctly, and an explicit renderer-version bump made it pass.
- Final parent-run result: 636 backend, 329 frontend and 49 production-browser tests pass; production build, backend Ruff and diff checks pass. Existing dependency/Node warnings remain. New settings require a current binary; back up state before downgrading.

See [WB guide](WHITE-BALANCE.md) and [exact contract](WHITE-BALANCE-CONTRACT.md). This is decoded-linear-sRGB correction, not calibrated Kelvin or sensor highlight reconstruction. #31 and target-Mac #30 remain open.

## Full-resolution inspection (#7; detail subset of #31)

- The recovered implementation was integrated on top of the merged Library layout fix. Before review fixes, the complete local baseline passed: 572 backend tests, 312 frontend tests and 41 production-browser tests. One initial backend invocation hit the tool's outer timeout without a test assertion failure; the subsequent complete run passed in 79.97s.
- Lossless PNG region/export comparisons cover identity, crop, quarter-turns, flips, straightening, neighboring regions, and original/HDR/focus/noise Before semantics. Known checker/noise/halo/star-shaped patterns test numerical fidelity, not astrophotography alignment or real-scene stacking quality. Genuine RAW tests include the supplied Canon CR2.
- Production Chromium tests exercise current edits, Before, Frame, pan, zoom, Fit, navigation, reload, request bounds and failure/retry behavior at DPR 1 and 2. The full-resolution PNG shown in the browser is compared against the matching rectangle of an actual full-resolution export. Preview magnification remains a separate mode.
- Independent review identified direct asyncio task-cancellation lock lifetime, dimension-changed sources, error cache headers, stale displayed-preview anchoring, and debounce bypass. Additional browser regressions reproduced a 163-pixel anchor error, missing keyboard focus after a real mouse click, and six detail requests instead of two during a burst of five edits. These are explicit failure cases, not claims that passing the initial suite established complete correctness.

- The review regressions now pass: native work is drained before releasing admission/heavy locks even after repeated direct task cancellation; changed source dimensions return an explicit reimport conflict; detail-wide middleware marks validation, decode, storage and security errors no-store without altering thumbnail caching. The visible preview carries its successful-render frame snapshot into double-click mapping; detail scheduling preserves the latest debounce deadline; a real photo click focuses keyboard panning.
- Final parent-run verification: 595 backend tests, 321 frontend tests, all 44 production-browser tests, production build, backend Ruff and diff checks pass. The focused inspection suite contains eight browser scenarios. All three added browser regressions were observed RED before their fixes and GREEN afterward. The complete run preserves the merged Library layout tests.

### Observed RAW inspection resource cost

A fresh Linux ARM64/Python 3.12.3 in-process TestClient run used the supplied `1P5A4470.CR2`, decoded at 5796×3870, and requested five 512×512 regions. Import took 1297.26ms; first detail took 2342.74ms; subsequent detail calls took 140.72, 140.85, 140.62 and 140.47ms. The single cached `source.npy` was 269,166,368 bytes, with a 316-byte descriptor. Peak process RSS including import was 787,044 KiB. Input and app-managed original hashes remained unchanged; deleting the owned import removed the cache.

These are one observed in-process run, not latency guarantees or target-Mac/browser timings. Native RAW decode remains whole-image work; the bounded 1024×1024 output region and <=256×256 sampling tiles do not imply constant-memory source decoding. The source cache replaces its previous entry rather than growing with the catalog. See [inspection semantics and limits](INSPECTION.md) and [contract](INSPECTION-CONTRACT.md). Wider color/profile/recovery gates remain #31; Mac validation remains #30.

## Frame geometry (#8; geometry portion of #31)

- Baseline was captured before implementation: 323 backend, 225 frontend and 28 browser tests passed. The new production-browser test then failed on the missing Frame button before any feature code was built. Backend/frontend implementations also used targeted RED→GREEN tests.
- Backend tests cover identity/legacy hydration, strict invalid/nonfinite fields, all quarter-turn/flip combinations, all eight EXIF orientations, landscape/portrait crops, clockwise straightening, conservative safe borders, integer edge dimensions, numerical landmarks and original/master hash preservation after save/restart/export.
- One shared renderer maps the full-resolution canonical geometry onto both full and reduced linear sources. Sampling intermediates are bounded to at most 256×256 pixels; no full-resolution linear resampling canvas is allocated for preview. Identity and exact full-source quarter-turn/flip paths avoid interpolation. Thumbnail cache version changes invalidate pre-Frame renderings.
- Frontend tests cover nested defaults and saved-edit filters, ratio/numeric bounds, local pointer drafts, one-step history, canceled/lost capture, keyboard focus and stale/failed uncropped preview requests. Real production Chromium checks mouse resize/move at 1440px and 390px, numeric equivalents, reset/undo/reload, actual downloaded rectangular pixels, rotation/flip, square aspect and straightening dimensions. The narrow run is not a Safari/touch-device claim.
- The supplied Canon `1P5A4470.CR2` was opened in Frame, cropped, saved and reloaded, then exported to PNG at the declared full-resolution crop dimensions. Preview authoritative dimensions and saved thumbnail aspect agreed; the source bytes were unchanged. This proves this camera-file workflow, not all Canon modes or RAW color/highlight quality.
- Numerical source coordinates are shared, but JPEG/downsample sampling is not bit-identical to full-resolution PNG. Reduced dimensions round by at most half a reduced pixel per axis (with a one-pixel minimum); geometry fixture comparisons declare sampling/codec tolerances. Straightening uses a conservative same-aspect inscribed canvas rather than maximum-area cropping. Pixels are treated as square.
- Independent review found two aspect/minimum edge cases: extreme source ratios and valid API-supplied rectangles that do not match their aspect hints. Regression tests now cover all corners, numeric edits, unavailable presets and strict-minimum floating-point rounding. Infeasible locks are disabled/fall back explicitly; infeasible anchored edits preserve valid geometry.
- An actual noise-stacking job with a rotated/flipped/straightened/cropped source record still produced the original-sized expected master; source files and saved source edits stayed byte-identical. This supplements separate unframed-master download tests.
- Wider #31 color calibration, edited high-bit-depth/profile feasibility, recovery and target-Mac gates remain open. No lens/perspective/local-mask implementation is implied. Old binaries cannot read newly serialized Frame settings; back up local state before downgrading.

## Export-target safety (#27)

- A new production-browser regression failed with the original enabled Export action in Library, then passed after the workspace guard. Temporarily removing just the guard reproduced the same failure; restoring it returned the suite to green.
- Two deliberately distinct synthetic PNGs verify Develop A → browse B does not replace A or its current edits. Export stays disabled in Library after reload and when B is filtered out; explicitly opening B exports its filename, 64×96 dimensions and expected RGB pixels.
- Failure injection verifies export still renders the current in-memory adjustment snapshot after a failed autosave, not stale persisted settings. Save status remains failed until an explicit retry succeeds; download completion does not imply saved edits.
- A delayed real export response verifies Cancel/close/Escape and native background interaction cannot change the target mid-export. Empty-catalog checks cover both workspaces with a clearly labeled metadata mock. No batch export, schema migration or backend behavior change.
- At the export-target fix, local results were 323 backend tests, 225 frontend tests and 28 browser tests passed, including the real Canon CR2 flow and isolated large-catalog checks. Existing Python deprecation/Node localStorage warnings remain; no new test failure. Mac/Safari verification remains outstanding.
- An initial external-server suite used the wrong fixture storage path and failed two original-file checks. Setting `RAW_STUDIO_TEST_DATA_DIR` to the actual server storage fixed that configuration mismatch; final verification used the suite-managed fresh server and isolated storage with no skipped tests.

## Library search, sorting and filter checks

- Backend tests verify strict EXIF date parsing, Original/Digitized precedence, valid/malformed timezone offsets, missing/invalid dates, persisted timestamps from generated EXIF-bearing JPEG imports and unchanged original bytes. Legacy listing stays nonblocking and does not re-decode images.
- Pure query/state and component tests cover literal case-insensitive search; stable bidirectional sorting; date fallback; combined type OR plus edited-only AND; kind-specific defaults; full-catalog filtering before pagination; counts/empty/reset; bounded persisted state; filtered page clamping; hidden selection safety; pending/failed saves; and saved-edit membership updates.
- Production Chromium finds an older image beyond the first 48, verifies EXIF capture order and import fallback using generated JPEGs, filename/import order, combined type/edited filters, navigation/reload state, keyboard use and 390px layout. Derived-kind catalog metadata is seeded only in isolated test storage: this is query validation, not evidence of stack quality.
- The live synthetic noise-job test exercises filename search, type/edited filters and sorting while processing, clears filters back to the full catalog (which can include retained test copies), then reopens progress, reloads and cancels. It verifies no stack-source changes.
- The full browser suite also reruns the owner's real Canon CR2 import, editing, saved-state and full-resolution JPEG download. Mac/Safari and other camera modes remain unverified.
- Integration debugging corrected test locators: a wrapping label around a native select includes option text for exact `getByLabel`, whereas the combobox accessible name is `Sort by`. Tests use role/name locators and short action timeouts rather than waiting for the full stacking timeout. No production behavior was changed for that test mismatch.

## Library workspace checks and synthetic catalog measurements

- Backend tests cover saved-edit thumbnail pixels for original/HDR/focus/noise, longest-edge/aspect/profile, persistent cache hits/invalidation, ETag revalidation, deletion/edit races, bounded independent workers, safe UUID paths, and catalog listing while the heavy-work lock is held.
- Component tests cover independent browse/editor selections, save failure, keyboard movement, thumbnail retry, storage corruption/unavailability, 48-card pagination, and all three stacking modes with hide/reopen progress.
- Real Chromium verifies 55 synthetic PNG imports with automatic thumbnails, page/size/selection persistence, actual 400px grid-scroll restoration through navigation and reload, saved exposure reflected in thumbnail bytes, and keyboard opening at 390px without horizontal overflow.
- The real noise-job browser test hides progress, enters Library while the job is active, verifies browsing controls remain enabled and Develop opening remains disabled, reopens progress, reloads, then cancels the job. Its capture fixtures are synthetic repeated exposures.

Reproduce the backend catalog benchmark:

```bash
uv run --frozen python backend/tests/benchmark_library.py
# Optional: generate every thumbnail, not just the first page:
uv run --frozen python backend/tests/benchmark_library.py --all-thumbnails
```

Parent-observed Linux ARM64/Python 3.12.3 measurement with 2,000 synthetic 640×400 linear-preview records, eight concurrent HTTP requests and two thumbnail workers: catalog first 250.017ms, median 224.348ms; cold 48-thumbnail page with the heavy lock held 855.012ms; warm page 49.211ms. Exactly 48 cache entries existed after the first page. These are in-process ASGI timings, not network/RAW/Mac measurements.

The production-browser fixture adds 2,000 synthetic 96×64 PNG catalog clones to the isolated browser-test directory, then cleans up only those IDs. The final observed run rendered exactly 48 grid image elements and issued exactly 48 thumbnail requests for 48 unique image IDs on the first page; navigation to the first loaded thumbnail took 824ms. This is an observation, not a timing pass threshold or Mac performance promise. Run `cd e2e && CI=1 npm test -- library-workspace.spec.js` after the production build. The filesystem-seeded benchmark is skipped when targeting an external server; ordinary HTTP-import tests still run.

The metadata API still returns the entire catalog. The dedicated Library grid is bounded to 48 cards and, after #28, the Develop filmstrip to 24 cached-thumbnail cards per page; this does not establish constant-memory metadata loading. Thumbnails show saved reduced-resolution previews, not true 100% original detail. Search and filters run over the full metadata catalog before the 48-card page slice; query state persists with the workspace.

## Real camera fixture

`test-data/cr2/single/1P5A4470.CR2` was uploaded by the repository owner. Its file signature is Canon CR2 v2.0, not a JPEG renamed to CR2.

Independent rawpy decode produced uint16 RGB data of shape `(3870, 5796, 3)`. LibRaw reported sensor dimensions 5920 x 3950 and decoded dimensions **5796 x 3870**.

The backend integration test verified:
- Real RAW import and unchanged original bytes.
- Preview at most 1280 pixels on its longest edge.
- Full-resolution JPEG AND PNG exports with an embedded sRGB ICC profile and no original EXIF/GPS.
- The source fixture remains unchanged.

The Chromium integration test verified:
- File-picker import of this CR2 and a loaded image preview.
- Adding a master-curve point, changing its output, and persistence through the real API.
- A changed rendered preview after editing.
- A real downloaded JPEG decoded by Chromium at **5796 x 3870**.

Other browser tests use an explicitly synthetic gradient PNG, covering histogram counts, exposure edits, persistence across page reload, downloads, and cleanup. Malformed CR2 input is rejected with an error, not a fabricated image. Browser tests create their own app-managed copies and delete those records; a forcibly interrupted run may leave a test copy in `.local-data/`.

## Pointer and preview regression checks

- Real Chromium mouse clicks add curve points; dragging commits on release, changes the rendered preview, persists across reload, and is one undo/redo step. Numeric editing remains available.
- A deliberately letterboxed mobile SVG verifies coordinate mapping, capture outside the graph, clamping, and Before-mode protection. These curve-specific fixtures are synthetic PNGs; no touch hardware or Safari was tested.
- The real CR2 preview at a 1440 × 800 viewport now fits at about 522 pixels high, compared with about 349 before the layout change. The test measures the visible image, not just its containing element.
- Zoom/pan/fit, pan bounds, switching image aspect ratios, collapsed/expanded filmstrip, and unchanged saved adjustments are covered by real-browser checks. Zoom magnifies the reduced-resolution preview; it is not full-resolution 1:1.
- The Develop filmstrip is open by default and after reload, and import reveals it again if collapsed. Synthetic PNG browser tests verify retained imports, switching back, cancel/confirm deletion, persistence after reload, unchanged source bytes, and a bounded scrollable 12-image library on desktop/mobile layouts. Unvisited images show filenames and explicit preview placeholders, not fabricated thumbnails. Laptop preview remains over 400 pixels high with the library open and over 480 when collapsed.
- A 390 × 844 viewport has no horizontal page overflow. A regression assertion prevents the preview label from stretching over the image.

## Reproduce browser tests

From the repository root, after Python dependencies and the frontend build are installed:

```bash
npm --prefix e2e ci
cd e2e
npx playwright install chromium
npm test
```

On Linux, missing system libraries may require `npx playwright install --with-deps chromium`. The tests start the local service with isolated `.local-data/browser-tests` storage and stop it afterward. If port 8000 is already running a local app, non-CI tests reuse it and create only their own records. For an explicitly running server, set `RAW_STUDIO_URL=http://127.0.0.1:8000`.

The real-browser CR2 test expects the named sample and skips when it is absent. The backend discovers CR2 files directly in `test-data/cr2/single/`; additional samples can change runtime and test counts.

## HDR checks

- Numerical tests use explicitly synthetic linear brackets: highlight/shadow reconstruction, radiance above 1, exposure scaling, translation alignment/overlap rejection, reference-frame motion suppression, and tone mapping.
- Real API/worker tests use synthetic PNG brackets: float32 TIFF publication/download, persistent edits, full-resolution JPEG/PNG exports, unchanged source hashes, request validation, missing/derived sources, disk budget, active-job exclusion, responsive cancellation, bounded history, cleanup and publication rollback.
- Native rawpy tests decode explicitly synthetic CFA DNG pairs with known 2:1 samples and common black/white metadata, with and without reference WB. HDR disables LibRaw automatic maximum adjustment: decoded exposure ratios and recovered radiance are verified while ordinary-image behavior is unchanged. This is not real-camera bracket quality validation.
- Frontend component/state tests use mocks for validation, job polling, cancellation/failure/retry, reload recovery, stale responses/disposal, HDR controls and master download. Deferred-library regressions verify progress/cancel before library loading and recovery after success, failure, cancellation or missing jobs; a rendered component test exercises cancellation during resumed processing.
- Production-build Chromium imports synthetic exposure brackets, requires explicit EVs when metadata is absent, merges, selects the result, changes the white point, reloads persisted edits, and downloads a float32 TIFF (finite samples above 2) and correctly sized JPEG. It also reruns the real single-file Canon CR2 workflow.
- `test-data/cr2/hdr/` has no real matched bracket files. These results do **not** establish real CR2 bracket color accuracy, motion quality, handheld robustness or MacBook performance.
- Alignment is bounded integer translation, not rotation/perspective. Deghosting is a reference heuristic, not guaranteed reconstruction. The master preserves linear radiance; global Reinhard renders display previews. Read [HDR guide](HDR.md).

## Focus stacking checks

- Synthetic numerical tests verify local sharp-region recovery versus averages/single inputs, flat/tied regions, finite data validation, tile seam invariance, known translation/scale transforms, and rejection of rotation/unrelated frames.
- Real API jobs verify focus master persistence, JPEG/PNG exports and TIFF download, original bytes/settings unchanged, resource budgets, shared HDR/focus exclusion, responsive cancellation/status, source deletion protection, cleanup and atomic publication. Native synthetic DNG decoding verifies stable normalization with/without reference white balance.
- Mocked frontend tests cover source/reference validation, cross-mode busy states, progress/cancel, reload before library retrieval, terminal recovery, disposal and stale responses.
- Production Chromium uses spatially defocused synthetic PNGs for merge/edit/reload/TIFF/JPEG downloads, live cancellation after reload, and real alignment failure. Existing HDR and real single-file Canon CR2 tests also pass.
- No matched real focus-bracket or target-Mac validation. Moving subjects, noise and occlusions can cause halos; no correction masks/depth map. See [focus guide](FOCUS.md).

## Noise-reduction stacking checks

- Synthetic numerical bursts verify noise/error reduction against clean truth without losing narrow-detail contrast; reference-only and nonreference moving objects, reference selection, source permutation, flat colors, invalid samples and cancellation are covered. Tile-seam invariance and guarded disk-backed reads check bounded processing.
- Native synthetic DNG tests verify stable normalization with/without shared reference RAW white balance. This is not real Canon burst quality validation.
- Real API jobs verify persistent editable float32 TIFF results, JPEG/PNG exports, source bytes/settings unchanged, metadata/pixel exposure mismatch rejection, bounded budgets, shared admission and deletion protection across all three modes, cancellation, cleanup and publication rollback.
- Mocked frontend tests verify dialog validation, capture guidance, provenance, progress/cancel/retry, lock-independent reload recovery before library requests, terminal recovery, stale/disposed responses and cross-mode guards.
- Production Chromium imports six synthetic noisy PNGs and measures the downloaded master against known clean truth: mean squared error **0.000104482**, versus **0.000623878** for the reference (**83.25% lower MSE**, not a general camera-quality claim). It verifies edits/reload, TIFF/JPEG dimensions, unchanged original bytes/settings, real cancellation after reload, and real alignment-failure recovery. No API mocks in browser tests.
- Matched real-camera bursts, MacBook performance and Safari remain unverified. Protected motion areas retain reference noise; fine texture, low signal and imperfect alignment can still cause artifacts. Exposure consistency is checked conservatively, not guaranteed from missing metadata or clipped/dark scenes. See [noise guide](NOISE.md).

## Remaining limits

- MacBook installation, Safari, visual/color accuracy and monitor profiles are not yet verified.
- No representative performance benchmark on the user's hardware.
- No validation of sRAW/mRAW or additional camera bodies.
- CPU processing, a process-local memory lock, and a single server worker. Large images still need substantial RAM.
- Preview histogram is display-referred, not a raw sensor histogram.
- Temperature/tint are relative RGB adjustments, not calibrated Kelvin white balance.
- Display-ready JPEG/PNG exports are 8-bit sRGB; HDR, focus and noise also provide unedited float32 linear-sRGB TIFF masters. Frame geometry is supported; individual RGB curves remain planned.
- HDR, focus and noise-reduction stacking are implemented with the limits above. Astrophotography stacking remains a roadmap item.
- Two pytest warnings are upstream Starlette/HTTPX/AnyIO test-client deprecations.


## Lens correction implementation — initial Linux evidence

See [lens guide](LENS.md), [frozen contract](LENS-CONTRACT.md) and [licensing/distribution gate](THIRD-PARTY-LENS.md). This is implementation and pipeline evidence, not general optical-quality certification or closure of #16/#31.

- Initial integrated run: **673 backend tests**, **365 frontend tests**, Ruff and production build passed. **61 production Chromium tests** passed, including five lens workflows. Existing dependency deprecation and Node localStorage warnings remain.
- Independent review found and reproduced two bugs: Before-detail validated ignored unavailable lens settings; profile switching retained unsupported enabled operations. Both were fixed with RED→GREEN regressions. The Before test now compares lossless pixels to default export; the real browser profile-switch test now saves/exports successfully after clearing incompatible operations. Final independent review approved the fixes with no remaining security or logic findings.
- Additional reduced-source regression uses a generated 1700×1100 image with spatial gradients/landmark, all three corrections, 90° Frame rotation, straightening and crop. Preview vs resized full export has mean channel error <1/255 and 99th percentile <=3/255; thumbnail <1.5/255 and <=4/255. These are fixture-specific codec/resampling bounds, not high-frequency image-quality guarantees. The test passed; this addition changes no production code.
- Real production browser: supplied `1P5A4470.CR2` imported as Canon EOS 5D Mark III / EF17–40mm f/4L USM / 29 mm / f/4. Distortion persisted across reload, full-resolution PNG exported at catalog dimensions, and displayed lossless detail equaled its downloaded PNG region exactly. Vignetting/TCA were disabled. Both the original fixture and app-managed original bytes were checked unchanged.
- Generated EXIF-tagged images exercise independent distortion/vignetting/TCA changes, keyboard controls, lens-only reset/undo/reload, unavailable metadata, Frame and detail/export parity at 1440px and 390px widths. They are explicitly synthetic, not photographs from the EF24–105mm lens whose calibration they exercise.
- Numerical tests compare bounded PA gains with native Lensfun, native destination-to-source maps, all user Frame quarter turns/flips, independently requested adjacent detail regions, and output tile-size invariance. At most 128×128 correction maps and eight corrected tiles are retained; native whole-source decode remains separately budgeted.
- Legacy settings stay lens-off without rewriting source metadata. Tests cover lazy metadata recovery, invalid/missing profiles at all rendering endpoints, missing engine recovery and warm-thumbnail revalidation, immutable originals/previews and rejection of stacking masters.

Post-review local results: **675 backend tests passed across two invocations** (21 noise tests plus 654 others, no skips/failures/errors), **367 frontend tests**, production build, Ruff and **62 production-browser tests** passed. A monolithic local backend rerun stalled in an unchanged noise/memmap test; it passes independently, and the cause is not established. This split coverage is not represented as a successful monolithic run.

Initial x86 CI found an overly strict native-vs-native diagnostic (whole-map versus fixed-tile Lensfun calls), plus a test-only absolute `/root` fixture path. The fixture now resolves from the checkout. Native source shows PTLens SIMD/scalar dispatch depends on row alignment and tails, in addition to float32 origin stepping. The 271×181 diagnostic measured maximum differences of 0.04277587 source pixels on x86 and 0.00048828125 on ARM; its empirical bound is 0.05 pixels for that fixture only. Production/native render-reference tolerances and exact region/export/output-tile equality are unchanged. All 39 lens-focused tests passed after these test-only repairs. Exact-commit CI status is recorded on [PR #42](https://github.com/hsy3418/raw-studio/pull/42), not inferred from local results.

**Remaining gates:** initial correction support deliberately requires 5D III capture metadata and EXIF orientation 1; portrait/other native axes need optical-coordinate verification. Real TCA/vignetting camera photographs, near-focus distance quality (1000 m approximation), broader lens/RAW-mode/color validation, Mac installation/performance and distribution-license compliance remain unverified. Ordinary JPEG/PNG output remains 8-bit sRGB, with no sensor highlight reconstruction or print-readiness claim.

## Single-frame noise reduction and sharpening — Linux evidence

See [guide](SINGLE-FRAME-DETAIL.md) and [contract](SINGLE-FRAME-DETAIL-CONTRACT.md). Local verification: **741 backend tests** in two complete partitions (720 excluding existing noise suite +21 noise, no failures/skips), **397 frontend tests**, TypeScript/production build, Ruff, and **67 production-browser tests** passed. The pre-existing intermittent noise/memmap stall seen in monolithic earlier work remains unexplained; partitioned coverage is stated explicitly. Independent review found no blocking security/logic defect; final expanded browser scenarios were then executed against the real production service. CI results belong to the exact pushed commit and are reported on its PR.

Known-truth, seeded generated fixtures measure separate noise and detail properties (all values are fixture-specific, not general camera-quality claims):

- Luminance strength100: flat-region rendered 8-bit RGB MSE **40.660243→11.712401**; edge contrast relative to clean truth **1.005926**; sinusoidal texture contrast retention **0.901605**.
- Color strength100: compressed-chroma flat-region MSE **0.000565173→0.0000780864**; equal-luminance color-edge retention **1.009886**; maximum mean channel drift **0.000280439** in declared compressed space.
- Sharpening strength100: maximum edge gradient **0.0693176→0.0724166**, with measured maximum correction **0.00309900**, unchanged compressed chroma and no new extrema on the tested edge.
- Combined luma100/color100/sharpening60: rendered-flat MSE **40.857975→7.441010**; smooth-gradient maximum compressed error **1.19522e−8**.

Numerical regressions assert exact floating tile partition equality and PNG region/export equality, including adjacent regions, lens+rotated/straightened Frame, original/HDR/focus/noise images, true-edge replication, one-pixel axes, strength endpoints, negative/HDR/nonfinite inputs, source/master immutability and maximum262px spatial neighborhoods. Real stacking-worker tests verify single-frame source edits do not alter HDR/focus/noise masters. WB neutral sampling remains filter-free. Zero settings preserve legacy pixels exactly, and old thumbnail renderer keys invalidate correctly.

The real production-browser workflow exercises all three controls independently with actual decoded PNG pixel comparisons, numeric and keyboard edits at1440/390px, save/reload, isolated reset/undo, disabled Before, framed100%/export exact pixels, and export of current filters after an injected save failure. The supplied **Canon1P5A4470.CR2** passed import→all three controls→crop→save/reload→PNG→exact displayed-detail comparison; both original fixture and imported-copy bytes remained unchanged. Backend RAW tests also cover lens correction plus rotated/straightened crop and independent detail regions.

**Not established:** optimal strength settings, real high-ISO street/skin/fabric/foliage quality, general halo freedom, sensor-calibrated denoising, recovered detail, Lightroom-equivalent output, target-Mac/Safari performance or print readiness. Fit/thumbnail filtering is explicitly a reduced-source approximation. Strong settings can trade texture for lower noise. #31 and real-workflow quality validation remain open.

## In-place disk-folder browsing

[Folder guide](FOLDERS.md) · [API/source contract](FOLDERS-CONTRACT.md). The feature uses registered local roots, deterministic relative-path image IDs, lazy caches and read-only linked originals rather than imported-original copies.

Local verification covers persistent root registration/deduplication, nested directories, bounded scans/pages/manifests, disconnect/reconnect, changed-file conflicts, path traversal/symlink/special-file rejection, original preservation, source-cache identity, linked image editing/export/detail/WB/lens and all three stack workers. Independent review identified and fixed generation/ABA thumbnail publication, reader-offset semantics, cold/generic thumbnail freshness, post-rename failure rollback, unsupported native filenames, stale roots discovery, and obsolete folder-open navigation. New regressions were observed failing before fixes.

Linux backend coverage passed across partitions of the complete suite after retrying the existing intermittent noise/memmap guard test. No root cause is claimed for that unrelated intermittent failure. Exact counts and single-process CI evidence are recorded in the PR. Frontend unit tests, typecheck and production build passed; warnings remain the existing dependency deprecations and Node localStorage notice.

Production-browser scenarios use real temporary folders and files, not mocked folder API responses: register→browse→open→edit→reload, subdirectory/pagination, cached offline browsing, rejected offline export, unchanged reconnect, explicit cache-only deletion, changed-source rejection, failed-save opening protection, and obsolete-navigation cancellation. A simulated external-drive disconnect renames a runner-owned directory; it is not a physical-drive test. Actual Canon CR2 linked indexing, cropped PNG export and exact displayed-detail/export-region equality passed without an app-managed original copy; source bytes were unchanged. Native RAW stacking of two registrations of the same fixture verifies reader I/O and preservation, not real burst/noise/alignment quality.

Browser geometry regressions include 1280×720, short 1280×500, and 390×844 folder layouts. They measure card containment and pagination separation, and keep 48-entry folder pages and 24-card/120px filmstrips bounded. A wrapping cached-source label initially violated the filmstrip height; the scoped single-line label/thumbnail adjustment passes the original tests without increasing their height allowance.

macOS CI separately runs the folder/security/review/RAW tests, including native descriptor reader boundaries. Only invalid-UTF-8 fixture creation rejected by the filesystem with EILSEQ is skipped; Linux retains those cases, and backslash/API-surrogate checks remain. A successful Linux run is not substituted for the macOS job's actual conclusion.

Remaining limits: no native folder picker, automatic mount relocation, recursive watcher or root-removal UI; 128 registered roots, 5,000 examined directory entries per scan and 128 cached manifests; total indexed derivative storage grows with browsing. Physical external-drive behavior, Finder permissions, Safari and target-Mac performance remain to be verified. Held descriptors prevent pathname substitution but cannot prevent external writes to the same inode; identity checks detect ordinary changes without claiming globally atomic filesystem snapshots.

## Catalog multi-selection and outing navigation — #3

The [selection contract](SELECTION-CONTRACT.md) and [Library guide](LIBRARY.md) define selection, scope, keyboard shortcuts and reload behavior. UI-only implementation; backend code and processing algorithms are unchanged. The merged folder baseline tree was verified identical to commit `113681251d4e32fb08145491da7c93b249df4400`, whose CI passed 834 backend tests, 435 frontend tests, 75 browser tests and macOS smoke (91 passed, 2 filesystem-specific skips). Those baseline counts are not a fresh run of this feature.

Final frontend verification: **628 tests across 41 files passed under Node 22**; TypeScript/production build, backend Ruff and whitespace checks passed. Dialog/helper regressions preserve mount snapshots, ordered IDs/reference/EVs, scoped candidates, invalid-source/count/dimension rejection, and progress-only reopening. Independent review found and fixed failed-startup outing reconstruction and hidden-catalog deletion/refresh fallback; RED→GREEN tests include successful empty queries, stale IDs, first/middle/last deletion, exhaustion, failed deletion, legacy callers and folder-singleton boundaries.

Production-browser coverage includes real HTTP imports; Ctrl/Cmd-toggle and range selection; keyboard page crossing in a 55-photo catalog; visible focus and 48-card page bounds; raw and unique thumbnail request bounds; clear/select-all and search shortcut isolation; filtered-out source rejection; every Merge mode's preselected reference/scope/count gating; and keeping Merge absent from Develop/Browse folders. A 30-photo outing verifies filtered/sorted filmstrip order, 24-card bound, retained Library scroll, failed-save blocking and restored edits. Injected startup HTTP failure plus real reconnect/deletion verifies no hidden-photo preview/export, including Refresh after exhaustion. Existing actual merge/master-download/source-byte and linked-CR2 regressions remain intact.

Existing geometry tests caught two regressions: wrapped selection controls pushed the first mobile card's center out of view, and an extra Develop navigation row shrank the laptop RAW preview below its existing 400px fitted-height requirement. Compact two-column medium mobile cards and navigation within the existing toolbar pass the unchanged hit-test/height checks. Tab/Shift+Tab tests assert the precise adjacent controls. Retained test catalogs beyond 24 entries use bounded filmstrip-card expectations while preserving full API ID and original-byte assertions.

The final complete browser rerun and exact-commit CI are recorded in the feature PR; do not infer either conclusion from component/build success. All new fixtures are synthetic except inherited explicit Canon CR2 checks. These tests do not establish real matched-stack quality, target-Mac performance, Safari or physical-drive compatibility. Catalog metadata and in-memory selection/outing IDs remain proportional to result size; only mounted cards and thumbnail traffic are page-bounded. At that milestone Browse folders remained single-file/lazy, and no flags, batch export or automatic batch edits shipped there.

## Direct folder chooser, multi-add and bounded previews — #46

The [folder workflow](FOLDERS.md) replaces the default path prompt with an in-app Home/Pictures/drive navigator. Explicit multi-selection prepares linked records sequentially, preserves originals and existing edits, reports partial results and cancellation, and opens the successful set only on **Develop added photos**. Completion details can hide/reopen without changing the set or cancelling work. Advanced path registration remains available.

The original application-cold three-CR2 page baseline was 3.952505 s and performed three full RAW decodes/Develop preparations, creating three Catalog records. An intermediate in-process prototype measured 0.167941 s cold / 0.064895 s warm, but those figures are superseded and are **not measurements of the isolated decoder**. The final parent-run isolated path measured **0.964391 s cold / 0.065014 s warm**, with three/zero child launches respectively, six source hashes per phase, no service-process native RAW opening/unpacking/preparation, zero Catalog records and 37,284 cached JPEG bytes. These timings overlapped backend verification on the same host and include fresh child/engine startup. The checked-in `backend/benchmarks/folder_preview_isolated.json` records the output. Reproduce with `backend/benchmarks/folder_previews.py`; it uses isolated storage and three copies of the supplied Canon scene, not three distinct scenes or flushed OS caches.

Security review demonstrated that bounded source snapshots alone do not prevent cumulative TIFF/EXIF metadata allocation. Browsing now routes general-purpose decoding through a fresh Node/WASM worker with a hash-pinned 256 MiB linear-memory cap, CPU/wall limits, bounded IPC, minimal child environment and process-group cleanup. It does not parse browsing images with Pillow/ExifRead in the service. RAW uses bounded embedded-JPEG discovery and fixed classic-TIFF IFD0 orientation reads; no native thumbnail or sensor unpack fallback. These are separate allocation/work limits, **not a total RSS ceiling or OS sandbox**. See [worker contract](PREVIEW-WORKER-CONTRACT.md) for the current boundary and the worker README for codec, ICC and licensing limits.

Tests preserve root confinement and registration rollback, per-key cache concurrency/eviction, source fingerprints and rewalk on cold/warm hits, honest offline cache classification, and indexed saved-edit/generation checks. The quick-preview cache is session-only, at most 256 entries/64 MiB; restart does not preserve unindexed offline previews. Indexed records and root/listing state retain their established persistence.

Frontend/browser regressions verify real Home-directory navigation without path entry, scoped per-photo thumbnail invalidation rather than page-wide reload storms, locked registration after POST submission, cross-page selection, cancel-after-current-file behavior, missing-source partial results, save/navigation guards, retained successful outings, and original bytes. A layout regression at 344px fitted-photo height was corrected by hiding addition details on successful Develop activation; reopening results does not change the current photo. Traffic tests count both raw and unique requests for the selected root, separately from a previous folder briefly loaded while opening the chooser.

The expanded macOS smoke job covers the Node worker and Python process-supervision tests, chooser, browsing preview, orientation and read-bound tests in addition to linked RAW access. Linux CI has a 20-minute execution budget for the expanded suites; no tests are omitted to meet the budget. Parent-run final local checks after the macOS portability fix passed: **1,201 backend tests** (222.69 s; two dependency deprecation warnings), **28 Node-worker tests**, **668 frontend tests across 42 files** under Node 22, production typecheck/build, and **87 production-browser tests** (6.4 min). The six changed folder-workflow browser cases also passed separately. An initial traffic assertion counted same-named files from a previously registered root; the saved trace showed different root IDs, and scoping raw request counts to the selected root fixed the assertion without changing UI behavior. The initial pushed commit passed Linux CI, but macOS Python integration failed before spawning because CPython does not expose `os.waitid` there. A Darwin kqueue exit observer now retains the same no-early-reap process-group safety, with simulated fallback tests on Linux and native kqueue tests enabled in macOS CI. The complete 87-test browser suite also passed again after that change. A subsequent native macOS run exposed `killpg` returning EPERM for an already-exited zombie-only group; the narrow follow-up accepts this only when Darwin `getpgid` cannot find a live leader and a bounded libproc group snapshot contains exactly the retained leader. Live/inaccessible members and failed/truncated probes remain errors. The follow-up also uses explicit kqueue closing in native tests. Parent reran all 1,201 backend tests and all 14 folder browser cases, including actual Canon linked export/inspection; complete exact-head browser coverage remains in CI. Remote exact-commit CI remains a separate delivery gate, not inferred from these local results. Earlier local full backend runs reproduced the previously seen noise/memmap guard failure while its isolated 21-test file passed; no cause or noise-processing fix is inferred from those isolated passes. Physical-drive behavior, Safari, target-Mac performance and matched-camera stacking quality remain separate validation work.


## Keeper/reject and optional ratings — #4

The [culling workflow](CULLING.md) adds manual flags and independent 0–5 stars to Catalog records, strict metadata-only partial updates, filters/sorting, scoped sequential batches and keyboard continuation. The [contract](CULLING-CONTRACT.md) records API, scope and baseline provenance; unindexed folders are not silently prepared for classification.

Parent-run local verification: **1,271 backend tests** passed (227.81 s; two dependency deprecation warnings), **729 frontend tests across 46 files** passed under Node 22, TypeScript/production build and Ruff passed, and the final complete **94 production-browser tests** passed (6.5 min). Ten focused culling/race/layout browser tests passed separately. The initial browser RED failed on the missing Pick control before writers started.

Seven new real-HTTP browser scenarios cover independent durable flags/stars, explicit selected-query batch targets, rating/flag filters and sorting, no thumbnail refresh for metadata-only changes, desktop/mobile cross-page keyboard continuation, typing protection, visible partial failure, default-off fallback when a photo leaves its filter, and late completion preserving unsaved Develop edits without navigating back. Fixtures are synthetic; inherited actual Canon linked export/detail and other image-processing tests remain in the complete suite. Backend tests cover strict bad types/empty/null/unknown patches, default hydration without rewrite, sparse legacy adjustment preservation, atomic metadata concurrency/failure semantics, offline linked classification, original/source/cache/ETag identity, and all record creation paths.

Independent review identified stale review overlays across later authoritative reads/replacement generations, default-off query-removal focus loss, and an obsolete-generation save remaining stuck at Saving. RED→GREEN regressions fence old sessions and late writes, retain request-order-aware classification state, and require explicit re-selection after original replacement; an error discloses cleared obsolete unsaved edits. Ordinary same-generation edits/history remain intact.

The initial full browser run was **91 passed / 1 failed**: new controls put the first mobile card center below the viewport. Compact query/toolbar grids and relocating export guidance restored the unchanged hit test: at 390×844 with page scroll zero, first-card center y=783.25 (previously 898.75), full 160×120 thumbnail y=699–819, no horizontal overflow. Card height stays 186.5; metadata below the photo may require scrolling. Primary action/select heights remain 40px. No layout assertion was weakened.

Final remote exact-head CI remains a separate gate recorded in the PR. macOS CI includes the new metadata tests along with folder/RAW/process-worker checks. No target-Mac performance, Safari or physical-drive claim is inferred from Linux Chromium. Batches are not cross-record transactions; post-rename fsync failure may expose new metadata despite an error response. Explicit overwrite/clear reverses classifications; there is no new historical undo, automatic scoring, reject-to-delete action or batch export.


## Linked comparison and ongoing performance/UX review — #29

The [comparison guide](COMPARISON.md) and [contract](COMPARISON-CONTRACT.md) define explicit two-record selection, independent edit snapshots/Before states, linked or unlinked normalized-source navigation, true output-pixel 100–400% detail, safe Edit left/right, and Library return-state preservation. No duplicate originals, automatic scene registration, edit synchronization or new full-resolution renderer is introduced.

Final parent-run local results: **1,307 backend tests passed** (233.87 s; two existing dependency deprecation warnings); **799 frontend tests across 53 files passed** under Node 22; production TypeScript/build and Ruff passed; the complete **100 production-browser tests passed** (6.9 min). Nine focused comparison/layout cases and the containing workspace suite also passed. Independent code review passed after an unmocked App-plus-Comparison Escape regression exposed differing listener guards; shared guards now reject modifiers, repeated/composing events, editable targets and nested dialogs, and ordinary Escape consumes once with focus restored. Pending Edit cannot bypass disabled close.

Six new browser cases exercise explicit pair/return selection, portrait-landscape/crop pairs at DPR1/2, linked and unlinked physical drag and keyboard pan, unchanged partner rectangle/request counts when unlinked, swap, independent Before, original/derived focus-result comparison, exact displayed PNG-region equality against actual full export, failed-save protection, bounded busy retries with partner progress, and stale response removal on exit. The existing scene/RAW and full editing suite remains intact. Synthetic pairs establish workflow and geometry, not scene-alignment or optical-quality evidence.

The [before](audits/comparison-baseline/report.md) and [after](audits/comparison-after/report.md) reviews use the same fixture/order/harness. For two linked copies of the supplied Canon scene, three alternating fixed-512×512 pair cycles measured **4,117.28 → 365.19 ms median**, with six warm native decodes becoming zero. Cold pair time remained about 4.1 s. Cache payload/staging keeps its original aggregate cap and one active mapping; actual all-slot disk use rose **269,166,684 → 538,333,368 bytes**. Sampled backend peak RSS was 843,378,688 bytes after the change; sampled memory is not a hard/exact peak bound. The corresponding browser pair uses larger regions and still showed ~4.70 s cold / ~0.87 s warm linked gestures. These Linux measurements precede only the final Escape-guard correction and are not target-Mac or physical-drive numbers.

Baseline-workflow traffic remained 279 requests / 165 thumbnails; comparison-specific probe maximum was one image request in flight, with no uncontrolled gesture fan-out. Reports retain raw samples, small-sample caveats, source/bundle hashes, screenshots and prioritized friction: vertically stacked mobile comparison, first-screen Library density, swap refetches, hidden preview work on Library reload and keyboard distance. No visual-model analysis is claimed because the image-analysis provider failed; observations use live DOM/CSS, loaded image dimensions, focus, hit tests and request logs. [Performance/UX review](PERFORMANCE-UX.md) is a continuing feature-delivery gate, not a claim that all friction is resolved.

Run history is explicit: the first backend run had 1,306 passes and one RAW stack rejection caused by insufficient available test disk; only inactive owned pytest scratch was removed, then the exact RAW file and full unchanged backend passed. One full frontend run failed an existing folder-thumbnail retry assertion; its containing suite and fresh full rerun passed unchanged, without an inferred root cause. The first complete browser run was 98 passed / 2 failed because an older Shift+Tab assertion omitted the newly inserted Compare action; tests now assert Compare focus and the next Open in Develop focus, retaining menu-close and all existing interaction/geometry checks. The final full rerun passed.

Remote exact-head Linux/macOS CI is recorded in the PR, separately from these local results. macOS includes the comparison cache and inspection-regression cases. Safari, touch ergonomics, physical drives, target-Mac performance and image-quality validation remain separate. No merge or public deployment is implied.
