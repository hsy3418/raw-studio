# Frame: crop, straighten, rotate and flip

Open a photograph in **Develop**, then choose **Frame** in the editing toolbar. The tool shows the uncropped, transformed preview so you can see the area outside your selection. **Framed dimensions** and the Export dialog show the full-resolution output size, not the original file size.

## Compose the photograph

- Drag a corner to resize the crop rectangle; drag inside it to move it.
- Choose Free, Original or a common landscape/portrait ratio from **Aspect ratio**. Rule-of-thirds and grid guides are available. Ratios that cannot meet the minimum crop size are unavailable on extreme image shapes. If rotation/straightening makes a lock impossible, the tool uses Free; an anchored resize that cannot fit retains the existing rectangle.
- Use the left/top/width/height percentage fields for precise positioning. The rectangle and its corners are keyboard-focusable: arrow keys move/resize, with Shift for finer steps.
- Use quarter-turn rotation, horizontal/vertical flips and **Straighten angle** (−45° to +45°) for orientation and horizons.
- **Changing rotation or straightening resets the rectangle to the safe canvas and refits the selected aspect.** Flips preserve its canvas coordinates. Use Undo if you want to restore the prior framing.

Straightening trims to a conservative centered rectangle with the same aspect as the rotated source, avoiding black or transparent wedges. This can remove more border area than a maximum-area or freeform perspective crop. It is not perspective correction.

## Save, undo and reset

Each completed pointer drag is one undo step; a canceled gesture is not committed. Numeric and orientation edits use the same undo/autosave system as tonal adjustments. **Undo/Redo** are available inside Frame. **Done** closes the tool; it is not a separate save operation, so check the normal save status after closing.

**Reset frame** restores full upright framing without resetting light/color. **Reset edits** resets all adjustments. Before shows the default whole decoded original (or the default rendering of a derived master), not your current crop. Frame is unavailable while Before is active or a conflicting operation is busy.

Edits are stored separately. Original files and imported originals are not rewritten. Existing records without framing settings open with identity geometry. Keep backups before downgrading: older versions do not understand the new `frame` adjustment field.

## Preview, thumbnails and output

The preview, saved-edit Library thumbnails and ordinary JPEG/PNG export share a full-resolution geometry contract. Preview/thumbnail sampling remains reduced resolution; they are not true source-resolution inspection. Very small crops can therefore have small previews. JPEG compression and downsampling mean preview pixels are not bit-identical to full-resolution exports.

Exports retain the existing 8-bit sRGB/profile and stripped original EXIF/GPS policy. A rotated/cropped export reports the resulting dimensions. Stack source processing still ignores source edit settings, including crop. **Download master** returns the unchanged, unframed float32 HDR/focus/noise master; use ordinary Export to bake framing and tonal edits into a display-ready image.

## Validation and limits

See [verification](VERIFICATION.md) for actual test results and [geometry contract](FRAME-CONTRACT.md) for coordinates, operation order, integer rounding and future lens/mask boundaries. Tests cover landscape/portrait fixtures, all EXIF orientations at the backend, real browser pointer manipulation at desktop/narrow sizes, persistence/undo and the supplied Canon EOS 5D Mark III CR2 export path.

This does not establish Mac/Safari support, calibrated non-square pixels, universal RAW compatibility, lens/perspective correction, local masks or edited 16-bit output. These remain separate work.
