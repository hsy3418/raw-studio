# Product roadmap: one outing to a finished set

## Product brief and boundaries

A local-first RAW workspace for serious landscape photographers, with street photography as a shared adjacent workflow: **Open a shoot → Choose → Develop → Export**. No forced archive migration, mandatory album taxonomy or genre picker. Preserve image quality and manual control while reducing workflow overhead.

The current browser UI uses a local native-backed Python service. “Lightweight” is an outcome to measure on the target Mac, not a claim established by the interface or Linux tests. No market gap, independent demand or paid conversion has been validated. Natural rendering is a default, not a restriction on artistic style.

The old engine-first sequence is superseded by this outcome-based order. Implemented HDR/focus/noise engines remain available. We are not deleting those modes or presenting them as fully camera-quality validated.

## How to read the backlog

- [Tracker #25](https://github.com/hsy3418/raw-studio/issues/25) is the ordered index. GitHub issue IDs do not change; milestones, priority labels and this index express order.
- **P0:** immediate correctness. **P1:** keeper foundation/concurrent validation. **P2:** shoot workflow. **P3:** specialist value. **P4:** delivery/pilot readiness. **Deferred:** retained, not scheduled.
- M0 runs alongside M1. M1–M4 are outcome gates, not release dates. Within each phase use the sequence below and each issue's dependency list; a contract can be established before its full verification ticket closes.
- Issues remain open until all their acceptance criteria pass. A staged sub-slice is not completion of its umbrella issue. Optional work is explicitly marked below.
- Cross-cutting safety: immutable originals, durable/backward-compatible edits, explicit targets, recoverable failures, bounded processing, responsive job controls, accessible keyboard paths and production-browser regression tests.

## Immediate correctness fix

**[#27](https://github.com/hsy3418/raw-studio/issues/27) — Export target safety (P0, implemented).** Reproduced on the production build: open A in Develop, select B in Library, click Export; the dialog names A. The initial fix disabled single-photo Export in Library. The unified export implementation (#12) now safely captures the explicit Catalog selection or active Develop photo, with named targets/current-saved snapshots and downloaded-pixel regressions. Passive browsing does not change the active edit. Regression tests verify downloaded filename, dimensions and pixels, reload/filter/empty states, failed-save current edits, and in-progress modal locking. Later Library batch export is [#12](https://github.com/hsy3418/raw-studio/issues/12).

**[#8](https://github.com/hsy3418/raw-studio/issues/8) crop/straighten is implemented**, with its shared [geometry contract](FRAME-CONTRACT.md) under [#31](https://github.com/hsy3418/raw-studio/issues/31). **[#7](https://github.com/hsy3418/raw-studio/issues/7) true full-resolution inspection is implemented**; see the [inspection guide](INSPECTION.md). **[#10](https://github.com/hsy3418/raw-studio/issues/10) neutral-patch white balance and tonal essentials are implemented**; see the [WB guide](WHITE-BALANCE.md). **[#28](https://github.com/hsy3418/raw-studio/issues/28) the calm photo-first workspace is implemented**; see the [workspace guide](WORKSPACE.md). Initial lens correction (#16), single-frame detail tools (#17), disk folders and Catalog multi-selection (#3) are implemented, with their documented scope/quality limits. Keeper/reject and optional stars (#4) are implemented in the current source with scoped metadata updates and keyboard continuation; see [culling guide](CULLING.md). Linked comparison (#29) is implemented in the current source with its [geometry, snapshot and cache limits](COMPARISON.md). Selective copy/paste and named versioned presets (#11) are implemented in the current feature branch; see [edit-reuse guide](EDIT-REUSE.md). Unified single/batch export (#12) is implemented and locally verified in the current branch; see the [export guide](BATCH-EXPORT.md) for explicit targets, resizing, progress/cancellation, retained results and storage limits. Each feature includes [performance and UX evidence](PERFORMANCE-UX.md). #31 remains open for its wider color/output/recovery gates. UI observations and reproduction: [UI review](UI-REVIEW.md).

## M0 — Validate the outing workflow (alongside M1)

**[#30](https://github.com/hsy3418/raw-studio/issues/30).** Use one real landscape shoot and one street walk. Record task time, errors and friction from import through keeper selection, edits, export and reopening. Compare the user's actual Lightroom workflow and one simpler alternative if hardware/trial access permits; no subscriptions, uploads or outreach are implied.

Record actual Mac chip/RAM, OS/browser, cold start, imports, selection latency, adjustment feedback, export time, peak memory and disk/cache growth. A 200 ms common-adjustment feedback target is diagnostic, not a measured guarantee. Establish supported dataset budgets from observations.

**Gate:** a reproducible log identifying concrete workflow/setup/runtime friction, camera/machine limits and the next experiment. Lack of target-Mac access is a stated blocker, not permission to label Linux figures as Mac evidence. Founder fit is not commercial validation.

## M1 — Finish a keeper

Ordered delivery:
1. **[#31](https://github.com/hsy3418/raw-studio/issues/31) — Render/export correctness contract:** define RAW/color operation order and crop coordinates alongside initial work; parity, profile/metadata policy and recovery are phase-wide gates.
2. **[#8](https://github.com/hsy3418/raw-studio/issues/8) — Crop, straighten, rotate/flip (implemented):** [Frame guide](FRAME.md); draggable and keyboard/numeric controls, composition guides, persistence/undo, reset and matching export dimensions.
3. **[#7](https://github.com/hsy3418/raw-studio/issues/7) — Genuine full-resolution 1:1 inspection (implemented):** bounded region/tile reads, clear loading and stale-response handling, anchored pan/zoom, and numerical PNG-export parity including the supplied CR2. 100% maps one rendered output pixel to one CSS pixel; native decoding and the fixed-entry source cache have a separate full-image budget. See [inspection guide](INSPECTION.md). Comparison remains [#29](https://github.com/hsy3418/raw-studio/issues/29); target-Mac validation remains #30.
4. **[#10](https://github.com/hsy3418/raw-studio/issues/10) — RAW WB and tonal essentials (implemented):** a neutral-patch picker on camera-decoded linear sRGB, independent WB reset, and monotone highlights/shadows controls, without calibrated Kelvin or sensor highlight-reconstruction claims. Synthetic known-neutral targets and the actual Canon decode/sample/export path are verified; target-Mac and calibrated real-scene color remain separate gates. See [WB guide](WHITE-BALANCE.md). Advanced creative color is separated into [#34](https://github.com/hsy3418/raw-studio/issues/34).
5. **[#28](https://github.com/hsy3418/raw-studio/issues/28) — Calm workspace (implemented):** Open photos onboarding, Library import/drop, native Light/Color/Levels/Curves disclosures, relative Warmth naming, a 24-card cached filmstrip and keyboard-accessible Merge menu. Preserve current Library/Develop state and default-visible filmstrip. Add controls only when their feature actually works; contextual multi-selection is [#3](https://github.com/hsy3418/raw-studio/issues/3).
6. **[#16](https://github.com/hsy3418/raw-studio/issues/16) — Lens corrections** and **[#17](https://github.com/hsy3418/raw-studio/issues/17) — Single-frame denoising/sharpening:** quality follow-ons once geometry and inspection are trustworthy. The [initial lens implementation](LENS.md) provides independent profile corrections for verified 5D III/orientation-1 captures; #16 stays open for broader axes/optics and real TCA/vignetting quality evidence. [Single-frame noise/sharpening tools](SINGLE-FRAME-DETAIL.md) are now implemented with explicit reduced-preview and real-quality limits. Broader real texture/color validation remains open; Catalog multi-selection (#3) is implemented as the next workflow foundation.

**Gate:** representative landscape and street keepers can be framed, adjusted, inspected and exported without another editor for these essential operations. Saved edits survive restart, originals remain unchanged, preview/export agree within declared tolerances, and real-image quality plus target-Mac limits are documented. Existing float32 master download is not an edited 16-bit/print-ready export promise.

## M2 — Finish a shoot (private-alpha workflow threshold)

Ordered delivery:
1. **[#3](https://github.com/hsy3418/raw-studio/issues/3) — Reusable multi-selection/contextual actions (implemented for Catalog):** keyboard/range/toggle selection with explicit counts and no silent hidden-selection effects. Prepopulate existing merge dialogs only with compatible selected originals. Preserve the filtered/sorted outing sequence into Develop and restore Library position on return.
2. **[#4](https://github.com/hsy3418/raw-studio/issues/4) — Keeper/reject and optional stars:** foreground reversible manual picking across page boundaries; shortcuts never fire while typing, and reject never means delete.
3. **[#29](https://github.com/hsy3418/raw-studio/issues/29) — Linked comparison:** compare nearby moments or source/results with labeled sides, linked/unlinked full-detail pan/zoom and correct differing-crop behavior. Depends on [#7](https://github.com/hsy3418/raw-studio/issues/7) and [#3](https://github.com/hsy3418/raw-studio/issues/3).
4. **[#11](https://github.com/hsy3418/raw-studio/issues/11) — Selective edit reuse:** independently choose exposure, WB and framing; copy/paste first, then versioned presets. Do not lose per-photo history.
5. **[#12](https://github.com/hsy3418/raw-studio/issues/12) — Unified single/batch export:** explicit target names/count, output dimensions/format/quality/profile, collision-safe names, predictable browser downloads, per-photo progress/errors and cancellation. Do not imply unrestricted folder writes from a browser.
6. **[#5](https://github.com/hsy3418/raw-studio/issues/5) — Optional shoots/albums:** lightweight outing collections without duplicate files. Deliver if real tasks need them; not required to start editing or pass a basic all-photos outing flow.

**Gate:** finish a representative shoot, reopen it with chosen set and edits intact, then export only the explicit selection. No silent partial success, hidden selections or unsafe overwrite. This is a private-alpha workflow gate, not proof of broad camera support or paid-release readiness.

## M3 — Demonstrate landscape/street value

Ordered work, with dependencies rather than two separate products:
1. **[#13](https://github.com/hsy3418/raw-studio/issues/13) — Selective edits:** linear sky/foreground gradient first, then radial/brush/eraser on one stable persisted coordinate contract after [#8](https://github.com/hsy3418/raw-studio/issues/8). The linear-exposure-mask slice merged in PR #55 on 2026-09-29. Linear and radial tools plus the loading/recovery/focus prerequisites are present on main at PR #60. The bounded brush/eraser exposure slice is locally implemented on `feat/brush-eraser-masks`; its rejected raw-sample budget has been replaced by finite 2%-radius geometry construction without changing persisted schema or aggregate limits. Independent product/technical acceptance and publication remain pending; see [local mask guide](LOCAL-MASKS.md), [radial scope/evidence](RADIAL-MASKS.md), and [brush contract](BRUSH-MASKS.md). Issue #13 was closed prematurely; full acceptance is not inferred from its tracker state.
2. **[#34](https://github.com/hsy3418/raw-studio/issues/34) — Creative color/B&W:** targeted HSL, vibrance and RGB curves; explicit B&W channel mixing and tone control after [#10](https://github.com/hsy3418/raw-studio/issues/10). Virtual copies are not a prerequisite.
3. **[#9](https://github.com/hsy3418/raw-studio/issues/9) — Perspective:** guided/manual geometry after crop; street evidence determines urgency. **[#14](https://github.com/hsy3418/raw-studio/issues/14) — Range masks** follows [#13](https://github.com/hsy3418/raw-studio/issues/13).
4. **[#6](https://github.com/hsy3418/raw-studio/issues/6) — Source/result grouping:** navigate provenance consistently without duplicating catalog records or deleting sources implicitly.
5. **[#32](https://github.com/hsy3418/raw-studio/issues/32) — Real matched-stack quality:** prioritize HDR foliage/water/clipping/halos, then focus breathing/occlusion and noise texture/reference-object preservation. Use [#7](https://github.com/hsy3418/raw-studio/issues/7) detail inspection; correct consequential failures before new engines.
6. **[#18](https://github.com/hsy3418/raw-studio/issues/18) — Alternative edit versions:** conditional on demonstrated need; no original duplication or mandatory version setup.

**Gate:** independent target users return for another real shoot and identify a specific advantage. If only bracket workflows win, narrow to a landscape companion; if street use dominates, favor selection/color/single-frame detail. No automatic best-photo deletion or generative scene changes by default.

## M4 — Reliable delivery and paid-pilot decision

1. **[#21](https://github.com/hsy3418/raw-studio/issues/21) — Local Mac startup/distribution:** choose a managed launcher/companion service versus Tauri from [#30](https://github.com/hsy3418/raw-studio/issues/30) evidence. Retain the browser-first interface, loopback security and persistent data. Test supported clean installs, upgrades, stop/restart, native dependencies and recovery on real Macs.
2. **[#33](https://github.com/hsy3418/raw-studio/issues/33) — Alpha/pilot/release gate:** document bounded camera/OS/browser support, backup/restore, failed-save/job recovery, cache/disk management, licensing/privacy/metadata and support terms. Track independent completion, repeat use, abandonment and support time before paid commitments.

**Gate:** reliable supported delivery and an explicit continue/narrow/stop decision. A local license with optional paid upgrades is a hypothesis, not an approved price or monetization result. No outreach, purchase or release is authorized merely by this roadmap.

## Deferred, retained scope

- **[#19](https://github.com/hsy3418/raw-studio/issues/19) → [#20](https://github.com/hsy3418/raw-studio/issues/20):** dedicated astrophotography star alignment/rejection, then dark/flat/bias calibration, after ordinary workflow and existing-stack quality evidence.
- **[#15](https://github.com/hsy3418/raw-studio/issues/15):** optional local AI masks after manual/range masks and demonstrated need.
- **[#22](https://github.com/hsy3418/raw-studio/issues/22):** GPU/processing acceleration only for measured bottlenecks. Edited high-bit-depth/profile export has its own correctness contract under [#31](https://github.com/hsy3418/raw-studio/issues/31); it is not dependent on a speculative GPU rewrite.
- **[#23](https://github.com/hsy3418/raw-studio/issues/23):** browser-only WASM feasibility is a separate portability project.
- **[#24](https://github.com/hsy3418/raw-studio/issues/24):** hardware-verified Mac tethering, not an outing-workflow prerequisite.
- Not scheduled: cloud/mobile sync, social/client galleries, generative fill, liquify and film-emulation packs.

## Current implementation record (not future priority order)

The following records previously delivered capabilities and their limitations; historical engine numbering is not the new execution order. See [verification](VERIFICATION.md) for test evidence.

### Browser RAW editor foundation
- Browser UI with local-only Python/native LibRaw service.
- Canon EOS 5D Mark III CR2 target; explicitly validate actual user's CR2 and camera modes, not only synthetic JPEGs.
- Preview, real RGB/luminance histogram, clipping indication.
- Exposure, contrast, relative warmth/tint, saturation, levels/gamma, master tone curve.
- Before/after, reset, undo/redo, durable edits, original-preserving export.
- Deliberate limits: no calibrated Kelvin control, per-channel curves, color-managed HDR display, 16-bit export, GPU engine, or Lightroom-equivalent highlight reconstruction yet.

### HDR stacking (implemented; real-bracket quality validation pending)
- Select 2–7 originals with complete exposure metadata or explicit EVs.
- Integer translation alignment, common-overlap cropping, reference-frame selection and optional heuristic deghosting. No rotation/perspective alignment or deghost mask preview.
- Exposure-weighted linear merge; persistent float32 linear-sRGB TIFF master and nondestructive global Reinhard tone mapping.
- Progress, cooperative cancellation, bounded job history/concurrency, disk-backed intermediates and tiled merge.
- Synthetic numerical, API and production-browser verification. Real tripod, moving-subject and handheld CR2 brackets are still needed.
- See [HDR guide](HDR.md) and [verification](VERIFICATION.md).

### Focus stacking (implemented; real-bracket quality validation pending)
- 2–12 originals, manual reference selection, bounded translation/uniform-scale alignment for modest focus breathing. No rotation/perspective support.
- Multiscale local detail selection with smoothed masks, editable float32 linear-sRGB master, progress/cancellation and reload recovery.
- Numerical, API and production-browser tests use synthetic focus brackets. Real macro sets with foreground occlusion, low texture and misalignment still need validation.
- Halos/motion/noise remain limitations; correction masks and depth maps are not implemented. See [focus guide](FOCUS.md).

### Noise reduction (implemented; real-burst quality validation pending)
- 2–12 repeated originals, exposure consistency checks, bounded translation/uniform-scale registration and common-overlap cropping.
- Tiled reference-gated temporal mean; motion/outlier rejection retains reference objects instead of averaging them away. Protected areas retain reference noise; no perfect-deghosting guarantee.
- Editable float32 linear-sRGB master, TIFF/JPEG/PNG downloads, progress/cancellation/reload recovery and shared stacking admission.
- Synthetic numerical tests measure noise reduction/detail retention; real production-browser processing verifies import, merge, edits, reload and downloads. Real matched camera bursts remain needed. See [noise guide](NOISE.md).

### Library workspace — implemented (issue [#1](https://github.com/hsy3418/raw-studio/issues/1))
- Dedicated Library/Develop navigation, 48-card pages, adjustable thumbnail size and automatic saved-edit thumbnails.
- Persistent browsing selection/page/size/scroll, keyboard opening/navigation and narrow-viewport support.
- Browsing remains available during stacking; progress can be hidden/reopened and unsafe mutations stay guarded.
- Synthetic 2,000-image catalog benchmark verifies bounded grid/thumbnail traffic. The catalog API still loads all metadata; Mac performance is unverified. See [Library guide](LIBRARY.md).
- Search/sort/filter ([#2](https://github.com/hsy3418/raw-studio/issues/2)) implemented: full-catalog literal filename search, capture/import/filename sorting, combined kind and saved-edit filters, accurate counts and durable query state. Capture EXIF is persisted for new imports; legacy/missing dates fall back to import time. No server-side catalog pagination or metadata backfill.
- Library [#1](https://github.com/hsy3418/raw-studio/issues/1) and search/sort/filter [#2](https://github.com/hsy3418/raw-studio/issues/2) are completed; PR [#26](https://github.com/hsy3418/raw-studio/pull/26) merged the latter. They are not the next work item. Multi-selection [#3](https://github.com/hsy3418/raw-studio/issues/3) is now in M2.


## Planning-change scope

The original roadmap update changed planning only. Export-target safety (#27), Frame tools (#8), Library layout regressions (PR #38), and full-resolution inspection (#7) have since been implemented; the remaining unchecked roadmap is still future work. [#1](https://github.com/hsy3418/raw-studio/issues/1) and [#2](https://github.com/hsy3418/raw-studio/issues/2) remain completed; [#7](https://github.com/hsy3418/raw-studio/issues/7) and [#10](https://github.com/hsy3418/raw-studio/issues/10) were narrowed with their remaining scope moved to [#29](https://github.com/hsy3418/raw-studio/issues/29) and [#34](https://github.com/hsy3418/raw-studio/issues/34), not discarded. All future work requires implementation and verification.
