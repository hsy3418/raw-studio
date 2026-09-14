# RAW Studio

A local-first browser photo editor for Canon EOS 5D Mark III CR2 files. Early development, not a Lightroom replacement.

**This repository is private.** Imported photos remain on the computer running the app. GitHub stores only source code and the sample photos you deliberately upload to `test-data/cr2/`. No cloud image processing, AI service, account, or telemetry is needed.

## First milestone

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

Use a **single server worker**; the image-processing memory lock is process-local.

The program is currently exercised on Linux, including your original CR2, not yet on your MacBook. Apple Silicon/Intel installation, Safari, and visual/color accuracy still need verification. Do not expose this unauthenticated prototype on a public IP or bind it to `0.0.0.0`.

Development UI: keep the API command running in one terminal; run `npm --prefix frontend run dev` in another, then open http://127.0.0.1:5173.

## Upload your test CR2 files

Open [test-data/cr2](https://github.com/hsy3418/raw-studio/tree/main/test-data/cr2) and read its upload guide. Start with one `.CR2` in `single/`; then add matching sequences to `hdr/`, `focus/`, `noise/`, and `astro/`.

**Do not convert RAW files to JPEG.** GitHub's browser upload limit is 25 MiB per file; larger CR2 files (under 100 MiB) can be committed with Git/GitHub Desktop. Keep the initial fixture set small. These are real private photographs in Git history; delete/rewrite history if later needing complete removal. Never upload photos you do not have permission to store here.

## Storage and privacy

- `.local-data/` holds this app's imported copies, previews, metadata and edit settings. Ignored by Git; back it up separately if wanted.
- `RAW_STUDIO_DATA_DIR` overrides that storage directory.
- Your input files are not modified. Deleting an image in the app removes its app-managed copy and edits, not the file you originally picked.
- Downloaded exports intentionally omit source EXIF/GPS. The stored original still contains its original metadata.
- The histogram describes the rendered preview, not untouched sensor samples.
- Relative warmth/tint are not a calibrated Kelvin RAW white-balance control.
- Preview processing is CPU-based in this initial version, not GPU-accelerated. Large CR2 decoding/exports can take time and consume significant memory.
- Save original CR2 files independently. This prototype is not an archival catalog.

## Tone-curve editing

Click inside the graph to add a point, then drag a handle to move it. The graph follows the gesture; the photograph updates and the edit saves when you release the pointer. Each drag is one undo step. Numeric inputs remain available for precise or keyboard editing. Endpoints stay anchored at input 0 and 1; interior points cannot cross their neighbors.

## Library workspace

Use **Library** for an adjustable thumbnail grid with 48 photographs per page. Saved-edit thumbnails load automatically for originals and stack results. Double-click or select **Open in Develop** to edit; workspace, browsing selection, thumbnail size, page and scroll survive navigation and reload. During stacking, **Hide progress** allows browsing and **Stack progress** restores the controls. See [Library guide](docs/LIBRARY.md). Search filenames across the entire catalog, sort by filename/capture/import date, and combine original/HDR/focus/noise and saved-edit filters. Query settings survive navigation and reload. Ratings, albums and multi-selection remain separate [planned issues](https://github.com/hsy3418/raw-studio/issues/25).

## Preview navigation

The filmstrip opens by default and lists all imported images. Imports reopen it if hidden. Select a card to return to that photo, or use **Delete selected** to remove only its app-managed copy after confirmation. Use **Hide filmstrip** for more preview space.

Use **+ / −** to magnify the preview and drag the magnified photograph to pan. **Fit** recenters it and fits the entire image. Magnification is relative to Fit and uses the existing reduced-resolution preview—not full-resolution 1:1 inspection. Zooming does not change saved edits or export dimensions. Selecting another photo resets the view to Fit.

## Tests

```bash
uv run pytest
npm --prefix frontend test -- --run
npm --prefix frontend run build
```

For browser integration tests, see [verification](docs/VERIFICATION.md).

## Architecture and inspiration

[API contract](docs/API.md) · [Roadmap](docs/ROADMAP.md) · [Sample upload guide](test-data/cr2/README.md)

RapidRAW inspired the feature discussion and separation of UI from image processing. This is an independent implementation, not a fork; no RapidRAW code or assets are included. RapidRAW is AGPL-3.0; any future code reuse needs a deliberate licensing decision. Dependencies retain their own licenses. No license for this application's original code has been selected yet.
