# White balance and tonal essentials — #10

## Scope and honesty

A neutral-patch correction on the existing **upright, camera-decoded linear sRGB** original (or linear sRGB stack master), not raw sensor mosaics, calibrated Kelvin, or a replacement camera profile. LibRaw's existing camera-WB decode remains the base; missing/invalid camera-WB metadata falls back to LibRaw's decode behavior. JPEG/PNG use their ICC-converted/assumed-sRGB base. Do not claim that an arbitrary colored object is neutral: the user chooses a known neutral patch.

**Reset white balance** restores channel gains to unity, returning RAW to its as-decoded camera/as-shot baseline where available. It does not reset creative Temperature/Tint, exposure, framing or other settings. Describe camera fallback honestly. Global Reset edits resets everything; Before uses kind-specific defaults as before.

## Persisted Adjustments additions

- `white_balance_red`: finite strict numeric float 0.25..4, default 1; green gain is fixed at 1.
- `white_balance_blue`: finite strict numeric float 0.25..4, default 1.
- `highlights`: finite float -100..100, default 0.
- `shadows`: finite float -100..100, default 0.

Legacy records hydrate defaults without disk rewrites. New edits remain undoable and independently persisted per photograph. Existing older binaries cannot read newly serialized fields; document backup/downgrade incompatibility. All zero/unity defaults must retain existing render pixels.

## Rendering order

Frame sampling in linear RGB → linear channel gains [red,1,blue] → exposure → optional HDR Reinhard → sRGB transfer → highlights/shadows → black/white levels and gamma → contrast → creative relative Temperature/Tint → saturation → master curve → display/export clipping.

For pointwise highlights/shadows, compute display luminance Y with Rec.709/sRGB coefficients; t=clip(Y,0,1). Multiply display RGB by:

`1 + 0.8*(shadows/100)*(1-t)^2 + 0.8*(highlights/100)*t*(1-t)`.

The luminance mapping is monotone across all allowed controls, leaves black/white endpoints unchanged, is tile-independent and never invents data beyond decoder clipping. These are tonal adjustments, **not sensor highlight reconstruction**. The histogram still measures the actual display-sRGB preview. Preserve region/export exact PNG equality and declared JPEG/downsample tolerances.

## Neutral-patch API

POST `/api/images/{uuid}/white-balance` body `{frame:Frame,x:number,y:number}`. x/y are normalized coordinates in the current framed output, finite strict numeric values in [0,1). Unknown fields rejected. This endpoint samples, it does not save edits.

Use the genuine decoded source or read-only stack master through the existing inspection cache. Reuse the inspection's single nonblocking native admission, dedicated limiter and cancellation-safe lifetime. Return 409 during conflicting work; never run a second heavy decode. Check decoded dimensions against catalog dimensions, and preserve originals/master bytes. All responses/errors no-store without changing thumbnail caching.

At floor(x*output_width),floor(y*output_height), take a clipped 9×9 output-pixel neighborhood (radius 4) via shared FrameRenderer raw linear sampling, before white balance/exposure/tone edits. It must contain at least 9 pixels. Reject with useful 422 if any channel is nonfinite, <=0.003 or >=0.98, if any channel's standard deviation exceeds 20% of its mean (textured/nonuniform patch), or required gains fall outside [0.25,4]. This conservative rendered-linear threshold is not raw sensor clipping detection and may reject bright HDR patches. It does not establish that a smooth colored object is neutral.

Response: `{white_balance_red:number,white_balance_blue:number,sample_rgb:[number,number,number],sample_count:int,basis:"decoded-linear-srgb"}`. Gains are meanGreen/meanRed and meanGreen/meanBlue, computed from the original/master base, **not multiplied into current correction**; repeated picking of the same patch is idempotent. Gains operate in linear sRGB after camera decoding, not calibrated camera-channel gains.

## UI contract

Add **Highlights** and **Shadows** sliders/numeric fields to Light. Add a White balance section with:
- Button **Pick white balance**.
- Button **Reset white balance**; reset only the two gains.
- Display correction gains plus clear decoded-linear/not-Kelvin and reset-baseline explanation; retain explicit relative creative Temperature/Tint labels.

Pick opens a native dialog named **Pick white balance** showing a fresh framed **base** preview generated using default tonal/color controls plus the current Frame (same kind-specific HDR tone mapping). The displayed preview is for locating the patch; the API samples the underlying linear source, not JPEG/display RGB. Expose `data-testid="white-balance-preview"` on the fitted image and map actual image bounds to normalized coordinates; no clicks on letterbox margins. Disable picking until that exact preview has loaded. Numeric accessible **Sample X (%)** and **Sample Y (%)** plus **Sample neutral patch** provide an equivalent keyboard workflow. Coordinate ranges 0..99.99.

A successful sample applies both gains as one `editor.change`/undo entry and closes the dialog. Rejection leaves the dialog open with useful error and retry via a new patch. Close/Cancel abort/ignore outstanding UI work; no stale result may modify another photo or a closed dialog. While sampling, disable duplicate submission but allow Cancel. The dialog locks other editor controls; Before/busy/loading disables entry. Existing full-detail inspection returns to Fit on modal entry as designed.

## Required tests

Backend: default/legacy behavior and validation; neutral color cast correction; unsuitable/dark/clipped/textured samples; original and derived bases; crop/rotation/flip/straighten coordinate mapping; no cumulative correction; read-only/source hashes; admission/cancellation/headers; sample and edited export with actual Canon CR2, without asserting arbitrary scene colors are a calibrated neutral target. Tone gradient monotonicity, endpoint behavior, intended shadow/highlight selectivity, tiled/full/detail/export parity and persistence.

Frontend: controls, default hydration, one-step undo, reset isolation, failure/cancel/stale guards, real pointer and keyboard sample mapping, inaccessible-margin rejection, view reload and library saved-edits semantics. Production browser: real cast-neutral PNG pointer picker + export-pixel neutral check, rejected patch, numeric workflow, undo/reset/reload, highlights/shadows, framing/rotation and existing inspection/Library regressions. Full suites and production build, real RAW pipeline and independent review before delivery. Parent owns E2E/docs; frontend worker owns frontend; backend worker owns backend. No production build until parent releases RED-test hold.
