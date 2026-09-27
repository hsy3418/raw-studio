# Linear local exposure adjustments

In Develop, open **Local adjustments → Add linear gradient**. A new gradient darkens the upper part of the photograph by up to one stop. This is a manual exposure tool, not automatic sky selection.

## Place and adjust a gradient

- Move the start/end handles to position the transition; use the middle handle to move it together. Start is zero effect, end is full effect. **Invert mask** reverses the side.
- The pink overlay shows the selected mask's weight, not final brightness. Toggle **Show mask overlay** to judge the photograph. Other enabled masks remain applied to the preview.
- Enter **Mask exposure (EV)** from −4 to +4 stops. Coordinate fields provide precise placement. Arrow keys move a focused handle; Shift uses a finer step. One completed pointer gesture is one Undo entry; Escape cancels its draft.
- Give masks descriptive names, select between them, enable/disable or delete them. Up to eight masks are supported. Overlapping exposure contributions add, with combined local exposure bounded to ±8 stops; global Exposure stays independent.
- **Reset masks** removes only masks, not crop, lens, detail or global color settings. Undo/Redo remains available within the dialog. **Done** closes it; the ordinary save-status indicator remains authoritative.

## What the locating preview shows

The dialog shows the whole upright, lens-corrected photograph so endpoints outside a crop remain reachable. The current crop/rotation still applies in Develop and exports. Changing crop, rotation, flips or straighten does not rewrite the source-anchored endpoints.

Coordinates are attached to the corrected source-sized canvas, not tracked objects. Changing lens corrections may move scene content under a fixed gradient. Frame's locating preview retains masks; neutral white-balance locating/sampling excludes them. Before excludes masks and other edits using the photograph kind's defaults.

## Saving and output

Masks are part of ordinary guarded edit saves, history, inspection/comparison and export snapshots. A failed save must remain visible even if a current-draft export succeeds. Saved-export snapshots are checked against current saved settings; a changed capture is not silently substituted. Removed/restored photos retain saved masks with their other edits.

Current copy/paste and presets **do not transfer masks**. Applying their global categories preserves the target photograph's masks. A nonempty saved mask list counts as Edited even if its masks are disabled or zero-EV; Reset masks clears that metadata.

Full-resolution inspection and unresized PNG export share the same analytic field and pixel pipeline. Fit previews and thumbnails use a reduced source: mask placement is shared, but downsampling, lens/detail filtering and JPEG encoding prevent a general pixel-identity promise. Export remains 8-bit sRGB with source EXIF/GPS stripped.

## Limits

This first slice of [#13](https://github.com/hsy3418/raw-studio/issues/13) implements linear exposure gradients only. Radial masks, brush/eraser, range masks, other per-mask adjustments and AI selection remain future work; #13 is not closed by this slice. It neither improves RAW highlight reconstruction nor validates a new camera mode.

Mask calculations use bounded analytic tiles rather than full-photo raster masks. Existing full native decoding, image output allocation and processing admission still apply; this is not a constant-total-memory or GPU renderer. Keep Node 22 available for the existing local service workflow.

The wire format adds a versioned mask group. Legacy missing groups hydrate empty; complete pre-mask export snapshots still work. Older application versions do not understand saved mask metadata: back up app data before downgrading, and do not use an old client to edit new mask-bearing records.

See [coordinate/render contract](LOCAL-MASKS-CONTRACT.md) and [verification](LOCAL-MASKS-VERIFICATION.md). Linux/CI checks are separate from interactive MacBook/Safari and real-scene aesthetic validation.
