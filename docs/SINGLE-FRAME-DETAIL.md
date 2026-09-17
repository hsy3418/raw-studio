# Single-photo noise reduction and sharpening

In Develop, open **Noise & sharpening**. Start at **100%** to judge noise and fine detail, then adjust:

- **Luminance noise reduction** softens small brightness variations while limiting smoothing across strong edges.
- **Color noise reduction** reduces small color variations with a luminance guide. It does not intentionally sharpen color channels.
- **Sharpening** boosts small luminance edge differences with a noise threshold and bounded correction. It cannot reconstruct lost detail.

All three controls run independently from 0–100, default off. There are numeric fields and keyboard-accessible sliders. **Reset detail** restores only these values; Frame, lens, light/color and WB edits remain. Changes support undo/redo and local autosave. **Before** ignores the filters. A failed save remains visible; exporting still uses current in-memory edits rather than silently exporting old settings.

This is **single-image spatial processing**, not temporal noise stacking or AI denoising. It is usable when only one street/low-light exposure exists; moving people do not require a stack. It is not an ISO-calibrated sensor model. Increase values cautiously: strong denoising can erase texture and sharpening can exaggerate noise/artifacts. There is no universally correct preset.

## Fit versus full resolution

Fit previews and thumbnails use the existing reduced decoded source. Downsampling already changes noise/texture, and filter radii are measured in pixels of the current rendered image. Fit follows the same settings and field of view but is an **approximation**, not proof of full-resolution sharpness. Use 100%/Before and the actual export to judge the result. No full-original decode is triggered for every preview slider update.

Full-resolution detail and PNG export use identical filtering neighborhoods and exact output coordinates, including Frame and supported lens corrections. Lens → Frame → detail filters → existing WB/exposure/tone/output is the declared order. WB neutral sampling deliberately excludes these filters and creative gains; its locating preview retains lens/Frame only. Frame locating preview retains current detail settings. Original/HDR/focus/noise images can be edited, but stacking workers still consume immutable source/master data, never these edits.

## Algorithm and resource bounds

Implementation: NumPy finite-support filtering, no new dependency, remote service or model download.

1. Compress decoded linear RGB with `asinh(4*RGB)/asinh(4)`, retaining finite negative and HDR values without clipping to 0–1. Compute Rec.709-weighted Y in this compressed space, with chroma `C = RGB − Y`.
2. Luminance bilateral filtering: ordered 5×5 kernel, spatial sigma 1.2 rendered pixels, range sigma 0.045. Blend by luminance strength/100.
3. Chroma bilateral filtering: same spatial kernel, chroma-distance sigma 0.065, original-luminance guide sigma 0.045. Blend independently by color strength/100.
4. Sharpen filtered Y using a 3×3 binomial blur. Residual deadband 0.003, correction cap 0.025, strength/100, constrained to local pre-sharpen 3×3 Y extrema. Chroma is not sharpened. Invert the compression.

Arithmetic is float64 for stable reconstruction and tile equality. Invalid source components contribute zero when filtering is enabled. All-zero settings bypass filtering exactly, preserving legacy pixels and avoiding extra rounding/resampling.

The maximum combined neighborhood radius is **3 pixels**. Output tiles are at most256×256 and sampled neighborhoods at most262×262, with sufficient halos and replication only at true output edges. Detail does not materialize a full filtered image. Native initial RAW decode and export output allocations remain separate costs; these bounds do not claim constant-memory RAW decoding.

## Verification and honest limits

Tests separately measure noise error, edges, texture, color drift and sharpening response against seeded generated truth. They also check tiny/HDR/negative/nonfinite data, zero identity, exact tile/adjacent-region/export equality, lens+Frame combinations, cache invalidation, source preservation and stacking independence. Browser checks cover numeric/keyboard controls, all three operations, save/reload/reset/undo, Before, failed-save export and 1440/390px layouts. See [verification evidence](VERIFICATION.md) for measured fixture results and actual Canon pipeline checks.

The supplied `1P5A4470.CR2` establishes that the Canon pipeline works and preserves originals—not that these defaults produce the best low-light street or skin detail. Real high-ISO skin, fine hair/fabric, foliage, color speckling and halo comparisons still need representative camera samples and photographer review. Target-Mac/Safari performance and broader RAW-mode/color quality remain unverified. This is not Lightroom-equivalent denoise, print-readiness or recovered-detail evidence.

Edits are stored separately with legacy zero defaults. Back up originals and metadata before downgrading to a version that does not understand the new `detail` field. [Public state/rendering contract](SINGLE-FRAME-DETAIL-CONTRACT.md).
