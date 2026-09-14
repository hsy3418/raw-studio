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

## 0.3 — Focus stacking (implemented; real-bracket quality validation pending)
- 2–12 originals, manual reference selection, bounded translation/uniform-scale alignment for modest focus breathing. No rotation/perspective support.
- Multiscale local detail selection with smoothed masks, editable float32 linear-sRGB master, progress/cancellation and reload recovery.
- Numerical, API and production-browser tests use synthetic focus brackets. Real macro sets with foreground occlusion, low texture and misalignment still need validation.
- Halos/motion/noise remain limitations; correction masks and depth maps are not implemented. See [focus guide](FOCUS.md).

## 0.4 — Noise reduction (implemented; real-burst quality validation pending)
- 2–12 repeated originals, exposure consistency checks, bounded translation/uniform-scale registration and common-overlap cropping.
- Tiled reference-gated temporal mean; motion/outlier rejection retains reference objects instead of averaging them away. Protected areas retain reference noise; no perfect-deghosting guarantee.
- Editable float32 linear-sRGB master, TIFF/JPEG/PNG downloads, progress/cancellation/reload recovery and shared stacking admission.
- Synthetic numerical tests measure noise reduction/detail retention; real production-browser processing verifies import, merge, edits, reload and downloads. Real matched camera bursts remain needed. See [noise guide](NOISE.md).

## Library workspace — implemented (issue #1)
- Dedicated Library/Develop navigation, 48-card pages, adjustable thumbnail size and automatic saved-edit thumbnails.
- Persistent browsing selection/page/size/scroll, keyboard opening/navigation and narrow-viewport support.
- Browsing remains available during stacking; progress can be hidden/reopened and unsafe mutations stay guarded.
- Synthetic 2,000-image catalog benchmark verifies bounded grid/thumbnail traffic. The catalog API still loads all metadata; Mac performance is unverified. See [Library guide](LIBRARY.md).
- Search/sort/filter (#2) implemented: full-catalog literal filename search, capture/import/filename sorting, combined kind and saved-edit filters, accurate counts and durable query state. Capture EXIF is persisted for new imports; legacy/missing dates fall back to import time. No server-side catalog pagination or metadata backfill.
- Next: [multi-selection/stack launch #3](https://github.com/hsy3418/raw-studio/issues/3). Full prioritized backlog: [feature tracker #25](https://github.com/hsy3418/raw-studio/issues/25).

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

Every stacking mode remains in scope; HDR, focus and noise reduction are implemented stacking modes. No fake stacking buttons or claims of working RAW support based only on a JPEG demo. Benchmark with the user's Mac chip/RAM before claiming the app is lightweight.
