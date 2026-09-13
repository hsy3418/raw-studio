# Verification — editor and interaction fixes

Executed on Linux ARM64 with Python 3.12.3, rawpy 0.27.1 / LibRaw 0.22.1, Node 26.8.2, and Chromium. This is functional verification, not a claim of Lightroom-equivalent rendering or Mac compatibility.

## Actual results

```text
uv run --frozen pytest -q
70 passed, 2 warnings in 32.56s

uv run --frozen ruff check backend
All checks passed!

npm --prefix frontend test -- --run
4 test files passed; 39 tests passed

npm --prefix frontend run build
TypeScript compilation and Vite production build passed

cd e2e && CI=1 npm test
8 passed (28.7s)
```

The final browser run started a fresh local service automatically and served the production build, not the Vite development server. It tested real HTTP APIs and Chromium; no fetch mocks were used in the browser suite. Frontend unit/component tests use explicit fetch mocks.

GitHub Actions runs backend tests, frontend tests/build, and Chromium integration tests on pushes and pull requests. Consult the repository Actions tab for the current remote run status; the above results are local execution results.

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

## Remaining limits

- MacBook installation, Safari, visual/color accuracy and monitor profiles are not yet verified.
- No representative performance benchmark on the user's hardware.
- No validation of sRAW/mRAW or additional camera bodies.
- CPU processing, a process-local memory lock, and a single server worker. Large images still need substantial RAM.
- Preview histogram is display-referred, not a raw sensor histogram.
- Temperature/tint are relative RGB adjustments, not calibrated Kelvin white balance.
- 8-bit sRGB exports only; no advanced highlight reconstruction, crop, individual RGB curves, or stacking.
- HDR, focus stacking, noise reduction and astrophotography remain roadmap items.
- Two pytest warnings are upstream Starlette/HTTPX/AnyIO test-client deprecations.
