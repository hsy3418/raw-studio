# Library workspace contract (issue #1)

Scope: dedicated Library view, automatic thumbnails, bounded grid rendering, Library/Develop navigation and durable browsing state. Search/filter UI, ratings, albums, multi-selection and new stacking behavior belong to follow-up issues, not this slice. Preserve a slot for future filters without inventing filter UI.

## Backend
- Keep GET /api/images backwards compatible (array of records). Published metadata is atomic; read-only catalog listing must not wait for HEAVY_LOCK held by stacking. Handle concurrent removal safely without exposing unpublished jobs.
- Add GET /api/images/{UUID}/thumbnail returning a JPEG of saved edits, max 320px longest edge, correct aspect and embedded sRGB profile. Render from preview.npy, never re-decode original/master for thumbnail requests. Support original/HDR/focus/noise through stored adjustments.
- Thumbnail rendering/caching must not wait on the stack HEAVY_LOCK. Use bounded independent concurrency, safe UUID validation, atomic persistent cache writes, bounded cache per image, invalidation when saved edits change, missing-image handling, and no resurrection on concurrent deletion. Serve privacy-safe cache headers and ETag/revalidation where appropriate. Optional query strings must not enable path access or unbounded cache entries.
- GET /api/images remains full metadata for compatibility; this release bounds DOM/thumbnail traffic via frontend pagination, not a claim of constant-memory catalog loading.

## Frontend
- Header navigation buttons accessible names 'Library' and 'Develop'; retain Develop filmstrip. Default to Develop on first visit for backward compatibility; remember chosen workspace for reload. With no active photograph, show Open photos and the local working-copy explanation instead of disabled editing/curve controls. Empty Library also offers Open photos and intentional file drag/drop, without switching workspace.
- Library section accessible name 'Photo library'. Thumbnail-size select accessible name 'Thumbnail size' with Small/Medium/Large options. At most 48 cards per page; 'Previous page'/'Next page' buttons and page/count announcement. Pagination qualifies as bounded rendering; do not create hidden thumbnail elements for the entire catalog.
- Single-click library card selects a browsing item locally without expensive Develop render; double-click or explicit 'Open in Develop' opens it via safe editor selection/flush. Library browsing selection can differ from active edit selection while stacking; opening Develop selection/mutations remain guarded during conflicts.
- Library thumbnails automatically request /api/images/{id}/thumbnail for current page only, with lazy loading and a stable saved-adjustments version token in URL (or equivalent reliable invalidation). Render actual originals and derived images with explicit RAW/IMAGE/HDR/FOCUS/NOISE badges. Failure placeholder and explicit retry; no per-render retry loops.
- Keep view, browse selection, thumbnail size, page, and scroll across Library/Develop changes and reload, using bounded validated local storage state. Clamp when catalog changes. Editor source selection/edits must not be silently lost; storage failures degrade gracefully. Do not persist entire image catalog/base64 thumbnails in browser storage.
- Develop filmstrip starts visible, reuses saved-edit thumbnail URLs, mounts at most 24 cards per page and preserves stable image-ID keys across autosave. Previous/Next photos and a range/total status appear only for multi-page catalogs so small libraries do not sacrifice photograph height to unused pagination. Selecting an image or refreshing a reordered catalog reveals the active page; manual paging does not change the edit session. Arrow keys/Home/End select across pages, preserving keyboard focus; scroller-only reveal never scrolls the whole document. Thumbnail failure has an explicit retry.
- Grid supports keyboard focus/navigation and Enter to open. No keyboard shortcut should hijack text/select inputs. Narrow viewport has no horizontal document overflow.
- Library navigation, paging, size and browsing remain usable during stacking; existing progress/cancel remains reachable without a mandatory blocking modal. Conflicting mutations/Develop changes remain disabled. Auto-opening existing stack dialogs must not repeatedly trap browsing. Keep existing stacking, save, export and undo tests passing.

## Verification
- Strict TDD per implementation layer: observe intended failing tests before implementation.
- Backend cache/invalidation/kinds, concurrency under HEAVY_LOCK, deletion races, UUID/path safety.
- Frontend navigation/pagination/thumb failures/persistence/keyboard/busy state tests and production build.
- Real-browser import → automatic grid thumbnails → open/edit → return/reload → thumbnail update; viewport/keyboard; actual stack browsing/cancellation.
- Document a reproducible large synthetic catalog benchmark with real timings and bounded DOM/thumbnail request assertions. Never call synthetic catalog performance a Mac/real-RAW benchmark.
