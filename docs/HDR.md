# HDR merge guide

## Update and run

Stop the local server (Ctrl-C), then from your existing checkout:

```bash
git pull --ff-only
uv sync --locked
npm --prefix frontend ci
npm --prefix frontend run build
uv run uvicorn raw_studio.app:app --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. Keep a single server worker and loopback binding.

## Make an HDR photograph

1. Import 2–7 bracketed originals of the same scene. Use a tripod where possible; keep aperture, ISO and white balance fixed and vary shutter speed. Frames must have matching oriented dimensions.
2. In **Library → Catalog**, select the frames with Ctrl/Cmd-toggle or Shift-range, then choose **Merge → HDR merge** and check their exposure EVs. Complete capture metadata prefills EVs. Otherwise enter all EVs manually. A shorter exposure has a lower value: for actual two-stop brackets, use `-2, 0, +2`. These are relative capture exposures, not exposure-correction slider values. Absolute metadata values can differ from familiar camera EV notation; only their differences matter.
3. Choose a reference frame (usually the middle exposure). Keep **Align frames** on for small shifts, or turn it off for already registered frames. Optionally select **Reference frame** deghosting for moving content.
4. Click **Merge HDR**. Progress is shown; **Cancel HDR merge** requests cooperative cancellation. Cancellation can wait for a native decode/alignment operation to finish.
5. The completed HDR is selected automatically. Close the dialog and adjust **HDR tone mapping**, **HDR white point**, exposure and the existing editing controls. Edits save separately and support undo/redo.
6. Use **Export** for a display-ready, edited full-resolution JPEG/PNG. **Download HDR master** saves the unedited float32 linear-sRGB TIFF, retaining radiance above 1. The master is not a display-ready sRGB image and does not bake current edits; use HDR-aware software to interpret it.

Sources and source edits are preserved. Merged results retain source IDs, supplied EVs, alignment/crop and warnings in their metadata. A source's prior edits are deliberately ignored during merging.

## Capabilities and limits

- Exposure-aware, per-channel weighted linear merge, not 8-bit exposure fusion. Short exposures recover usable highlights; long exposures contribute usable shadows. Detail clipped in every exposure cannot be reconstructed.
- RAW brackets use common reference camera white balance when available and disable per-frame auto-brightening. RAW decoding currently produces 16-bit linear sRGB before float conversion, so this is not an unbounded sensor-domain pipeline.
- Rendered JPEG/PNG inputs are accepted, but baked camera tone curves/compression may make them unsuitable for accurate radiometric merging. Prefer actual RAW brackets; avoid mixing cameras or RAW/rendered frames.
- Alignment estimates integer translation at reduced resolution. It does not correct rotation, perspective, lens distortion or focus breathing. Shifts are limited to 10% of each edge and 256 pixels; at least 80% shared area is required. Low-texture or incompatible frames can be rejected. The result is cropped to common overlap.
- Reference deghosting detects disagreement using a fixed heuristic, not motion reconstruction. It cannot reliably resolve moving highlights/shadows where the reference is clipped or too dark. No local masks or deghost preview are provided.
- Tone mapping is global extended Reinhard, not local contrast/HDR-display output. JPEG/PNG exports remain 8-bit sRGB. The separate TIFF master is float32 scene-linear data.
- One active HDR job per server process, up to 50 million pixels per image, 6 GiB estimated work budget, and 20 GiB HDR-master library budget. The app also checks available disk. Disk-backed frames and tiled arithmetic avoid holding every decoded frame in RAM; individual native decoding and preview creation still use substantial memory.
- Jobs are process-local, with at most 64 retained statuses. A browser refresh can resume a known job while the same server is running; a server restart loses job status and unfinished work. Completed masters and edits persist. Startup removes orphaned HDR work directories.
- Synthetic numerical/API/browser tests pass; there is no matched real CR2 bracket set in the repository yet. Single-file CR2 decoding is tested, not real-bracket color/ghosting quality. MacBook/Safari HDR behavior and target-hardware performance remain unverified.

Upload matching CR2 brackets to `test-data/cr2/hdr/` for real-photo validation. See [verification](VERIFICATION.md) for executed checks.
