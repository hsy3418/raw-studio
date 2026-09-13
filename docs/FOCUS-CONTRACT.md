# Focus stacking implementation contract

Focus stacking combines sharp regions across focus distances; it is NOT HDR or an exposure average. Local processing, originals untouched, source edits ignored. Initial scope: 2–12 originals with matching oriented dimensions, same scene/exposure/camera, differing focus. Real-camera quality and target-Mac performance require matching fixtures and remain unverified without them.

## API

- POST `/api/focus/jobs`: all required fields `{image_ids: string[], reference_id: string, align: boolean}`. Unique UUIDs, 2–12 original records only; reference must be a member. Reject invalid/missing/derived sources, incompatible dimensions and resource budgets honestly.
- Return 202 with `{id,status,progress,stage,result_id,error}`, same job lifecycle as HDR (`queued|running|succeeded|failed|cancelled`). GET `/api/focus/jobs/{id}`; POST `/api/focus/jobs/{id}/cancel`.
- HDR and focus share exclusive heavy-work admission: concurrent stack submissions must reject promptly (409), never wait for a full other merge just to report busy. Status/cancel remain lock-independent. Source deletion is protected during either active job. Keep previous HDR API/behavior compatible.
- Job storage is process-local; known IDs resume across browser reload, not server restart. Cancellation is cooperative at decode/alignment/tile boundaries, with explicit waiting text.
- Result: selectable ImageRecord `kind:"focus"`, `is_raw:false`, filename ending `.focus.tif`, width/height, existing adjustments (ordinary defaults: tone_mapping none), and `focus` provenance containing source IDs, reference ID, alignment method/transforms/crop, algorithm description and warnings.
- Publish atomically: `master.tif` float32 linear sRGB plus compatible linear preview/storage metadata; support normal editing, reload, Before, full-size JPEG/PNG export, deletion. GET `/api/images/{id}/focus-master` downloads the unedited float32 linear-sRGB TIFF, clearly not display-ready and not a depth map. Preserve HDR master endpoint behavior.

## Processing acceptance

Use stable scene-linear decoding for every input: shared reference RAW WB when available and disabled frame-dependent maximum adjustment (reuse stable HDR decode option without changing ordinary image decoding). Warn about unavailable common WB, inconsistent exposure/camera settings and limitations. No EV division/radiance HDR merge.

Implement a quantitatively tested sharp-region selection/blending algorithm (local multiscale focus score with spatially smoothed selection weights or equivalent), not a disguised average or whole-frame sharpness pick. Handle uniform/flat regions deterministically, finite outputs, edges/tile seams. Reject invalid/nonfinite inputs. Numerical tests must recover sharp detail in multiple regions focused in different frames, beat a simple average/each single source in those regions, preserve flat color, and exercise halo/occlusion limitations honestly.

Alignment is specific to focus brackets. Support bounded translation and modest uniform scale change from focus breathing where feasible (rotation may be supported only if tested). No silent warp on failure: reject insufficient overlap/confidence and say users can turn alignment off ONLY for already registered images. Test known transforms and invalid unrelated frames; document actual method and bounds rather than claiming universal handheld support. Crop to common valid area; no black/padded borders in result.

Enforce pixel/frame/disk budgets and sequential decoding/memory-mapped intermediates or other bounded processing; do not retain all full-resolution frames in RAM. Clean all partial work on failure/cancel/restart; failed publication must leave no library record. Preserve source bytes/edits. Loopback-only and path-safe APIs unchanged.

## UI acceptance

Add `Focus stack` action and accessible dialog with original-image checkboxes, filenames and dimensions, reference selector, alignment checkbox, capture instructions, progress, cancel and honest errors. No exposure-EV fields. Show count and validation before submission. Keep the imported library visible by default. Disable conflicting mutations during either stack operation. Resume remembered active jobs BEFORE library/preview requests, restore library/selection on every terminal outcome, ignore stale/disposed responses. Result selected automatically, editable with existing ordinary controls, label FOCUS not HDR, provide master download with accurate explanation. HDR regression behavior unchanged.

## Verification / delivery

TDD for numerical/API/UI behaviors. Numerical fixtures and native synthetic RAW fixtures are explicitly synthetic; mocked UI tests are labeled. Real production Chromium flow: import synthetic focus bracket, select sources, stack, edit, reload, download TIFF and JPEG with valid dimensions/samples; unchanged originals, cancellation/error/recovery tests. Repeat existing HDR and real single-file CR2 tests. Document missing matched real focus brackets, bounded alignment, possible halos at occlusions and movement, CPU/memory and Mac/Safari verification limits. Commit/push only after independent review and local tests; verify exact pushed commit CI.
