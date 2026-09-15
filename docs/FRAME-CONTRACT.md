# Frame geometry contract — #8 / geometry subset of #31

This freezes framing interoperability before implementation. #31 remains open for its wider color/output/recovery gates.

## Persisted adjustments

Add optional-on-read `frame` to Adjustments; legacy records hydrate an identity frame. Newly serialized adjustments include it. Reject unknown fields, nonfinite numbers, invalid enums, empty/out-of-bounds rectangles.

```json
{"rotation":0,"flip_horizontal":false,"flip_vertical":false,"straighten":0,"crop":{"x":0,"y":0,"width":1,"height":1},"aspect":"free"}
```

- Rotation is clockwise degrees: 0, 90, 180 or 270. Flips are strict booleans in the rotated canvas axes.
- Straighten is clockwise degrees from -45 through +45; no perspective correction.
- Crop is normalized edge coordinates on the **rotated, flipped, straightened safe canvas**, not on the original sensor array. x/y >= 0; width/height >= .001; x+width and y+height <= 1 (only machine-epsilon tolerance). It is rectangular, not a quadrilateral.
- `aspect` is a UI constraint hint: `free`, `original`, `1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `16:9`, `9:16`. Rendering uses the crop rectangle, not this hint. Original means the ratio of the rotated decoded source.
- Aspect feasibility is checked against both normalized .001 minimums before fitting. Infeasible presets are disabled with an explanation. If a transform makes an existing lock infeasible, fitting falls back to Free with the supplied valid crop (the transform supplies full safe canvas). An infeasible anchored pointer/keyboard/numeric resize preserves the existing valid crop and aspect hint rather than clamping an inverted interval. Derived sizes remain at least .001 even under floating-point rounding.
- Changing rotation or straighten in the UI resets crop to full safe canvas (then refits a locked aspect), explicitly disclosed, rather than reinterpreting a hidden crop. Flips preserve the rectangle in canvas coordinates. Frame reset restores all geometry defaults without resetting light/color. Global Reset edits resets everything.

## Mapping and dimensions

1. Decode EXIF/RAW orientation once: Pillow exif_transpose for rendered inputs, LibRaw orientation for RAW. Stored original width/height describe this upright decoded source. No non-square-pixel calibration is supported; decoded pixels are treated as square.
2. Apply exact clockwise quarter-turn and rotated-axis flips to linear RGB. Zero straighten does not interpolate these operations.
3. Straighten clockwise about the canvas center. Use a centered **same-aspect inscribed safe rectangle**, deliberately conservative rather than maximum-area, so output has no transparent/black wedges. For oriented source W,H and absolute angle a, scale = min(W/(W*cos(a)+H*sin(a)), H/(W*sin(a)+H*cos(a))); safe dimensions = max(1,floor(W*scale)), max(1,floor(H*scale)). At zero angle dimensions remain W,H. Sample inverse-rotated source positions in bounded tiles; interpolation at the outermost pixel footprint can extend edge pixels, not invent transparent/black image regions.
4. Crop integer safe-canvas edges: left/top = floor(normalized lower edge * dimension + 1e-9); right/bottom = ceil(normalized upper edge * dimension - 1e-9), clamped to retain at least one pixel. Output dimensions are edge differences. Export dimensions and UI summary must derive from this contract, not original metadata.
5. Existing tone/color transfer renders framed linear RGB to 8-bit sRGB. Histogram measures the final preview JPEG, including frame. Geometry precedes current pointwise tone/color operations. No source/master files are rewritten.

Preview/thumbnail use the reduced linear source, but map through full-resolution canonical geometry so output aspect/selection agree; declare sampling/rounding tolerance, not pixel identity between JPEG preview and full export. `preview_payload` should expose authoritative `output_width`/`output_height` when full decoded dimensions are available, retaining existing `width`/`height` for the actual reduced JPEG. Optional fields preserve old frontend fixtures. A preview source at <=1280 pixels must not accidentally upscale to full resolution for framing.

The browser uses the same pure dimension calculation for immediate export summaries. Saved-edit thumbnails use the same frame renderer with full source dimensions and a bumped renderer cache version. Identity geometry must retain existing rendering behavior.

## Editing interaction

- Add a real Frame tool, not a planned/disabled placeholder: rectangular pointer manipulation, move/resize, thirds/grid guides, aspect presets, numeric/keyboard equivalents, straighten and quarter-turn/flip controls.
- Show an **uncropped but otherwise transformed preview** while editing the rectangle, fetched with crop identity; never draw an untransformed rectangle over an already cropped preview. Handle late requests and selection switches.
- Pointer movement is local draft; release commits one editor change/undo entry. Cancel/lost capture cancels the draft. A render completion must not interrupt an active drag.
- Preserve existing undo/redo/autosave, save-before-switch, Before lockout, visible library, loading/job guards and explicit export target. Before is the default whole upright decoded original (or default tone-mapped derived master), not current framing.
- Browser acceptance names: button `Frame`; dialog/region `Frame photograph`; crop surface `Crop canvas`; aspect combobox `Crop aspect ratio`; spinbuttons `Crop left (%)`, `Crop top (%)`, `Crop width (%)`, `Crop height (%)`, `Straighten angle`; buttons `Rotate clockwise`, `Rotate counterclockwise`, `Flip horizontal`, `Flip vertical`, `Reset frame`, `Done`; output label `Framed dimensions`. Use `data-testid="crop-selection"` for rectangle bounds and `data-testid="crop-handle-se"` for the southeast resize handle. Tool may be a responsive modal to keep manipulation large, but include undo/redo there if global history is inert.

## Compatibility / exclusions

HDR/focus/noise source selection/stack computation still consumes original/master data, not the visual crop of each source. Download master remains unframed float32; ordinary JPEG/PNG export bakes frame and tone edits. Future lens/perspective corrections must operate in decoded-source coordinates before this frame map; future masks must explicitly map their coordinate space through frame transforms. Neither lens correction, perspective nor masks is implemented here. No claim of non-square-pixel support, RAW highlight recovery, edited 16-bit output or Mac/Safari verification.

## Required evidence

Backend: identity/legacy validation, invalid geometry, all quarter-turns/flips, EXIF orientation, landscape and portrait crops/straighten, no black wedges, full dimensions and numerical landmarks, preview/thumbnail/export field-of-view agreement, bounded resampling, persisted edits/restart and original hashes. Frontend: defaults/state/query compatibility, one-undo drag, pointer cancellation, aspect/numeric bounds and reset. Production browser: pointer gesture plus numeric equivalent, actual changed preview/download pixels and dimensions, undo/reset/reload, portrait/landscape, narrow viewport and existing real Canon CR2 regression. Separate generated-fixture tests from camera-quality evidence.
