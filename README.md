# RAW Studio

A local-first RAW workspace for serious landscape and street photographers: **open a shoot → choose keepers → develop → export**. Start with one outing, not an archive migration.

## Product idea

Raw Studio is for photographers who want serious editing control without a studio-sized workflow. Landscape is the first design focus; street photography shares the same workspace rather than becoming a separate mode. The goal is less cognitive and workflow overhead—not reduced image quality, automatic creative decisions, or simply fewer features.

- **Photo-first:** start with an outing, choose keepers, and return to unfinished work without mandatory catalog organization.
- **Serious essentials:** framing, trustworthy light/color adjustments, genuine detail inspection and dependable output before more specialist engines.
- **Contextual tools:** show merging when selecting a suitable sequence; keep ordinary single-frame editing uncluttered.
- **Local and original-preserving:** browser interface plus a local Python/native service, with edits separate from source files. This is not an installation-free browser-only app.

**Early development, not a Lightroom replacement.** Canon EOS 5D Mark III CR2 is the current validation target. The product direction above includes planned work; only the capabilities under “Current implementation” are implemented. Lower workflow burden, target-Mac performance, independent demand and willingness to pay remain hypotheses to validate.

## Roadmap and priorities

The [specific roadmap](docs/ROADMAP.md) defines ordered work, dependencies and acceptance gates. [GitHub tracker #25](https://github.com/hsy3418/raw-studio/issues/25) mirrors that order; milestones and priority labels—not issue numbers—express priority.

1. **Export target safety:** Develop exports its active photo; Library exports only its explicit selection through the [unified preparation dialog](docs/BATCH-EXPORT.md). The earlier Develop-only restriction ([#27](https://github.com/hsy3418/raw-studio/issues/27)) is superseded by named current/saved snapshots, not by exporting the last-developed image from Library.
2. **Finish a keeper:** [crop/straighten](docs/FRAME.md) and [full-resolution inspection](docs/INSPECTION.md) are implemented; [neutral-patch white balance and highlights/shadows](docs/WHITE-BALANCE.md) are implemented; the [photo-first workspace](docs/WORKSPACE.md) is implemented. [Lens correction](docs/LENS.md) is implemented for an explicitly gated initial camera/profile subset. [Single-photo noise reduction and sharpening](docs/SINGLE-FRAME-DETAIL.md) are implemented too. Disk-folder browsing supports local/internal and external-drive workflows. [Catalog multi-selection](docs/LIBRARY.md) now supports contextual merging and filtered/sorted Develop outings. Real optical/detail quality and the wider render-correctness contract remain open.
3. **Finish a shoot:** multi-selection → keeper/reject → linked comparison → selective edit reuse → batch export. Outing/album organization is optional, not an import prerequisite.
4. **Specialist value:** gradients/manual masks, targeted color and B&W, perspective, source/result grouping and real HDR/focus/noise quality validation.
5. **Reliable delivery:** evidence-led Mac startup/distribution, recovery/support readiness and an independent pilot before a paid-release decision.

Real landscape/street task testing and Mac measurements run **alongside** the keeper work, not at the end. Astrophotography remains in scope but deferred; AI masks, GPU work, WASM portability and tethering are not scheduled next.

See the [current UI review](docs/UI-REVIEW.md) for reproduced behavior, proposed UI changes and their issues. The roadmap update itself does not implement those changes.

**This repository is private.** Imported photos remain on the computer running the app. GitHub stores only source code and the sample photos you deliberately upload to `test-data/cr2/`. No cloud image processing, AI service, account, or telemetry is needed.

## Current implementation

[Frame tools](docs/FRAME.md) provide nondestructive pointer/numeric crop, aspect guides, straightening, quarter-turn rotation and flips, with undo/reset, persistence and matching preview/thumbnail/export geometry.

Implemented and tested: native LibRaw decoding through rawpy, image import/list, RGB + luminance histogram, exposure/contrast/relative warmth/tint/saturation, black/white levels, gamma and a master tone curve, before/after, edit persistence, undo/redo, full-resolution JPEG/PNG export, and a browser interface. Your real `1P5A4470.CR2` passed import/preview/export tests and a Chromium editing workflow. See [verification](docs/VERIFICATION.md) for exact checks and remaining limits.

**HDR merging is implemented:** combine 2–7 exposures into an editable float32 linear-sRGB master, with translation alignment, optional reference-frame deghosting, progress/cancellation, tone mapping, and TIFF master download. See [HDR guide](docs/HDR.md) for use and limitations. **Focus stacking is also implemented:** select 2–12 focus-bracket originals, align small shifts/focus breathing, combine sharp regions, then edit/export the result. See [focus guide](docs/FOCUS.md). **Noise-reduction stacking is implemented:** combine 2–12 repeated exposures with bounded alignment, reference-preserving motion protection, editable results and TIFF master download. See [noise guide](docs/NOISE.md). All three stacking modes still need real matched camera-sequence quality validation. Astrophotography stacking remains planned. See [roadmap](docs/ROADMAP.md).

## Run on your MacBook

Install Python dependency manager uv and Node LTS with Homebrew:

```bash
brew install uv node@22 gh
export PATH="$(brew --prefix node@22)/bin:$PATH"
gh auth login
gh repo clone hsy3418/raw-studio
cd raw-studio
uv sync --locked
npm --prefix frontend ci
npm --prefix frontend run build
uv run uvicorn raw_studio.app:app --host 127.0.0.1 --port 8000
```

Open **http://127.0.0.1:8000** in your browser. Keep that Terminal session running. Stop with Ctrl-C. Initial dependencies require internet; core image editing then runs locally. No Rust compiler is needed for this first version. Python uses rawpy's bundled native LibRaw library; we can replace performance-critical code later based on measurements.

Use a **single server worker**; the image-processing memory lock is process-local. Keep Node 22 available on the service’s PATH: uncached folder previews use a fresh capped WASM decoder process, not an in-process image parser. The frontend dependency installation above is required at runtime, not only for building the UI. Missing worker dependencies produce an actionable preview error; there is no in-process fallback. See [decoder limits and dependency notices](frontend/preview-worker/README.md).

The program is currently exercised on Linux, including your original CR2, not yet on your MacBook. Apple Silicon/Intel installation, Safari, and visual/color accuracy still need verification. Do not expose this unauthenticated prototype on a public IP or bind it to `0.0.0.0`.

Development UI: keep the API command running in one terminal; run `npm --prefix frontend run dev` in another, then open http://127.0.0.1:5173.

## Browse internal or external photo folders

Use **Library → Browse folders → Add folder** to navigate Home, Pictures and available drive locations in a web folder chooser, then **Use this folder**. Select multiple photos and **Add selected**; progress, cancellation and per-file errors are explicit. **Develop added photos** opens the successful set together in the filmstrip. Originals stay in place. Browsing uses quick embedded camera previews without silently preparing every RAW or adding it to Catalog. **Advanced path** remains a fallback. The chooser browses the computer running the local service, not a remote browser’s disk; it is not a native Finder dialog. See [folder guide, measured preview timings and safety limits](docs/FOLDERS.md).

## Upload your test CR2 files

Open [test-data/cr2](https://github.com/hsy3418/raw-studio/tree/main/test-data/cr2) and read its upload guide. Start with one `.CR2` in `single/`; then add matching sequences to `hdr/`, `focus/`, `noise/`, and `astro/`.

**Do not convert RAW files to JPEG.** GitHub's browser upload limit is 25 MiB per file; larger CR2 files (under 100 MiB) can be committed with Git/GitHub Desktop. Keep the initial fixture set small. These are real private photographs in Git history; delete/rewrite history if later needing complete removal. Never upload photos you do not have permission to store here.

## Storage and privacy

- `.local-data/` holds imported copies, registered folder metadata, previews and edit settings. Linked folder photos keep originals on their disk rather than making an imported copy. Ignored by Git; back it up separately if wanted.
- `RAW_STUDIO_DATA_DIR` overrides that storage directory.
- Your input files are not modified. Removing a photo in Catalog or Develop retains its app-managed copy, saved edits and derived masters in **Recently removed** until explicit restore or permanent deletion. External originals stay untouched. [Recovery and limits](docs/RECENTLY-REMOVED.md).
- Downloaded exports intentionally omit source EXIF/GPS. The stored original still contains its original metadata.
- The histogram describes the rendered preview, not untouched sensor samples.
- Relative warmth/tint are not a calibrated Kelvin RAW white-balance control.
- Preview processing is CPU-based in this initial version, not GPU-accelerated. Large CR2 decoding/exports can take time and consume significant memory.
- Save original CR2 files independently. This prototype is not an archival catalog.

## White balance and tonal essentials

Use **Pick white balance** in Develop to choose a known neutral patch, or enter sample coordinates in its dialog. Correction uses a small neighborhood from the original camera-decoded linear sRGB image, not the display JPEG; dark, clipped, textured or unsuitable patches are rejected. **Reset white balance** restores only the correction gains, leaving creative Temperature/Tint and other edits unchanged. **Highlights** and **Shadows** provide selective tonal adjustment, not sensor highlight reconstruction. See [the guide](docs/WHITE-BALANCE.md) for the as-shot/decoder fallback, pipeline order and limits.

## Single-photo noise reduction and sharpening

Open **Noise & sharpening** in Develop for independent luminance noise reduction, color noise reduction and sharpening. Use **100%** to judge the result: Fit/thumbnail filtering uses a reduced source and cannot establish full-resolution texture quality. **Reset detail** leaves Frame, lens and color edits intact. This works on one exposure; it is not temporal stacking or AI denoise. See [algorithm, resource bounds and limitations](docs/SINGLE-FRAME-DETAIL.md).

## Local exposure masks

Use **Local adjustments** in Develop to place up to eight named [linear gradients](docs/LOCAL-MASKS.md) or [radial masks](docs/RADIAL-MASKS.md), with an overlay, invert/enable controls, pointer or keyboard placement and precise numeric coordinates. Masks remain source-anchored when framing changes, persist with edits, and are included in inspection and export. **Reset masks** leaves global edits intact. The locating preview reserves its layout while loading; failed previews offer a reachable **Retry mask preview** action even on narrow-screen panoramas. See [loading, recovery and browser verification](docs/LOCAL-MASK-LOADING.md). The current local candidate adds [bounded brush/eraser masks](docs/BRUSH-MASKS.md): 64 geometry points and 32 strokes across the photo, with visible in-drag remaining capacity and disclosed 2%-of-radius centreline construction. Long or complex strokes reject whole; gradients remain the broad-coverage alternative. Independent product acceptance/publication is pending. AI masks are not implemented.

## Tone-curve editing

Click inside the graph to add a point, then drag a handle to move it. The graph follows the gesture; the photograph updates and the edit saves when you release the pointer. Each drag is one undo step. Numeric inputs remain available for precise or keyboard editing. Endpoints stay anchored at input 0 and 1; interior points cannot cross their neighbors.

## Photo-first controls

Empty workspaces foreground **Open photos** with a local-copy explanation; Library also accepts file drops. In Develop, **Light** is open initially, while **Color**, **Levels** and **Curves** open only when needed. Color contains WB controls and the relative **Warmth** slider (the stored `temperature` setting is unchanged). **Merge** appears in Library Catalog for compatible selected originals, opens the existing HDR/focus/noise workflows with those sources, and supports keyboard navigation. **Lens corrections** opens the implemented profile selection and independent distortion/vignetting/TCA switches; unsupported calibrations are disabled. No unimplemented local-mask controls are shown. See [workspace guide](docs/WORKSPACE.md).

## Library workspace

**Add photos** stays available after the first import. **Remove selected** moves only the named Catalog selection—not another photo open in Develop—to [Recently removed](docs/RECENTLY-REMOVED.md), retaining saved edits and preserving external originals. Restore or separately confirm permanent deletion there; the lifetime receipt budget is explicit. Import results offer **Show imported photos** when filters or folder browsing hide additions. Advanced query controls live under **Filters**. [Duplicate-aware importing](docs/DUPLICATE-IMPORT.md) skips exact-byte matches by default; **Review duplicates → Import another copy** creates an independent copy without resetting existing edits. See [add/remove workflow and safety limits](docs/LIBRARY-PHOTO-MANAGEMENT.md).

Use **Library** for an adjustable thumbnail grid with 48 photographs per page. Saved-edit thumbnails load automatically for originals and stack results. Double-click or select **Open in Develop** to edit; workspace, browsing selection, thumbnail size, page and scroll survive navigation and reload. During stacking, **Hide progress** allows browsing and **Stack progress** restores the controls. See [Library guide](docs/LIBRARY.md). Search filenames across the entire catalog, sort by filename/capture/import date, and combine original/HDR/focus/noise and saved-edit filters. Query settings survive navigation and reload. Ctrl/Cmd-toggle, Shift-range and keyboard selection span result pages; counts and Clear selection are explicit. Merge is scoped to compatible selected originals, and Develop previous/next follows the filtered/sorted outing. Multi-selection resets to the remembered primary photograph on reload. Keeper/reject flags and optional stars are available in Catalog; see [culling controls, shortcuts and limits](docs/CULLING.md). Select exactly two Catalog photos and **Compare selected** for [linked side-by-side comparison](docs/COMPARISON.md), including full-resolution 1:1 detail and independent Before views. Comparison preserves Library position and does not copy edits. **Edit reuse** provides [selective copy/paste and named presets](docs/EDIT-REUSE.md) in Catalog and Develop, with separate exposure/WB/framing opt-in, explicit targets, per-photo Undo and guarded-save recovery. [Single/batch export](docs/BATCH-EXPORT.md) now prepares current/saved snapshots with verified resizing, per-photo outcomes, cancellation and direct image/ZIP downloads. Download what you need, then explicitly discard the retained result before preparing another; browser-controlled destination and temporary-result limits are shown. Albums remain an optional [planned issue](https://github.com/hsy3418/raw-studio/issues/25). Each feature now includes a [performance and UX review](docs/PERFORMANCE-UX.md), with measured tradeoffs rather than implied Mac performance.

## Preview navigation

The filmstrip opens by default, with automatically loaded saved-edit thumbnails and up to 24 imported images per page. Larger libraries have Previous/Next photos; keyboard arrows and Home/End select across pages. Imports reopen it if hidden. Select a card to return to that photo, or use **Delete selected** to move its app-managed record to Recently removed after confirmation. Use **Hide filmstrip** for more preview space.

Use **+ / −** to magnify the preview and drag the magnified photograph to pan. **Fit** recenters it and fits the entire image. Magnification is relative to Fit and uses the existing reduced-resolution preview—not full-resolution 1:1 inspection. Zooming does not change saved edits or export dimensions. Selecting another photo resets the view to Fit.

Use **100%** (or double-click a location in the photograph) for genuine [full-resolution inspection](docs/INSPECTION.md). One rendered output pixel maps to one CSS pixel at 100%, with magnification up to 400%. Drag or focus the detail viewport and use arrow keys to pan. Current edits, Before and framing use the same rendering as full-resolution PNG export. Fit returns to the reduced preview; view changes do not save edits. First entry may decode the whole original; subsequent pans use a single disposable decoded-source cache, not a growing per-photo cache.

## Tests

```bash
uv run pytest
npm --prefix frontend test -- --run
npm --prefix frontend run build
```

For browser integration tests, see [verification](docs/VERIFICATION.md).

### CI and optional macOS checks

Ordinary code pushes to `main` and PR updates run Linux CI on AWS CodeBuild.
macOS checks stay on GitHub-hosted runners but are **opt-in**, not automatic after merging:

- **Manual Mac check:** after this workflow is on the default branch, open **Actions → Tests → Run workflow**, choose the branch, and run it. Manual runs execute the existing macOS suite only, without repeating Linux. From the CLI: `gh workflow run ci.yml --ref main -R hsy3418/raw-studio`.
- **PR Mac check:** add the `macos` label. Adding it runs macOS without repeating Linux; subsequent PR code updates run both while the label remains. Remove the label to stop future automatic Mac runs on that PR. This does not cancel a Mac job already running.
- Before a release, explicitly run the Mac check on the intended release commit/ref and verify it passes. A skipped Mac check is not evidence of Mac compatibility.

Manual Mac runs have a separate concurrency group from automatic Linux runs. macOS jobs still consume GitHub-hosted usage; CodeBuild execution is billed by AWS. No AWS Mac fleet is required.

## Architecture and inspiration

[API contract](docs/API.md) · [Roadmap](docs/ROADMAP.md) · [Sample upload guide](test-data/cr2/README.md)

RapidRAW inspired the feature discussion and separation of UI from image processing. This is an independent implementation, not a fork; no RapidRAW code or assets are included. RapidRAW is AGPL-3.0; any future code reuse needs a deliberate licensing decision. Dependencies retain their own licenses. No license for this application's original code has been selected yet.
