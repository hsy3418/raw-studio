# Full-resolution inspection

Use **100%** in Develop to inspect actual full-resolution rendered pixels rather than enlarge the reduced preview. **Fit image** returns to the fast preview. The view is temporary: it does not save a crop or change your photograph.

- **100%** means one rendered output pixel per **CSS pixel**. On a device-pixel-ratio-2 display this spans two physical device pixels per axis. It is not physical-panel-pixel mapping.
- Drag the detail viewport or focus it and use the arrow keys to pan. Zoom in/out magnifies detail up to 400%; the inspected source location remains anchored, subject to image-edge clamping.
- **Before** shows the unedited upright original's default decode, or the default rendering of the HDR/focus/noise master. Frame changes map the inspected point through the shared geometry; Before is not sensor-mosaic inspection or recovery of clipped RAW values.
- Detail includes current in-memory edits even before autosave finishes. It uses the same 8-bit sRGB rendering as PNG export, including interpolation when straightened.
- Loading or changed requests remove the outdated region. **Retry detail** is available after errors or bounded retries for a busy service. Returning to Fit or leaving Develop cancels pending frontend work; native RAW decode can finish after cancellation because LibRaw is not preemptible.
- Double-clicking the preview anchors the subject actually displayed, including while an updated Before/Edited preview is still loading. Clicking the detail surface also gives it keyboard focus for arrow-key panning.
- Switching photos resets to Fit. Conflicting processing and modal operations disable detail entry; Library browsing and job status remain available.

## Resource limits

The service returns only the requested output rectangle, no larger than 1024×1024 pixels, sampled in tiles no larger than 256×256. It does not render an entire edited output just to slice a viewport. The browser coalesces updates and keeps one active detail fetch, not an unbounded tile cache.

Original RAW decoding itself can require the whole image. A disposable float32 decoded-source cache lives under `.inspection-cache/`. It retains at most two original sources for comparison, with only one active mapping; both disk payloads and staging share the existing 50-million-pixel × three float32 channel budget. A pair that does not fit causes eviction rather than raising that bound. It never grows with the library. Existing derived masters are mapped read-only instead of duplicated. Cache failure falls back to decoding and never changes originals or saved edits.

This distinction matters: bounded **region rendering** does not mean native decode has constant memory or that first entry is instant. Target-Mac latency/memory validation remains open in #30.

## Scope and evidence

The API and shared geometry are defined in [INSPECTION-CONTRACT.md](INSPECTION-CONTRACT.md); execution evidence is recorded in [VERIFICATION.md](VERIFICATION.md). Synthetic checker/noise/halo/star patterns test numerical fidelity, not real astrophotography support. The supplied Canon CR2 exercises the actual camera decode path, not universal camera-mode coverage. This is not calibrated monitor color validation or Safari/Mac performance evidence.

[Linked side-by-side comparison](COMPARISON.md) (#29) reuses this full-resolution region API with one bounded scheduler across both panes. Lens correction, single-frame denoising/sharpening, and astrophotography alignment are not implied by this viewer. The wider render/export quality gate (#31) remains open.
