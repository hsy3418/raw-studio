# Product scope and milestones

## 0.1 — Browser RAW editor foundation (current implementation)
- Browser UI with local-only Python/native LibRaw service.
- Canon EOS 5D Mark III CR2 target; explicitly validate actual user's CR2 and camera modes, not only synthetic JPEGs.
- Preview, real RGB/luminance histogram, clipping indication.
- Exposure, contrast, relative warmth/tint, saturation, levels/gamma, master tone curve.
- Before/after, reset, undo/redo, durable edits, original-preserving export.
- Deliberate limits: no calibrated Kelvin control, per-channel curves, crop, color-managed HDR display, 16-bit export, GPU engine, or Lightroom-equivalent highlight reconstruction yet.

## 0.2 — HDR stacking (implemented; real-bracket quality validation pending)
- Select 2–7 originals with complete exposure metadata or explicit EVs.
- Integer translation alignment, common-overlap cropping, reference-frame selection and optional heuristic deghosting. No rotation/perspective alignment or deghost mask preview.
- Exposure-weighted linear merge; persistent float32 linear-sRGB TIFF master and nondestructive global Reinhard tone mapping.
- Progress, cooperative cancellation, bounded job history/concurrency, disk-backed intermediates and tiled merge.
- Synthetic numerical, API and production-browser verification. Real tripod, moving-subject and handheld CR2 brackets are still needed.
- See [HDR guide](HDR.md) and [verification](VERIFICATION.md).

## 0.3 — Focus stacking
- Alignment and focus-breathing compensation, sharpness selection and edge-aware blending.
- Preview and inspect halos/occlusions; manual reference selection and future correction masks.
- Test: macro set with foreground occlusion, flat low-texture surfaces, misalignment.

## 0.4 — Noise reduction
- Same-scene exposure consistency checks, alignment, mean/robust rejection methods.
- Handle movement separately from static content; never silently blur away moving subjects.
- Test repeated static exposures with a known reference; measure noise and detail retention.

## 0.5 — Astrophotography
- Star detection/alignment and outlier rejection distinct from ordinary scene registration.
- Treat foreground/star motion separately; tracked/untracked workflows explicitly identified.
- Optional dark, flat, bias calibration with capture compatibility checks.
- Test hot pixels, trails, field rotation and drift; preview star shapes at 100%.

## Later
- Tauri Mac packaging only after the browser workflow is useful.
- GPU preview acceleration and tiled high-bit-depth processing based on measured bottlenecks.
- Lens corrections, crop/straighten, channel curves, rating/batch-edit workflows.
- Browser-only WASM edition is a separate portability project, not the current architecture.

Every stacking mode remains in scope; HDR is the first implemented stacking mode. No fake stacking buttons or claims of working RAW support based only on a JPEG demo. Benchmark with the user's Mac chip/RAM before claiming the app is lightweight.
