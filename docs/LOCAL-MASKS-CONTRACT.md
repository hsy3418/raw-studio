# Local masks v1 — linear exposure slice of #13

This records the original linear slice. The subsequent additive radial kind, ellipse/feather contract and its separate local verification are in [RADIAL-MASKS.md](RADIAL-MASKS.md). Shared rendering, lifecycle, persistence and export contracts below remain in force.

Status: implemented contract for the linear-gradient slice; final evidence is recorded in [verification](LOCAL-MASKS-VERIFICATION.md). Baseline `ff74d63f50984b34db9c91382d1070ef32ba00bc` has the same tracked tree as verified recovery commit `1dfb67d` (1,809 backend / 1,196 frontend / 146 browser / 28 worker tests; Linux/macOS CI). Browser RED: visible Import → actual file chooser → Develop → missing Local adjustments button, `/tmp/raw-gradient-baseline-red.log`. Six real import/layout baseline observations are saved separately. No writers ran before these checks.

## Finite scope

Linear gradients with exposure only; up to eight independently named, enabled/inverted masks. Add/select/rename/delete, numeric endpoints, pointer and keyboard movement, visible overlay, undo/redo, reset masks, save/reopen. No radial/brush/eraser, range or AI masks; #13 remains open. No mask transfer/preset category in v1: existing global edit reuse preserves target masks; presets neither include nor clear them. No changes to originals, masters, preview.npy, stacking inputs, high-bit-depth output or lens applicability.

## Strict wire shape

`Adjustments.local_masks` defaults independently to `{version:1,items:[]}`. Frontend field optional for legacy inputs; every new default includes it. Exact shape:

```
LocalMask { id: UUID string; name: string; kind: 'linear'; enabled: boolean;
  inverted: boolean; start: {x:number,y:number}; end: {x:number,y:number}; exposure:number }
LocalMasks { version: 1; items: LocalMask[] }
```

Maximum 8 unique IDs per photograph. Names trimmed, 1–80 Unicode code points, reject control characters and invalid Unicode. Booleans strict. Numeric fields finite and not booleans: x/y in [0,1], exposure [-4,4] EV. Endpoint Euclidean separation in stored normalized coordinates must be at least 0.001 (squared distance >=1e-6, no hidden backend tolerance); invalid pairs rejected. Unknown fields rejected. UUIDs have no filesystem meaning. A new gradient uses UUID, `Gradient N`, enabled=true, inverted=false, start=(0.5,0.65), end=(0.5,0.35), exposure=-1. Selection and overlay visibility are transient UI state.

## Geometry and math

Coordinates are normalized pixel-edge positions on the upright **lens-corrected, pre-Frame source-sized canvas**, using catalog W×H. Rotation/flips/straighten/crop never rewrite endpoints. Lens changes may move subject content under fixed masks: source anchoring is positional, not scene tracking or a nonlinear inverse-Lensfun correspondence claim.

Compute ramp projection in an isotropic source-pixel metric, not normalized-square distances. With S=max(W,H), P=(u*W/S,v*H/S), A=(start.x*W/S,start.y*H/S), B=(end.x*W/S,end.y*H/S), D=B-A: `t=clip(dot(P-A,D)/dot(D,D),0,1)`. Start is zero effect, end full effect; inverted weight=1-t. Linear feather ramp, no smoothstep. Disabled or zero-exposure items contribute nothing. Sum local EV from active masks; clip combined local EV to [-8,8] before applying `2**EV`. Stored array order is stable; exposure addition is commutative. Global exposure remains independent.

Evaluate analytic weights at canonical source positions mapped from **absolute output pixel centers**, including region offsets. A reduced-render sample (i,j) represents framed-output edge coordinates ((i+.5)*output_width/render_width,(j+.5)*output_height/render_height), then inverse Frame maps to canonical source edges. Share a backend FrameRenderer mapping helper and test against frontend detail-geometry.ts fixtures. No full-image mask raster, no new halo, maximum existing 256×256 tile coordinates.

## Render order and neutrality

Decode/orient → lens + Frame sampling → existing spatial detail filters → nonnegative clamp / neutral WB / global EV → local EV multiplier → HDR mapping → display transfer / remaining global edits → encode and optional export resize. Apply through one shared masked-tile path in full render and render_region. Coordinate space before Frame does not imply pre-interpolation exposure processing.

Empty/disabled/zero-effect masks preserve prior pixels exactly. Before uses kind defaults (no masks). Neutral-WB locating preview and sampling exclude masks. Frame locating preview retains masks. All preview/histogram, saved thumbnails, detail/comparison, legacy and job export routes inherit the same effect. Bump thumbnail renderer version. Existing native decode/full RGB output allocations remain separately bounded; this is not a constant-total-memory renderer.

## UI and accessible names

App button **Local adjustments** opens dialog **Local adjustments**. Use dedicated modal, not new PhotoViewer gestures. Show the **whole upright corrected photo** with `frame:identityFrame()` and current other edits/masks; explain that crop/rotation remain applied in Develop/export. This keeps cropped-out endpoints reachable without rewriting them. Freeze this geometry and photo/incarnation throughout a gesture. Preserve the canvas node while a same-photo preview updates; abort/ignore stale requests, including mocks that ignore abort. On explicit close, abort active preview work. Retry mask preview is explicit; don't silently display another image's locating surface.

Props for `LinearGradientDialog`:
`{image:ImageRecord,adjustments:Adjustments,disabled:boolean,canUndo:boolean,canRedo:boolean,onChange:(masks:LocalMasks)=>void,onUndo:()=>void,onRedo:()=>void,onClose:()=>void}`.

- combobox Local adjustment; button Add linear mask; button Add radial mask.
- textbox Mask name; checkboxes Mask enabled, Invert mask, Show mask overlay.
- spinbutton Mask exposure (EV); spinbuttons Linear mask start X (%), Linear mask start Y (%), Linear mask end X (%), Linear mask end Y (%).
- region Linear mask canvas; handles/buttons Move linear mask start, Move linear mask end, Move linear mask.
- Radial equivalents: region Radial mask canvas; spinbuttons Radial mask start/end/center X/Y (%) and Radial mask feather (%); handles Resize radial mask top-left, Resize radial mask bottom-right, Move radial mask.
- Short inline Feather and kind-specific Invert explanations use aria-describedby. Long placement help is collapsed; header and completion actions stay outside the scrolling body.
- buttons Delete mask, Reset masks, Undo, Redo, Done, Retry mask preview.
- testids linear-gradient-preview, linear-gradient-start, linear-gradient-end, linear-gradient-axis.

Pointer draft is local/immutable, with exactly one onChange on pointerup using release coordinates; unchanged/cancelled gestures do not commit. Cancel on Escape, pointercancel/lostcapture, selection/history/disabled/photo-token transition and unmount. Pointer conversion uses actual SVG/image transform, with letterboxing handled; not the outer container. Keyboard arrows with a finer Shift step and numeric counterparts must enforce shared bounds/minimum separation. Commit names/exposure/numbers on blur/Enter, not every keystroke. Keep all edits through editor.change, never direct dialog saves. Reset masks sends only the empty group; Done closes rather than asserting successful save. Busy/Before guards remain consistent. App dialog keyed by photo ID plus record token.

Nonempty saved mask metadata counts as Edited (even disabled/zero EV); missing/fresh empty groups do not. Unrelated edit transfers preserve exact target masks; version-1 preset allowlists remain unchanged.

## File ownership

Backend writer: backend/raw_studio/models.py, frame.py, imaging.py, thumbnails.py, new local_masks.py; new tests test_local_masks.py and test_local_masks_integration.py plus backend-only compatibility tests as needed. No frontend/e2e/docs.
Frontend integration writer: types.ts, library-query.ts, editor.ts, App.tsx, optional api.ts/edit-transfer.ts only if needed; new local-masks-editor.test.ts and local-masks-integration.test.tsx, existing App/editor/query/WhiteBalanceDialog/FrameDialog/edit-transfer/export tests as needed. No LinearGradient* or backend/e2e/docs writes. Must supply LocalMask/LocalMasks types and identityLocalMasks() from types.ts. No new edit-transfer category.
Frontend UI writer: only new LinearGradientDialog.tsx/.css/.test.tsx and LinearGradientCanvas.tsx/.test.tsx plus new local-masks.ts/.test.ts shared UI validation/math helpers. Import LocalMask/LocalMasks from types.ts. No App/editor/types/other tests/backend/e2e/docs writes.
Parent: this contract, e2e/linear-gradient.spec.js, baseline/after UX-performance probes, docs, integration and review/publication. Parent owns builds: do not rebuild the production bundle during baseline/RED tests.

## Acceptance gates

Strict bounds/IDs/names/types; analytic endpoint/midpoint and nonsquare diagonal math; turns/flips/straighten/crop; reduced/full canonical mapping; adjacent regions/tile invariance; detail/lens/mask lossless PNG parity; all derived kinds; exact empty legacy pixels; Before/WB/stack exclusions; guarded persistence/current-vs-saved export; thumbnail invalidation and Edited filter. UI multiple masks/rename/invert/disable/delete/reset, one-gesture undo, cancellation and error recovery. Production-browser actual gestures on laptop/mobile, decoded preview/export pixel effects, unchanged endpoints after Frame edits, reload and actual supplied CR2 with source hashes. Independent review, complete unchanged-tree suites and exact-head Linux/macOS CI required. Target-Mac interactive performance and real-scene aesthetic quality remain separate.
