# Linear, radial and brush local exposure adjustments

In Develop, open **Local adjustments → Add linear mask**. A new gradient darkens the upper part of the photograph by up to one stop. This is a manual exposure tool, not automatic sky selection.

## Place and adjust a linear mask

- Move the start/end handles to position the transition; use the middle handle to move it together. Start is zero effect, end is full effect. **Invert mask** reverses the side.
- The pink overlay shows the selected mask's weight, not final brightness. Toggle **Show mask overlay** to judge the photograph. Other enabled masks remain applied to the preview.
- Enter **Mask exposure (EV)** from −4 to +4 stops. Coordinate fields provide precise placement. Arrow keys move a focused handle; Shift uses a finer step. One completed pointer gesture is one Undo entry; Escape cancels its draft.
- Give masks descriptive names, select between them, enable/disable or delete them. Up to eight masks are supported. Overlapping exposure contributions add, with combined local exposure bounded to ±8 stops; global Exposure stays independent.
- **Reset masks** removes only masks, not crop, lens, detail or global color settings. Undo/Redo remains available within the dialog. **Done** closes it; the ordinary save-status indicator remains authoritative.

## Place and adjust a radial mask

In the same **Local adjustments** panel choose **Add radial mask**. It starts as a centered ellipse that brightens its interior by one stop. Linear and radial masks share the eight-mask limit.

- Drag the **top-left/bottom-right bounding-box corners** to resize; drag the center to move the whole ellipse. Handles support arrows and finer Shift steps. Numeric corner and center coordinates are alternatives. Width and height must each stay at least 0.1% of the source canvas.
- **Feather (%)** sets the inward fade width: 50% leaves the inner half-radius at full effect and fades to zero at the ellipse edge; 100% fades from the center; 0% gives a hard edge. The ellipse lines mark the full-effect interior and zero-effect outer edge. Invert applies the complementary field, including the outside of the ellipse.
- Use the same Exposure, rename, enable, overlay, delete/reset and history controls as linear masks. Corner gestures commit once on release, never on every move. Escape cancels a gesture or numeric draft.
- This finite slice uses axis-aligned ellipses on the corrected source canvas; there is no independent ellipse-angle control. The user's Frame still rotates/flips/crops the rendered result without rewriting mask coordinates.

## What the locating preview shows

The dialog shows the whole upright, lens-corrected photograph so endpoints outside a crop remain reachable. The current crop/rotation still applies in Develop and exports. Changing crop, rotation, flips or straighten does not rewrite the source-anchored endpoints.

Coordinates are attached to the corrected source-sized canvas, not tracked objects. Changing lens corrections may move scene content under a fixed gradient. Frame's locating preview retains masks; neutral white-balance locating/sampling excludes them. Before excludes masks and other edits using the photograph kind's defaults.

## Saving and output

Masks are part of ordinary guarded edit saves, history, inspection/comparison and export snapshots. A failed save must remain visible even if a current-draft export succeeds. Saved-export snapshots are checked against current saved settings; a changed capture is not silently substituted. Removed/restored photos retain saved masks with their other edits.

Current copy/paste and presets **do not transfer masks**. Applying their global categories preserves the target photograph's masks. A nonempty saved mask list counts as Edited even if its masks are disabled or zero-EV; Reset masks clears that metadata.

Full-resolution inspection and unresized PNG export share the same analytic field and pixel pipeline. Fit previews and thumbnails use a reduced source: mask placement is shared, but downsampling, lens/detail filtering and JPEG encoding prevent a general pixel-identity promise. Export remains 8-bit sRGB with source EXIF/GPS stripped.

Short **Feather** and kind-specific **Invert** explanations sit beside their controls and are associated with them for screen readers. Longer **Mask placement help** is collapsed initially. The dialog body scrolls separately from its header and Undo/Redo/**Done** actions. New masks are named `Linear mask N` or `Radial mask N`; existing names are preserved.

## Paint and erase a brush mask

Choose **Add brush mask**, then paint short strokes on the photograph. A new mask starts empty with +1 EV; nothing changes until you paint. **Brush operation → Erase** removes coverage from this mask, not the photo or other masks. Size and feather apply to the next stroke. Feather 0% is hard; 100% fades from the stroke center. Invert complements the composed field; an empty stroke list stays empty.

Focus the photo and use arrows (Shift for finer movement), then Space to stamp at the visible ring. Each release/stamp is one history step; Escape cancels a held stroke. Preview updates wait for release. The pink overlay includes the feathered coverage and erased gaps, rather than just the outline.

This deliberately bounded tool allows **64 geometry points and 32 strokes across all brush masks in one photo**, including disabled and zero-EV masks, not per mask. The controls heading shows remaining geometry/stroke capacity while drawing, including the pending endpoint. New strokes consume every received sample but construct a centreline within **2% of brush radius plus half a coordinate-quantum diagonal** of the received sample polyline. This explicitly supersedes raw-sample preservation; existing saved strokes are not resampled. Tiny loops may collapse, different hardware sequences can use different counts, and long or complex strokes can still exceed the limit. A whole over-budget or out-of-photo stroke is rejected without saving a partial path. Undo or Delete mask recovers capacity; use linear/radial masks for broad coverage. Hard edges and very small feather have no uniformly small pixel-error guarantee; erasure errors can accumulate. See the [exact construction contract, proof, evidence and limitations](BRUSH-MASKS.md).

## Limits

The current source implements linear, radial and bounded brush/eraser exposure masks. Brush/eraser is locally implemented, not yet independently reviewed or published. Range masks, other per-mask adjustments and AI selection remain future work. Issue #13 was closed prematurely; this document does not claim its wider acceptance or change remote issue state. These tools neither improve RAW highlight reconstruction nor validate a new camera mode.

Ellipse bounds cannot extend outside the source photograph. A resize past the minimum span restores the original shape rather than clamping the corner; center-plus-size controls remain deferred.

Mask calculations use bounded analytic tiles rather than full-photo raster masks. Existing full native decoding, image output allocation and processing admission still apply; this is not a constant-total-memory or GPU renderer. Keep Node 22 available for the existing local service workflow.

The wire format adds a versioned mask group. Legacy missing groups hydrate empty; complete pre-mask export snapshots still work. Older application versions do not understand saved mask metadata: back up app data before downgrading, and do not use an old client to edit new mask-bearing records.

See [linear coordinate/render contract](LOCAL-MASKS-CONTRACT.md), [linear verification](LOCAL-MASKS-VERIFICATION.md), and [radial contract and local verification](RADIAL-MASKS.md). Linux/CI checks are separate from interactive MacBook Chrome/Firefox and real-scene aesthetic validation.
