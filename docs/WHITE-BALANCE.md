# White balance and tonal essentials

## Neutral-patch picker

In Develop, open **Color**, then choose **Pick white balance**. The dialog displays a fresh framed base preview, without your creative color/light adjustments. Click a patch you know should be neutral gray, or set **Sample X (%)** / **Sample Y (%)** and choose **Sample neutral patch**. A successful sample updates red and blue correction gains together as one undo step. Green remains the reference channel.

The service samples a small neighborhood from the actual linear decoded original or stack master—not the displayed JPEG. Crop, rotation, flips and straightening use the same output-coordinate mapping as export. Repeating the same pick replaces the correction rather than accumulating it.

Choose a smooth, evenly lit midtone neutral patch. Clipped, very dark, strongly textured or excessively colored samples are rejected; choose another patch. The app cannot determine whether a smooth colored object was intended to be neutral. A gray card under the subject's illumination is preferable to guessing from arbitrary scenery.

Cancel closes the dialog without applying pending results. Original/master image bytes are never changed.

## As-shot baseline and creative warmth

**Reset white balance** resets only the two linear correction gains to unity. For RAW, that returns to the existing LibRaw camera/as-shot decode where camera white balance is available; missing or invalid camera metadata uses the decoder's fallback. For rendered images, the base is ICC-converted or assumed sRGB. For stack results, it is their saved linear master.

This is a correction to **camera-decoded linear sRGB**, not calibrated Kelvin, raw camera-channel multiplication or a new camera profile. Reset does not undo creative Temperature/Tint, exposure, framing or other controls. Use Undo to reverse the last change, or Reset edits to reset all adjustments. Before shows the existing kind-specific default rendering.

Warmth (stored as `temperature`) and Tint remain separate relative creative controls. They are not a Kelvin readout. The histogram describes the rendered display-sRGB preview, not untouched sensor values.

## Highlights and shadows

**Highlights** and **Shadows** are selective tonal adjustments alongside Exposure, Contrast and Levels. Their default value is zero, and each ranges from -100 to 100. The monotone pointwise mapping leaves pure black/white endpoints unchanged and has no neighborhood-dependent halos or tile seams by construction.

These controls do not recover clipped RAW sensor channels, reconstruct detail or perform local tone mapping. Already lost information remains lost. Use an appropriate exposure or HDR workflow when capture dynamic range exceeds one usable exposure.

Pipeline: Frame → linear white-balance correction → exposure → optional HDR tone mapping → sRGB transfer → highlights/shadows → levels/gamma → contrast → relative warmth/tint → saturation → master curve → output clipping.

## Persistence and limits

Corrections are stored separately from originals, per photograph, and participate in undo/redo, autosave, thumbnails, full-resolution inspection and export. Legacy records default to unity gains and zero tonal adjustments without being rewritten just by opening the library. Older app binaries cannot parse the newly serialized adjustment fields: back up app state before downgrading.

Sampling shares the bounded native inspection admission and source cache. A conflicting heavy operation can return a busy error; retry after it finishes. Cancelling the browser request does not forcibly interrupt LibRaw work already running.

See [the exact API/rendering contract](WHITE-BALANCE-CONTRACT.md). Synthetic neutral-target tests establish numerical correction; the supplied Canon CR2 establishes real RAW pipeline execution, not calibrated real-scene white balance or universal camera support. Target-Mac/Safari and broader color-quality validation remain separate gates.
