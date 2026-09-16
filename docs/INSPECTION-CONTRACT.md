# Full-resolution inspection contract — #7 / detail subset of #31

## Meaning and scope

100% means **one rendered full-resolution output pixel per CSS pixel**. A devicePixelRatio=2 screen uses two device pixels per CSS pixel; this is not a claim of one source pixel per physical panel pixel. Above 100% magnifies genuine source-resolution rendered pixels. Fit and existing reduced-preview magnification remain explicitly labeled preview behavior.

Inspection is output-referred 8-bit sRGB after the current Frame and tonal edits, not raw sensor mosaic inspection. For identity Frame it preserves source-resolution detail without downsampling. Frame straightening intentionally interpolates as export does. Before uses whole upright original defaults, or default derived-master rendering (HDR Reinhard; focus/noise ordinary defaults); it never claims recovered unclipped sensor data. Side-by-side comparison remains #29.

## Region API

POST `/api/images/{uuid}/detail` with strict body:

```json
{"adjustments":{},"before":false,"x":0,"y":0,"width":512,"height":512}
```

- `adjustments` uses the existing fully defaulted Adjustments schema; `before` defaults false and is strict boolean.
- x/y are strict nonnegative integers. Width/height strict integers 1..1024. Reject unknown fields, nonfinite/fractional/bool coordinates, excess sizes and rectangles exceeding the effective framed output (422). Do not silently clamp requested bounds.
- The effective output uses requested adjustments for Edited. Before ignores their edits and substitutes `Adjustments` defaults with kind-specific HDR tone mapping.
- Response JSON: `{image: "data:image/png;base64,...", x,y,width,height,output_width,output_height,source_width,source_height,representation:"edited"|"before"}`. Width/height describe the actual PNG, never a downsample. PNG pixels must exactly match the same rectangular slice of an ordinary full-resolution PNG export using effective adjustments.
- `Cache-Control: no-store`, same-origin protections, no source paths or exception detail leaks. Missing image 404; conflicting heavy work or another admitted detail request 409 with a useful retry message. Standard origin restrictions remain unchanged.
- Does not save edits, modify source/master bytes, or treat metadata as a client-authorized filesystem path. If an externally replaced original/master has dimensions inconsistent with its catalog record, return 409 with reimport guidance instead of sampling against stale dimensions. Error responses, including validation and security rejections, are also no-store.

## Source storage, rendering and bounds

Use original native decode for original records; use read-only float32 master mapping for HDR/focus/noise. Never read preview.npy to produce detail pixels. The existing 50-million-pixel decode ceiling still applies: native RAW decode may need a whole image internally and is not a region-decoding claim.

For usable repeated panning, keep **one disposable decoded-source cache entry per app storage**, in a private `.inspection-cache` directory with fixed bounded filenames (`source.npy`, `cache.json` and bounded temporary equivalents). Store only float32 upright linear RGB from an original. Cap at the 50M×3×4 byte payload plus small format/metadata overhead; never accumulate per-photo caches. Atomically publish, validate the source identity/stat/shape/dtype, clear incomplete data on startup/recovery, and invalidate on source deletion/switch. Do not name its descriptor metadata.json (catalog scanning uses */metadata.json). Prefer read-only memmap after publication; close mappings before eviction. Derived masters already have a mapping and do not require a duplicate cache. Cache failure must be recoverable and must not overwrite originals.

Only one detail request may enter native work at once. Acquire admission without an unbounded worker queue; heavy processing uses the existing global heavy-operation lock, nonblocking for this endpoint. No competing RAW decodes or stack/detail decode overlap. HTTP disconnects/client AbortController cancel pending frontend work and stale display; native decode may finish before releasing its slot because LibRaw is not preemptible. Do not advertise immediate server-side interruption. Status/cancellation and metadata browsing must stay responsive.

Extend/reuse the FrameRenderer mapping to render only the requested output rectangle in <=256×256 source-sampling tiles. Do not render a full framed uint8 image and slice it, or allocate full coordinate grids. Exactly preserve global coordinate arithmetic so independently requested adjoining regions have no seams. Region PNG/JSON and frontend memory are bounded by <=1024×1024 pixels; the decoded-source cache is a separate explicitly bounded disk cost.

## Viewer behavior

- Provide a button named `100%` and retain `Fit image`. The existing preview zoom controls/tests should remain valid outside inspection. In inspection mode +/- can scale 100–400%; label physical/CSS semantics visibly.
- A dedicated bounded inspection viewport may occupy at most 1024×1024 CSS pixels. Request only its visible image rectangle, further reduced for magnification. Small images center without upscaling at 100%. Blank areas are background, not invented image pixels.
- At most one fetch in flight; debounce/coalesce pan/edit/resize updates, abort on mode/photo/representation changes, and guard response identity/revision. Remove or clearly invalidate old image regions immediately when their key changes. Retry busy responses a small bounded number of times, then expose Retry. No infinite polling, growing request queue or unbounded tile cache.
- Display loading/error states (`Loading full-resolution detail…`, `Retry detail`) and don't label a preview placeholder as loaded detail. Disable entry during conflicting jobs/loading, cancel when leaving Develop or opening Frame/export if necessary, and retain library/navigation responsiveness.
- Pan with pointer gestures and keyboard arrows; provide focusable viewport. Keep the inspected source location anchored when changing zoom or switching Fit/100%, rather than recentering every time. Entering 100% first time uses center; double-clicking a Fit location can choose the anchor.
- Before/Frame changes: map the center from old output pixel-edge coordinates back to the upright decoded source, then forward through the new frame. Clamp only when the point is outside the new crop or viewport constraints require it. Photo switches reset to Fit and never show a previous photo's region. Double-click anchoring uses the frame snapshot belonging to the preview actually displayed, even while a different Before/Edited preview is pending or failed.
- API body uses full-resolution output coordinates, not CSS/device coordinates or reduced-preview coordinates. Frontend pure geometry should implement output-to-source/source-to-output transforms consistent with FRAME-CONTRACT, preserving source center within integer region rounding tolerance.
- Stable test hooks: `data-testid="detail-viewport"` on focused pan viewport; `data-testid="detail-region"` on the PNG image, with `data-x`, `data-y` and `data-output-width`, `data-output-height`. Output `aria-label="Detail zoom"`; region alt names current photograph/representation. `100%` button has aria-pressed in inspection mode. Main `photo-preview` retains meaning outside inspection.

## Required verification

Backend: lossless region/export equality for identity, crop, quarter-turn/flip/straighten and Before across original and all master kinds; adjacent regions; high-frequency noise/checker, halo and star-shaped synthetic patterns; source/cache bounds, invalid rectangles, busy admission/recovery, deletion/corrupt/incomplete cache handling and source/master hashes. Frontend: anchored zoom/pan and representation mapping, DPR definition, abort/stale responses, retry limits, no over-requesting, disabled state and navigation. Real production browser: full-detail import/render/pan/zoom/edit/Before/Frame/navigation, compare actual fetched/displayed region pixels against full export, test DPR1/2 and actual Canon CR2 without claiming Mac/Safari/astro support. #31 remains open outside this detail/geometry subset.
