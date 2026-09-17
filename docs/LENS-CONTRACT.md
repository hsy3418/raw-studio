# Lens correction contract — #16 / #31

This is the implementation contract, not a completed-verification claim.

## Public API and persistence

`Adjustments.lens` hydrates absent legacy values to `{ "profile": null, "distortion": false, "vignetting": false, "tca": false }`. `profile` is an opaque stable identifier supplied by the local server, not a filesystem path or URL; toggles are strict booleans. All controls off retains the exact old rendering. Profile selection never silently enables corrections. When switching profiles, clear unsupported enabled operations and disclose the change; preserve supported operations. Reject unsupported enabled operations rather than ignoring them. Reset lens restores only lens defaults. Keep frame/light/color unchanged. Before uses kind-specific defaults (lens off).

`GET /api/images/{id}/lens-profiles` returns:
```
{
  "status": "ready" | "unsupported",
  "reason": string | null,
  "camera": string | null,
  "lens": string | null,
  "focal_length": number | null,
  "aperture": number | null,
  "matched_profile": string | null,
  "profiles": [{"id": string, "label": string, "distortion": boolean, "vignetting": boolean, "tca": boolean}]
}
```
The camera and lens fields are capture metadata, not guessed identities. `matched_profile` is merely a unique detected suggestion, never an applied edit. Manual selection allows alternatives compatible with the supported camera and capture parameters. Ambiguity has no auto-selection. Report a reason for unsupported cameras, missing focal metadata, unavailable calibrations, unsupported orientation, derived masters, missing local profile engine/database or legacy records where metadata cannot be recovered. The selected saved ID remains visible if no longer available; allow Reset lens to recover. Never choose an unrelated substitute. No arbitrary custom coefficient/profile upload.

Initial target is the actual Canon EOS 5D Mark III and its compatible rectilinear Lensfun profiles. Publish the precise exercised subset rather than universal Canon support. Use a pinned bundled database only, without network or mutable host database discovery. Preserve wrapper/native/database license notices. Saved IDs must identify the pinned profile version so upgrades cannot silently reinterpret edits.

## Rendering and metadata

Lens correction works on camera-decoded linear-sRGB original data before existing creative frame geometry and tone/WB operations. Import and legacy original-record profile lookup read actual Make, Model, LensModel, focal length, aperture and orientation. Rendered photos may already be lens-corrected, so corrections stay off by default. Merged masters are explicitly unsupported because their optical coordinates may be aligned/cropped.

Maintain the existing decoded upright canvas dimensions. Distortion/TCA are destination-to-source sampling; use declared edge extension rather than pretending to recover absent pixels. No automatic zoom/crop: disclose edge extension and let Frame trim edges. Lens correction precedes frame rotation/flips/straighten/crop; existing normalized crop remains on the corrected canvas with unchanged dimensions. EXIF orientation is applied exactly once; correction maps must account for native sensor axes versus upright axes. All supported orientations require numerical tests, otherwise reject explicitly.

A single correction-aware sampling path must serve preview, thumbnail, full export, full-resolution detail and neutral-patch sampling. WhiteBalanceRequest gains optional `lens` with the same default; picker locating preview and sample request use current lens but exclude existing creative WB/tone gains. Frame locating preview retains current lens. Full-resolution detail must not allocate a full corrected image/map merely to return a region. Native whole-source decode remains separately budgeted by the existing source cache. Bound mapping/gain allocations and test region/export equality, including independent adjacent regions and nonidentity Frame. Native Lensfun map origins can change floating rounding; anchor maps on a fixed global grid before slicing so export and detail agree.

Vignetting is multiplicative in linear RGB before geometric/channel resampling; if using independently implemented PA gains to avoid the binding's full-image allocation, verify numerically against the pinned native engine. Do not assume default infinity distance is captured metadata; expose/document the actual policy and reject unavailable interpolation rather than inventing calibration. TCA corrects calibrated lateral channel displacement, not arbitrary purple fringe removal. Per-profile/per-capture availability drives each control independently.

Saved edits, preview/export requests and detail/WB sampling validate profile applicability for the target original. Unknown/unavailable enabled profiles produce an explicit recoverable error, not an uncorrected success. Thumbnail cache key/version includes the lens renderer/profile version and edits. Do not modify source previews, RAW bytes, masters or stacking inputs. Stacking still consumes originals, not these edits.

## UI contract

Develop has a native collapsed `Lens corrections` disclosure, a combobox named `Lens profile`, and independent checkboxes `Distortion`, `Vignetting`, `Color fringing (TCA)`. Include `Off / no profile` and display a detected suggestion without applying it. Unavailable operations are disabled with an explanation. `Reset lens` resets only lens edits. Show actual metadata and current support/error state. Preserve keyboard navigation, one-change undo, autosave/reload and failed-save export semantics. Disable edits during Before, processing, import/switch, and modals. Abort/ignore stale lookup results across image changes, retry lookup failures, and do not save defaults over restored edits. At narrow widths controls must not cover the photograph or overflow.

## Verification and scope

TDD required: baseline before parallel writes; feature tests must fail on baseline. No production bundle rebuild until initial browser RED demonstrated. Numerical tests cover disabled identity, strict validation, known profile interpolation, independent operations, boundary behavior, EXIF/frame orientation, bounded detail, tile-grid invariance, preview/thumbnail field-of-view and lossless region/export equality. API tests cover persistence/legacy metadata, missing/ambiguous/unsupported profiles, failure recovery and immutable originals/stacking sources. Browser tests exercise real import, selection, independent toggles, pixels, undo/reset, reload, Frame, detail and downloaded PNG on desktop/narrow widths. Existing browser regressions are retained.

Exercise supplied `/root/projects/raw-studio/test-data/cr2/single/1P5A4470.CR2` separately: metadata reports Canon EOS 5D Mark III, EF17-40mm f/4L USM, 29mm, f/4, orientation normal. Bundled Lensfun 1.18.0 profile has distortion calibration only; disable TCA/vignetting for it. Synthetic/profile numerical tests do not establish real-scene optical quality. Real vignetting/TCA camera samples, broader lens quality, and target-Mac validation remain explicit gates; do not close #16 merely because synthetic tests pass.
