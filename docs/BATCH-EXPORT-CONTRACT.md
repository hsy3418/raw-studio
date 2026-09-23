# Unified single/batch export — planned contract (#12)

Implementation follows selective edit reuse/presets (#11), on separate branch `feat/batch-export`, stacked on PR #50 (`d86f4f829651bb965d52ac30c5a6b95ef2aa58f4`). No merge is authorized. The just-completed `reuse-final` audit and complete 1425 backend / 881 frontend / 113 browser tests are the unchanged baseline for this slice; source and bundle identity were verified before new writers. Initial production-browser RED (`e2e/batch-export.spec.js`) fails at disabled Library Export after two explicit selections, not import/setup. This document defines implementation acceptance, not a claim that the batch feature already exists.

## Targets, settings and browser behavior

One unified export job for 1–200 explicitly selected catalog records. Develop selects only the active image; Library selects the current reconciled set, never the old Develop target or hidden selections. Freeze ordered UUIDs, generation, full nested adjustments, edit-source label and output settings before submission. Default uses current session edits when available, saved edits otherwise. Option `Saved edits only` reads authoritative metadata and checks it again at admission. Export never saves or modifies history; failed/uncertain saves remain visibly failed/uncertain. Source/master bytes unchanged.

Dialog `Export photographs` (including single photo). Show exact count, scrollable filenames, per-photo final name/dimensions, current-unsaved/saved status; select `File format` (`jpeg`/`png`), `JPEG quality`, `Output preset`, `Resize` (`original`/`long_edge`/`fit_box`), `Long edge`, `Maximum width`, `Maximum height`, and `Edits to export` (`current`/`saved`). Fixed policy: 8-bit sRGB, embedded profile, source EXIF/GPS stripped. Output presets Full-size JPEG, Web JPEG — 2048 px, Full-size PNG only fill ordinary visible controls. Versioned remembered settings must be strictly validated; never persist selection/drafts/destination paths as output settings.

`Prepare export` starts one job. Native decoder/encoder operations may delay cancellation; no instant-cancel claim. Progress can hide/reopen without cancel; browsing permitted while conflicting mutations and Develop activation stay guarded. Per-photo outcomes and stage, not invented smooth native progress.

Successful single job offers `Download image`; multiple offers `Download ZIP` plus individual successful attachments. Direct same-origin download URLs, no giant JS Blob/base64, no automatic N-download storm. Browser controls destination and collisions with existing downloaded files; Raw Studio cannot inspect/overwrite user destination files. Link activation is not proof of disk save. Temporary local-service results expire; originals are never destinations.

Sanitize source stem to ASCII letters/digits/._-, trim unsafe leading/trailing dots/spaces, bound stem length, fallback photo, append -edited and jpg/png extension. Resolve case-insensitive collisions deterministically in captured order with -2/-3 suffix, reserving length. IDs are server filenames internally; never use user names as storage paths. Server is authoritative; confirm displayed names against returned preparation/job data.

## Sizing and renderer

Keep existing RAW decode, lens, FrameRenderer, spatial filtering and tone algorithms. Reuse canonical framed integer dimensions (rotation, safe straighten canvas, crop floor/ceil epsilon rules). From framed W,H:
- original: s=1
- long_edge L: s=min(1,L/max(W,H))
- fit_box Bw,Bh: s=min(1,Bw/W,Bh/H)
- output width=max(1,floor(W*s+0.5)), height likewise; Python and TS half-up agree.

One Pillow LANCZOS resize after full-resolution editing, shrink-only. Do not downsample linear source or reinterpret preview scaling as full editing. Enforce existing <=50MP source/output budget and <=32768 per edge before allocations, reject rather than silently shrink. Serial decode/full RGB allocation can still use substantial RSS; smaller outputs do not establish smaller RAW decoding memory.

## API shape (freeze before implementation dispatch)

`POST /api/export/jobs` -> 202 ExportJob:
`{client_request_id:UUID, items:[{image_id:UUID,expected_generation:string|null,adjustments:Adjustments,edit_source:'current'|'saved'}], settings:{format:'jpeg'|'png',quality:int,resize:{mode:'original'}|{mode:'long_edge',long_edge:int}|{mode:'fit_box',width:int,height:int},profile:'srgb',metadata:'strip',naming:'source-edited'}}`.

Complete snapshots for 200 photos need a narrowly scoped <=2MiB streamed/Content-Length request bound only here; all other normal mutation bodies stay <=64KiB. Strict finite schema, unknown fields rejected. Same request UUID plus same validated payload returns existing job; differing payload 409. Save request UUID before POST, provide lookup/recovery by request UUID without duplicate rendering after lost response. Recovery must not blindly submit a different body. Structural invalidity 422, oversized 413, shared admission busy 409. Missing/replaced/inapplicable target becomes per-item failure without discarding valid peers.

- GET `/api/export/jobs/{id}` -> status
- GET `/api/export/requests/{client_request_id}` -> known job or 404 (recover lost acceptance)
- POST `/api/export/jobs/{id}/cancel`
- GET `/api/export/jobs/{id}/files/{item_id}` attachment
- GET `/api/export/jobs/{id}/archive` attachment
- POST `/api/export/jobs/{id}/archive` archive-only rebuild (no rerender)
- DELETE `/api/export/jobs/{id}` discard terminal results only

Job contains request UUID, settings, created/expiry timestamps, exact per-item authoritative summary (image_id,item_id,filename,output_name,width,height,edit_source), status queued/running/succeeded/partial/failed/cancelled, stage/current filename, cancel flag, counts, per-item pending/running/succeeded/failed/cancelled/skipped outcome/message/artifact size/URL, separate archive state/error/URL. No filesystem paths/tracebacks. Status/cancel acquire short metadata locks, never HEAVY_LOCK or filesystem scans. Legacy POST single export remains compatible through shared renderer/encoder; new single/batch UI uses job contract.

### Admission recovery and retained-result UI

Register request identity before blocking metadata admission. Pending lookup returns HTTP425 with Retry-After (not404). Add `POST /api/export/requests/{request_id}/cancel` -> `{request_id:string,cancelled:true,job:ExportJob|null}`. It cancels an admitted job or safely records cancellation before/during admission; a delayed original POST must not start after this acknowledgment. Bound cancellation markers (at most200, one-hour retention), never silently evict an unexpired marker to admit more; repeated same-ID cancellation is idempotent. Canceled-before-admission lookup returns410. Unknown request lookup404 is NOT definitive rejection while a lost POST could still arrive: retain tracking and offer identifier cancellation, never auto-submit another UUID. Known-job status404 can still represent expired/restarted result. Validate cancel responses and fence late original POST responses by epoch.

The initial UI intentionally owns one current export result. Preparing another requires explicit disposition of the existing result: show its downloads/progress and named discard confirmation rather than replacing its tracking or silently discarding files. Rejected new admission must never lose previous results. The service's eight-result retention bound also supports other local clients; a multi-job history UI is not implied. Hide/reopen is not discard. ExportProgress distinguishes rejected/discarded/canceled/unavailable terminal states from uncertain active requests; an ineffective Retry status control must not appear without tracking.

### Storage trust and incomplete ownership

The export spool is a reserved, trusted application namespace, separate from untrusted images and external source folders. Its configured storage directory and ancestors, permissions/ACLs, and exclusive single application writer are operational prerequisites. New directories/files request 0700/0600. Same-UID processes or privileged writers with access to that namespace are not a security boundary; POSIX mkdir does not return an atomic creation descriptor, and stat/open/stat does not prove creator identity against arbitrary filesystem writers. Detected substitution still fails closed as defense in depth. Restart recovery recognizes reserved scratch conventions within this namespace, not cryptographic ownership of arbitrary user files.

Resource registration must distinguish UNKNOWN from VERIFIED identity. Register partial creations immediately, but promote directory identity only after successful descriptor/path validation; an early pathname stat alone is only a candidate. Register complete file accounting before fdopen/fstat, verifying through the exclusive creation FD. A bounded read-only identity retry may aid cleanup without resuming an operation that already failed. Never acquire ownership by restatting an unknown pathname later. Unknown existing entries block automatic deletion/admission; independently established absence plus successful parent validation/sync can release them. Persistent setup failures can therefore require operator restoration/cleanup of reserved scratch. All descriptor/stream/response handoffs must close or transfer ownership exactly once on every failure.

## Processing and quotas

Focused ExportJobs service shares nonblocking admission with HDR/focus/noise. Protect selected source IDs immediately; include exports in source-deletion checks before and after HEAVY_LOCK acquisition. Return 202 before native work. One worker, one photo at a time; retain admission/source protection through cleanup. HEAVY_LOCK covers each full read/render/encode lifecycle and is released between photos.

Held `source_context` and lens validation remain around decode/master mapping through encoding; compare actual decoded and catalog dimensions, detect generation/source races, exit source validation successfully BEFORE output publication. Close full arrays/native mappings between items. Check cancel before/after decode, between existing render tiles, before/after resize/encode, and under final publication barrier. Do not publish a canceled current item; already published successes remain available, remaining items skipped.

Encode directly to exclusive bounded disk spool in app-managed `.exports/`, outside catalog discovery. Count all staging/results/archive duplication and pinned downloads against quotas while writing, not just after. Suggested initial hard limits: item <=256MiB, aggregate image results <=1GiB/job, archive <=1GiB+8MiB, global spool <=4GiB, free-disk reserve >=256MiB; <=8 retained jobs with one-hour terminal expiry. Count metadata/work as bounded too. On ENOSPC/quota infrastructure failure stop remaining work honestly. Startup may clean only recognized owned export scratch directories; no arbitrary recursive storage cleanup. Process-local jobs expire on restart with clear client recovery message.

Downloads must pin artifacts against expiry/discard until streaming finishes. Active/downloading results cannot be evicted. Cleanup errors must not silently reset counters/admission or authorize over-budget new work. Partial current output removed. ZIP_STORED streams already compressed successes in bounded chunks plus small JSON manifest listing all target outcomes (no absolute paths/source metadata). Archive failure/cancel retains files and exposes archive-only retry. Status must distinguish full, partial and canceled even if a ZIP is downloadable.

## Frontend lifecycle

Reuse #11 session persisted/live snapshots and generations. Reserve briefly during capture/settling in-flight writes, never silently replace live drafts with saved defaults. Deep-clone all nested adjustments. After job acceptance, captured data immutable despite browsing/filtering/query changes. Poll roughly 1s, one request in flight, errors mean status unavailable not falsely failed. Store job/request identifier before dependent work. Resume status BEFORE library/preview requests on reload, then safe browsing restoration. Hide/reopen progress; Cancel export stays responsive while processing; cancellation progress text explains native wait. Failed saves not cleared by successful export.

## Frozen types, UI props and ownership

ExportJob JSON (all keys explicit):
`{id,client_request_id,status,stage,current_item_id:null|string,cancel_requested:boolean,created_at:string,expires_at:null|string,settings:ExportSettings,counts:{total,completed,succeeded,failed,cancelled,skipped},items:ExportItem[],archive:{status:'not_needed'|'pending'|'running'|'ready'|'failed'|'cancelled',url:null|string,bytes:null|number,error:null|string}}`.
`ExportItem = {id:string,image_id:string,filename:string,output_name:string,width:null|number,height:null|number,edit_source:'current'|'saved',status:'pending'|'running'|'succeeded'|'failed'|'cancelled'|'skipped',error:null|string,bytes:null|number,download_url:null|string}`. `completed` is number of terminal items, including failures/skips; source names are authoritative admission metadata where available. A missing source may use its ID as error label; client still retains captured name for display. Job/Item id are opaque UUID strings; URL fields only same-origin server-generated paths.

Frontend capture type in `export-types.ts`: `ExportTarget = {image_id:string,expected_generation:string|null,filename:string,width:number,height:number,current_adjustments:Adjustments,saved_adjustments:Adjustments,current_unsaved:boolean}`. On opening, capture ordered selection then read each exact metadata target sequentially to obtain authoritative saved settings. Reserve while capturing, cancel/discard stale results on scope/generation changes, no hidden target inclusion. Settling existing writers must never retry failed writes; capturing/exporting never forces persistence or clears errors. Before submission validate displayed names/dimensions/settings against frozen targets. Saved-mode server CAS catches changes after capture; current-mode uses captured live edits. No mid-job edit/preset lookup.

`ExportDialog` props: `{targets:readonly ExportTarget[],busy:boolean,error:string|null,onPrepare:(settings:ExportSettings,editSource:'current'|'saved')=>void,onClose:()=>void}`. Title `Export photographs`. Persistent versioned settings logic and `exportDimensions`/`exportNames` helpers live in `export-settings.ts` (UI owner), types in `export-types.ts` (domain owner). A top-level safe Cancel/header must stay visible when the target list or settings overflow. Export sizes/filename list recalculate visibly with edits source/settings; input invalid states cannot start. No hidden download after acceptance.

`ExportProgress` props: `{job:ExportJob|null,busy:boolean,error:string|null,cancelling:boolean,onCancel:()=>void,onRetryStatus:()=>void,onRetryArchive:()=>void,onDiscard:()=>void,onClose:()=>void}`. Title `Export progress`; `Hide progress` closes only display, header `Export progress` reopens; `Cancel export` stays reachable. `Retry status`, `Retry ZIP`, `Discard prepared files` are explicit actions where applicable. Downloads are native anchors role link named `Download image` for single success / `Download ZIP` for ready archive; individual success links name `Download <output_name>`. Show browser destination/expiry/partial/cancellation limits. Never fabricate browser completion. Application onDiscard must request named confirmation or component must confirm first before invoking.

Types/API methods owned by domain worker: export-types.ts and export-api.ts exports `exportApi.start(request)`, `.status(id,signal?)`, `.byRequest(requestId,signal?)`, `.cancel(id)`, `.retryArchive(id)`, `.discard(id)`. Add AbortSignal to start/capture/poll methods as needed without changing request schemas. Capture via existing api.image. Domain validates responses and fences epochs/IDs. Job startup/status recovery is integrated into Editor before heavy library/preview work; exact IDs remembered in sessionStorage, no full catalog/drafts persisted there. Existing master download paths stay unchanged. Old `exportImage` API method may remain for compatibility/tests, but main UI single/batch path uses jobs.

Backend owner: `backend/raw_studio/app.py`, `security.py`, `imaging.py`, new export_models.py/export_jobs.py/export_storage.py as needed; backend tests only. Existing models.py changes only if needed for resize-compatible legacy ExportRequest; no frontend/docs/Git changes. Preserve source contexts/locks and add cancellation callback with defaultNone to existing render path without changing default pixels. A bounded encoder sink must NOT expose a fileno path that lets Pillow bypass write-time byte/quota checks.
Frontend domain/integration owner: `frontend/src/editor.ts`, `App.tsx`, `export-types.ts`, `export-api.ts`, relevant editor/App/API tests. Own types and integration, no UI component/settings files. Do not modify existing edit-reuse controls/history except adding export busy/snapshot guards.
Frontend UI owner: new `ExportDialog.tsx`, `ExportProgress.tsx`, `Export.css`, `export-settings.ts`, associated tests only. Import types from export-types.ts, no App/editor/API files; implement frozen props/labels. Parent owns existing/new e2e files, docs, final build/test sequencing and Git. No concurrent production builds/Playwright/native suites. Backend writer may run short targeted unit/native tests; large full-RAW exports must be serialized through parent.

## Verification matrix

- API serial one-item and batch exact decoded PNG parity; real dimensions for tiny/thin/crop/rotation/straighten and rounding boundaries; strict settings/preset persistence.
- Current dirty/saved snapshots and target-generation races; import/linked/derived masters remain byte-identical across success/failure/cancel/cleanup.
- Actual supplied Canon CR2 full/resized JPEG/PNG decode, profile/metadata and output dimensions; no camera-quality generalization.
- Pause native decode: status/cancel responsive, cross-stack admission and deletion protected until final cleanup. Partial failures, quota/ENOSPC/fsync/rename, archive failure/retry, restart recovery, idempotency and pinned download/expiry/discard races.
- Production browser replaces old disabled-Library-export implementation assertion with stronger A Develop -> B/C Library -> exact B/C filenames/decoded pixels/ZIP contents, never A. Retain failed-save export and original byte checks. Query/selection changes after capture cannot retarget.
- Desktop/short-laptop/mobile/keyboard focus, hide/reopen/reload, cancellation, retry, no arbitrary folder promises.
- Fresh baseline from #11 final unchanged tree before writers; unchanged performance probe before/after plus export-specific timings, sampled RSS/spool peak, request concurrency and actual CR2. Record limits/tradeoffs, not hard RSS/Mac claims.
- Independent review; complete final backend/frontend/build/browser, exact-head Linux/macOS CI. Publish stacked PR, no merge.
