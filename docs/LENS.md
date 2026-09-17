# Lens corrections

In Develop, open **Lens corrections**, select a **Lens profile**, then enable the desired corrections. The detected lens is a suggestion, not an automatic edit. Selecting a profile never enables an operation that was off. Changing profiles preserves supported enabled operations, turns off incompatible ones, and explains what was cleared. Corrections remain off on imports because rendered photographs may already be corrected.

- **Distortion** remaps calibrated geometric distortion.
- **Vignetting** applies calibrated linear-light brightness gains, before resampling. It can amplify noise and clip highlights; it cannot recover missing signal.
- **Color fringing (TCA)** remaps lateral red/blue channel displacement. This is not arbitrary purple-fringe removal.
- **Reset lens** restores only lens settings, retaining Frame and light/color edits. Lens edits participate in undo/redo and local autosave.

## Initial support, not universal coverage

The initial camera gate is **Canon EOS 5D Mark III**, with verified **EXIF orientation 1** and focal-length metadata. Other camera models, absent/unverified orientation, and derived HDR/focus/noise masters are explicitly unsupported for lens correction; ordinary editing remains available. User-applied Frame rotations/flips are supported after lens correction. Supporting portrait EXIF axes requires separate optical-coordinate verification, not simply removing the gate.

The local database lists compatible rectilinear profiles at the capture focal length. Missing lens identity or an ambiguous match does not select a profile: choose manually only if you know the actual lens. Calibration availability is independent for each operation and capture; an unchecked disabled operation means calibration is unavailable, not that correction is unnecessary. Vignetting also requires aperture metadata. Unknown saved profile IDs remain visible so they can be reset rather than silently replaced. Enabled missing/unsupported profiles produce an explicit error in save, preview, thumbnail, export and sampling paths.

**Exercised real file:** `1P5A4470.CR2`, Canon EOS 5D Mark III, EF17–40mm f/4L USM at 29 mm and f/4. Its bundled profile has **distortion only**; TCA and vignetting remain disabled. Numerical and generated-image tests exercise all three operations with the Canon EF24–105mm f/4L IS USM profile. Those generated pixels are not real photographs or optical-quality evidence for that lens.

The engine uses an explicit **1000 m infinity approximation** for calibration distance, not captured focus distance. Near-focus vignetting accuracy is unverified. Broader lens coverage, real TCA/vignetting photographs, independent optical-quality comparison, and target-Mac performance/installation remain open gates under #16/#30/#31.

## Rendering, resources and storage

Corrections use pinned `lensfunpy 1.18.0` and its bundled-only database without network lookup or mutable host profiles. Persisted IDs identify the pinned database generation. See [third-party licensing and packaging requirements](THIRD-PARTY-LENS.md).

Order: decoded linear sRGB → lens vignetting → distortion/TCA resampling → Frame → existing WB/light/color processing → output. Canvas dimensions are unchanged by lens correction. Sampling extends edge pixels; **there is no automatic zoom or crop**. Use Frame to trim visible edges. Preview and thumbnail use the reduced decoded source and its corresponding field of view; full-resolution inspection and export use original-resolution data. JPEG/downsampling differences are not lossless equality. Detail regions and full-resolution PNG export share the same globally anchored sampling grid.

Correction maps are generated in at most 128×128 tiles with an eight-tile corrected-pixel cache per renderer. The existing Frame output tile limit is 256×256. Detail does not allocate a whole corrected source or native map. Initial native RAW decode can still require whole-image memory and is budgeted separately by the existing source cache; export still allocates its output image.

Source bytes and immutable preview caches are unchanged. White-balance locating and neutral sampling follow current lens/Frame edits while excluding creative WB gains. Stacking consumes original inputs, not these lens edits. Before disables lens edits. Existing records without lens state hydrate off; legacy capture metadata is read lazily without rewriting records. Do not downgrade an edited library to versions that reject the new lens field; keep backups of originals and edit metadata.

See [API/rendering contract](LENS-CONTRACT.md) and [verification evidence](VERIFICATION.md). Linux tests and mathematical parity do not establish Lightroom-equivalent optics, print readiness or Mac performance.
