# Noise-reduction stacking

Combine 2–12 repeated photographs into a new editable image with less random noise in static areas. Keep exposure AND focus fixed. This is not HDR, focus stacking or star-field stacking. Original files and source edits stay untouched.

## Use

1. Capture a short burst of a static scene from a tripod, using the same camera, resolution, orientation, shutter speed, aperture, ISO, focus and white balance. Avoid clipping. A high-ISO burst is useful for testing noise reduction.
2. Import the original sequence. In **Library → Catalog**, select 2–12 originals, then open **Merge → Noise stack**. Sources and the primary reference are preselected; derived results are not valid inputs.
3. Choose a reference frame with the subject position you want to retain. Motion-protected regions keep reference pixels and therefore retain reference noise.
4. Enable alignment for small camera shifts. Alignment is bounded; it does not support arbitrary handheld rotation, perspective or moving stars. Disable it only for already registered frames. An alignment rejection can mean insufficient texture/confidence, not necessarily different scenes.
5. Choose **Stack noise**. Progress and cooperative cancellation remain available after browser reload. A native decoding/alignment step may need to finish before cancellation takes effect. Server restarts lose active job status, but completed images remain in the library.
6. The NOISE result is selected automatically. Edit it with the ordinary exposure/color/levels/curve controls and export JPEG/PNG. **Download noise master** saves the unedited float32 linear-sRGB TIFF: not display-ready, with no current edits baked in.

Only one HDR, focus or noise job can run at once. Keep a single local server worker. Never expose this unauthenticated service publicly.

## Processing and tradeoffs

The stack uses stable linear-light decoding, common reference RAW white balance when available, bounded alignment/common-overlap cropping, and temporal combination. It does not normalize bracket exposures or apply HDR tone mapping. Input edits are ignored so every source uses the same processing basis.

Motion protection favors the reference in detected changing regions rather than averaging away a subject that appears only in that frame. This is a heuristic, not guaranteed deghosting. Protected regions retain their original noise; subtle movement, low signal, texture and imperfect alignment may still produce artifacts. Inspect edges and moving subjects before relying on a result.

Alignment uses SIFT/RANSAC matches followed by a constrained uniform-scale/translation fit: scale 0.95–1.05, center shifts limited to both 5% per dimension and 128 pixels, and at least 80% common area. No rotation/perspective support. Capture metadata differences above 0.05 stops or consistent pixel brightness differences above 0.20 stops are rejected. Missing metadata, clipped/dark regions and nonuniform lighting changes cannot prove identical exposure.

Large stacks use disk-backed intermediates and bounded tiles, with a 50-million-pixel limit, 16,384-pixel edge limit, temporary-storage budget and available-disk checks. They still need memory for native RAW decoding and sufficient temporary disk space; frame count alone does not guarantee a stack fits the resource budget. Cancellation/failure must leave no partial library result.

## Validation status

Numerical tests measure noise reduction against known clean images, retained fine detail, reference-only and nonreference motion, tile-seam invariance and bounded reads. Native synthetic DNG tests verify stable RAW normalization. Production Chromium verifies actual local processing, edits/reload, TIFF/JPEG downloads, cancellation after reload and alignment failure. The existing real single-file Canon CR2 regression also passes. These checks do not establish real-camera burst quality. See [implementation contract](NOISE-CONTRACT.md).

**Matched real-camera burst quality, MacBook performance and Safari remain unverified.** Upload a small original sequence to [test-data/cr2/noise](../test-data/cr2/noise/) for camera-specific testing. See [verification](VERIFICATION.md) for completed checks.
