# Noise-reduction stacking contract

Combine 2–12 repeated originals of the same static scene with identical exposure, focus, camera and WB. This is neither HDR nor focus stacking. Originals and source edits stay untouched. Matched real-camera burst quality and Mac performance remain unverified without fixtures.

## API and storage

- POST `/api/noise/jobs` requires `{image_ids: string[], reference_id: string, align: boolean}`. Unique UUIDs, 2–12 original records, reference a member, matching oriented dimensions, explicit resource limits. Same public job shape and lifecycle as focus: `{id,status,progress,stage,result_id,error}`, GET `/api/noise/jobs/{id}`, POST `/api/noise/jobs/{id}/cancel`.
- All three stacking modes share prompt exclusive admission (409 on concurrent submission), source-deletion protection, responsive lock-independent status/cancel, cooperative cancellation and cleanup. Resume known job IDs across browser reload, not backend restart.
- Result ImageRecord `kind:"noise"`, filename `.noise.tif`, `is_raw:false`, default ordinary adjustments, `noise` provenance: source IDs/reference/align, algorithm string, alignment method/transforms/crop, warnings. GET `/api/images/{id}/noise-master` returns unedited float32 linear-sRGB TIFF (not display-ready). Standard preview/edit/reload/JPEG/PNG export/delete must work.

## Algorithm acceptance

- Stable scene-linear decoding (shared reference RAW WB when available, frame-independent RAW normalization using existing stable decode option). No EV division, HDR mapping or focus-region selection. Warn about incomplete/inconsistent capture metadata, mixed RAW/rendered sources and limits; reject incompatible exposure when quantitatively detectable rather than silently averaging brackets.
- Use bounded translation/scale registration already tested by focus where appropriate; preserve common valid crop, reject insufficient confidence, no rotation/perspective claim. Alignment off only for already registered images.
- Implement tiled, bounded-memory robust temporal averaging with explicit reference-preserving motion protection. Statistically reduce independent noise in static regions and retain detail without spatially blurring the output. Detect coherent moving/outlier regions and prefer reference there to limit ghosts, including when a reference-only object is absent in most frames. Document tradeoff: protected areas retain reference noise; motion, registration, fine textures and low-signal content may still leave artifacts. No promise of perfect deghosting.
- Numerical tests must measure noise/error reduction against clean synthetic truth, detail preservation, reference-only and nonreference moving objects, flat colors, finite samples, invalid inputs, frame permutation/reference behavior, tile seams, cancellation, alignment shifts and rejection. Numerical/RAW fixtures are explicitly synthetic.
- Bound full-resolution memory via sequential decode + memory-mapped intermediates, tile scratch buffers, pixel/frame/disk budgets; remove partial results on failure/cancel/publication failure. No full-frame multi-source RAM stack.

## UI

`Noise stack` toolbar action/dialog: source checkboxes with filenames/dimensions, 2–12 validation/count, reference selector, alignment checkbox, capture instructions, reference-motion tradeoff, progress/cancel/errors. No EV or focus controls. Disable conflicting actions during HDR/focus/noise. Resume stored noise job BEFORE library/preview requests; restore library and selection on every terminal outcome, ignore disposed requests. Select result automatically, show NOISE badge/provenance/warnings, ordinary editing and accurate master download label. Preserve visible imported library and existing modes.

## Verification

Strict test-first vertical slices: run each new test failing before implementation, then passing. Full backend/frontend/build/browser regression suites. Real production-browser synthetic burst import → stack → edit → reload → TIFF and JPEG export with dimensions/samples checked and unchanged source bytes. Exercise cancellation/error/recovery and cross-mode admission/deletion races. Repeat real single-file CR2 regression; label missing matched burst tests. Independent review before commit/push and verify CI for exact pushed commit.
