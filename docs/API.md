# RAW Studio v0.1 contract

Local-first browser UI with a FastAPI service; no cloud, login, AI or remote image URLs. Image access requires explicit registration of a local folder root; subsequent operations accept only confined relative paths, not arbitrary raw-file reads. The folder chooser may enumerate directory names beneath trusted server-known places before registration, without reading image contents. Default server binds 127.0.0.1:8000. Frontend dev server 127.0.0.1:5173 proxies /api. Production frontend/dist is served by FastAPI when present. Repository root is resolved relative to source, not cwd. State lives in RAW_STUDIO_DATA_DIR (default .local-data/ at repo root), never committed. Backend package: backend/raw_studio; factory raw_studio.app.create_app(data_dir=None); ASGI raw_studio.app:app.

## Models

Adjustments (all defaults; unknown fields rejected):
- detail: `{luminance:0,color:0,sharpening:0}` by default; independent strict finite numeric strengths 0..100. Legacy defaults preserve exact old pixels. See [single-frame contract](SINGLE-FRAME-DETAIL-CONTRACT.md) for bounded neighborhoods, Before and reduced-preview semantics.
- lens: `{profile:null,distortion:false,vignetting:false,tca:false}` by default, strict booleans; opaque versioned profile ID, maximum 200 characters. See [lens contract](LENS-CONTRACT.md) for availability, errors and identity compatibility.
- frame: nested identity-default crop/orientation/aspect settings. See [Frame contract](FRAME-CONTRACT.md) for exact schema, bounds, operation order and integer mapping. Legacy records hydrate identity framing on read without rewriting their metadata.
- white_balance_red / white_balance_blue: strict finite float 0.25..4, default 1; linear sRGB correction gains with green fixed to unity, after camera decoding, not Kelvin.
- highlights / shadows: finite float -100..100, default 0; monotone display-luminance tonal adjustments before levels/gamma, not sensor highlight reconstruction.
- exposure: float -4..4 (EV), default 0
- contrast: float -100..100, default 0
- temperature: float -100..100, default 0 (relative RGB warmth, NOT absolute Kelvin RAW WB)
- tint: float -100..100, default 0
- saturation: float -100..100, default 0
- black_point: float 0..0.49, default 0
- white_point: float 0.51..1, default 1
- gamma: float 0.2..3, default 1
- curve: array of 2..16 {x:float 0..1,y:float 0..1}, default [{x:0,y:0},{x:1,y:1}]; strictly increasing x with endpoints x=0 and x=1. Piecewise-linear master curve in display-referred sRGB. No per-channel curve yet. All numbers finite.

ImageRecord: {id:UUID string,filename:string,width:int,height:int,is_raw:bool,created_at:ISO8601 string,captured_at?:ISO8601 string|null,adjustments:Adjustments}. Width/height reflect decoded orientation. Stored filenames are generated IDs; original names are metadata only.

`captured_at` is optional capture EXIF persisted on new imports: DateTimeOriginal, or DateTimeDigitized only when Original is absent. Invalid/missing values become null. Valid matching OffsetTime metadata is retained; otherwise the camera wall-clock timestamp has no fabricated timezone. Legacy and derived records may omit it. The frontend uses import/creation time as fallback for capture-date sorting and treats offsetless timestamps as browser-local time. Listing performs no RAW re-decode or metadata backfill. See [Library query contract](LIBRARY-QUERY-CONTRACT.md).

## Classification metadata

`ImageRecord.review` is `{rating:0,flag:"unflagged"}` by default. Rating is a strict integer 0..5; flag is unflagged/picked/rejected, independent of stars. Legacy reads hydrate defaults without rewriting files; new imported, linked and stack records publish defaults. Review is not part of Adjustments.

`PATCH /api/images/{id}/review` accepts a nonempty object with rating and/or flag and returns only `{id,review}`. Unknown fields, nulls, invalid flags and noninteger/out-of-range ratings return 422; absent images return 404. Updates reread under the image publication/deletion lock and atomically save only review fields, preserving source generation and adjustment representation. No heavy lock, source decode, thumbnail invalidation or original writes. Metadata-only classification is allowed for offline linked records. Reapplying/clearing is explicitly reversible; sequential UI batches are not atomic across records. Post-rename fsync failure returns an error although metadata may already be visible. See [culling contract](CULLING-CONTRACT.md).

## Disk-folder extension

`GET/POST /api/folders` list/register persistent local roots. `GET /api/folders/{id}/entries` browses one relative directory with bounded pagination; `POST /api/folders/{id}/open` explicitly prepares a linked source without an imported-original copy. The browser's multi-add queue calls this endpoint sequentially for its immutable selected set (at most 200); progress/cancellation is client-session state, not a new persistent server job. Full source constraints and errors remain in the [folder contract](FOLDERS-CONTRACT.md); the new [workflow contract](FOLDER-WORKFLOW-CONTRACT.md) defines chooser/addition behavior.

- `GET /api/folder-browser/places` -> `{places:[{id,name,path}]}` for available trusted Home/Pictures/drive locations on the service computer.
- `POST /api/folder-browser/entries` with `{place_id,directory,offset:0,limit:48}` -> `{place,directory,entries:[{name,directory}],total,truncated,skipped_unsupported_names}`. Strict confined relative directory, limit 1..100, at most 5,000 examined entries; only subdirectories, no symlinks or hidden dot-directories. No registration or image reads.
- `POST /api/folder-browser/register` with `{place_id,directory}` -> FolderRoot, status 201, with confined no-follow validation and existing deduplication/root budget.
- `GET /api/folders/{id}/thumbnail?path=<relative>` returns JPEG without implicitly creating a Catalog record. Unindexed sources use a bounded, session-only browsing cache (256 entries/64 MiB), at most two preview workers, and a bounded embedded-JPEG path for RAW. Indexed sources retain saved-edit rendering and source-generation verification. Headers: `Cache-Control: no-store`, `X-Source-Status: online|offline`, `X-Thumbnail-Kind: browsing-preview|saved-edits`. Missing/unsupported previews return 422; oversized input/preview/work budgets return 413. Unsafe, changed and failed-I/O sources must not be converted into offline-cache success.

`ImageRecord.source` identifies a linked root/relative path. Deleting a linked record removes only app-managed cached edits, never its disk source. Cached thumbnail labels remain conservative; fresh processing verifies the source. Unindexed browsing previews disappear on service restart; persistent roots, manifests and indexed edits remain.

## API
- GET /api/health -> {status:'ok',raw_supported:bool,version:'0.1.0'}
- GET /api/images -> ImageRecord[] (newest first). Reads atomically published metadata without waiting for the stacking/heavy-work lock; tolerates concurrent deletion. This compatibility endpoint still returns the full metadata catalog.
- GET /api/images/{id}/lens-profiles -> capture metadata, ready/unsupported state and reason, unique detected suggestion, compatible profiles with independent operation flags. Reads bundled-only profiles; never applies edits. Full schema in [lens contract](LENS-CONTRACT.md).
- GET /api/images/{id}/thumbnail -> saved-edit JPEG, longest edge at most 320px, embedded sRGB, generated only from preview.npy. Supports original/HDR/focus/noise records; two independently limited thumbnail workers do not block stack status/cancellation. One atomic cache entry per image is invalidated by saved adjustments. ETag/If-None-Match supports 304; headers include private, no-cache, must-revalidate and same-origin resource policy. UUID validation and missing-image behavior apply. Query version/retry tokens do not create extra disk entries.
- POST /api/images multipart `file` -> ImageRecord, HTTP 201. Accepted: .cr2,.dng,.nef,.arw,.raf,.rw2,.orf,.pef,.jpg,.jpeg,.png,.webp,.tif,.tiff. Validate decode, not only extension. 64 MiB file limit, 50 million decoded pixels limit. Fail with useful 400/413/415; no filesystem paths in errors. Decode using rawpy/LibRaw for RAW, Pillow for rendered images. Original bytes unchanged. Imports serial / bounded heavy work. Persist metadata and a downsampled linear RGB cache for previews (max edge 1280).
- POST /api/images/{id}/preview body Adjustments -> {image:'data:image/jpeg;base64,...',width:int,height:int,output_width:int,output_height:int,histogram:{red:int[256],green:int[256],blue:int[256],luminance:int[256]},clipping:{shadows:float,highlights:float}}. width/height are the actual reduced JPEG dimensions; output_width/output_height are authoritative framed full-resolution dimensions. Histogram uses displayed framed preview pixels; clipping fields are fractions 0..1. Does NOT save edits. Default identity request gives before view. Work off ASGI event loop. Response no-store.
- POST /api/images/{id}/detail body {adjustments:Adjustments,before:bool,x:int,y:int,width:int,height:int} -> lossless PNG data URL and source/output/region dimensions. Strict output-coordinate rectangle up to 1024×1024; 100% is one rendered pixel per CSS pixel. Same rendered pixels as the corresponding PNG export slice, sourced from original/native decode or float32 stack master, never the preview. Single nonblocking admission with a dedicated worker; 409 for conflicting processing. Bounded source cache and <=256×256 sampling tiles. See [inspection contract](INSPECTION-CONTRACT.md) for complete validation, cancellation and memory semantics.
- POST /api/images/{id}/white-balance body {frame:Frame,lens?:Lens,x:number,y:number}, with normalized framed-output coordinates in [0,1), samples a clipped 9×9 neighborhood of the genuine linear original/master. Returns replacement red/blue gains, sample RGB/count and decoded-linear-srgb basis; does not save. Shares inspection native admission/cache/cancellation lifetime and no-store headers. See [WB contract](WHITE-BALANCE-CONTRACT.md) for rejection thresholds and reset/tonal semantics.
- GET /api/images/{id} -> ImageRecord, `Cache-Control: no-store`. Exact-target metadata reconciliation under the image lock; no source decode or implicit rewrite.
- PUT /api/images/{id}/adjustments accepts legacy Adjustments or `{adjustments,expected_generation:string|null,expected_adjustments:Adjustments}` -> ImageRecord. New frontend writes use the guarded envelope; 409 on source-generation/persisted-setting conflict before mutation. Atomic file publication/fsync may fail after rename becomes visible; response errors do not promise rollback. UI debounces separately with no startup writes.
- POST /api/images/{id}/apply-edits with `{transfer,expected_generation,expected_adjustments,base_adjustments}` -> `{image,changed}`. Strict version-1 selected categories, semantic CAS, target validation and sparse unselected legacy preservation. UI sequences explicit targets with independent outcomes/history. See [edit-reuse contract](EDIT-REUSE-CONTRACT.md).
- GET/POST `/api/presets` list/create local named presets; PATCH `/api/presets/{id}` renames with expected_revision; DELETE uses expected_revision query; GET `/api/presets/{id}/export` returns portable versioned JSON. UUID-only bounded app-managed storage, strict transfer schema and corrupt-record diagnostics; import creates a new record. Full schemas, limits and uncertainty semantics are in the [edit-reuse contract](EDIT-REUSE-CONTRACT.md).
- POST /api/images/{id}/export body {adjustments:Adjustments,format:'jpeg'|'png',quality:int 1..100 default95} -> binary image with safe attachment filename. Full-resolution framed output (dimensions can change); baseline 8-bit sRGB output, embedded sRGB profile, NO original EXIF/GPS. Process from original, not cached JPEG. Serialize heavy work to limit memory. Response no-store.
- DELETE /api/images/{id} -> 204 permanently deletes app-managed copy and edits; never touches external sources. Retained only for legacy low-level clients and owned test cleanup. User-facing Catalog/Develop removal uses the recoverable POST instead; see [Recently removed contract](RECENTLY-REMOVED-PLAN.md).
- IDs validated as UUID and never used as arbitrary paths. Unknown ID ->404; malformed ID ->422; invalid adjustment ->422. Unsupported routes must not serve index.html as fake API success.

## Unified export jobs

The application uses one job contract for single-photo and explicit Catalog-set export. Existing binary `/api/images/{id}/export` remains compatible; it is not the new UI's preparation/download path.

- POST `/api/export/jobs` with a client request UUID, 1–200 unique image/generation/current-or-saved adjustment snapshots, and explicit format/quality/resize/sRGB/metadata/naming settings -> 202 job. This route alone allows at most 2 MiB; other normal request limits remain 64 KiB.
- GET `/api/export/jobs/{id}` and GET `/api/export/requests/{request_id}` -> bounded public job state, per-photo outcomes, exact output names/dimensions and artifact links. Pending admission returns 425 + Retry-After; cancelled-before-admission returns 410. Request-only 404 after a lost POST is not proof of nonacceptance.
- POST `/api/export/jobs/{id}/cancel` cooperatively cancels work. POST `/api/export/requests/{request_id}/cancel` acknowledges `{request_id,cancelled:true,job:Job|null}` and prevents delayed admission for a cancelled identifier. Cancellation markers are bounded to 200 with one-hour retention.
- GET `/api/export/jobs/{id}/files/{item_id}` streams a pinned native attachment. GET `/api/export/jobs/{id}/archive` streams a ZIP_STORED archive of successes plus an all-target manifest. POST the archive URL retries only ZIP creation; no photo rerender. DELETE `/api/export/jobs/{id}` explicitly discards terminal results, not originals/edits.

One export/stack admission and one rendered photo at a time; status/cancel avoid the heavy lock. Resize is shrink-only after full editing with canonical frame dimensions and shared half-up rounding. Fixed output remains 8-bit embedded sRGB with source EXIF/GPS stripped. Source-context validation extends through encoding and precedes output publication. Source-specific failures do not stop valid peers; spool infrastructure errors can.

The UI retains one current result and requires explicit named discard before another preparation, avoiding inaccessible retained jobs on admission rejection. It resumes tracking before lock-blocked catalog/preview requests, never automatically duplicates an uncertain POST, and does not treat a clicked link as proof of browser disk save. Temporary spool limits, expiry, idempotency, cleanup ownership and the complete strict JSON types are in the [batch-export contract](BATCH-EXPORT-CONTRACT.md); use instructions are in the [guide](BATCH-EXPORT.md).

## Stacking extensions

Image records additionally expose `kind: original|hdr|focus|noise` and mode-specific provenance. Derived results export from their stored linear master rather than a source original. HDR adjustments include the tone-mapping extensions in its contract; focus/noise use ordinary defaults.

- [HDR API and processing contract](HDR-CONTRACT.md)
- [Focus API and processing contract](FOCUS-CONTRACT.md)
- [Noise API and processing contract](NOISE-CONTRACT.md)

Each mode has POST `/api/{mode}/jobs`, GET `/api/{mode}/jobs/{id}`, POST `/api/{mode}/jobs/{id}/cancel`, and GET `/api/images/{id}/{mode}-master`. Modes share exclusive nonblocking job admission and active-source deletion protection. Completed records persist; active job status is process-local.

## Processing and honest limits
RAW decode: camera white balance, no auto brightness, linear 16-bit sRGB output via rawpy; initial decode may clip beyond the decoder's output range. Edits: optional calibrated lens vignetting then distortion/TCA resampling on verified native axes, frame rotation/flip/straighten/crop in linear RGB, optional single-frame luminance/chroma denoising and constrained luminance sharpening in signed asinh-compressed RGB, then linear white-balance correction and EV, optional HDR tone mapping, then sRGB transfer, monotone highlights/shadows, levels/gamma, contrast, relative warmth/tint, saturation, piecewise curve, clipping for display/export. This is a prototype, not Lightroom-equivalent highlight recovery or color calibration. Standard image imports honor EXIF orientation and convert embedded ICC to sRGB where possible. Preview histogram is display-referred, not raw sensor statistics. Rendered originals assumed sRGB if no profile. Return clear errors for malformed ICC. No file uploads to third parties.

## Frontend behavior
React + TypeScript + Vite. Professional quiet dark photo-editor layout, image list/filmstrip, dropzone, import picker, real histogram SVG/canvas, controls for every implemented adjustment, master curve editor (accessible numeric point controls acceptable), before/after, reset, undo/redo, explicit busy/error states, JPEG/PNG export. Autosave edits debounced and show status. Abort/ignore stale preview responses; avoid applying one image's controls to another. No nonworking crop/stacking buttons. HDR, focus and noise stacking are implemented; astrophotography remains planned. No demo photos misrepresented as user imports. Preserve viewing images if server reconnects.
