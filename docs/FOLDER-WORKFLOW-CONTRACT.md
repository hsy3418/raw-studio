# Direct folder browsing, multi-add and quick previews — #46

User priority: no path hunting, faster folder thumbnails, and add multiple photos together. This is an implementation contract, not completed verification.

## Decoder architecture decision

The user chose broader preview-format support with a separately isolated decoder rather than restricting quick previews to metadata-free JPEG/PNG. Rich TIFF/EXIF parsing in the service process is not an accepted delivery path: source-byte limits alone do not bound repeated/overlapping metadata allocations. A portable fixed-memory decoder inside a separate process is being validated; native Linux process limits do not establish a practical equivalent on the target Mac. The UI and full-quality Develop pipeline remain unchanged by this architecture decision. Worker memory/time/output enforcement, format support, overhead and macOS execution must be measured before this replacement is called complete. No unrestricted in-process fallback is permitted.

Baseline: main e8d60c4 is tree-identical to reviewed 0bff3112f45750be70ed9c0df5a32851a7969c7d (834 backend / 628 frontend / 81 browser tests, build, macOS 91 passed + 2 filesystem-specific skips in CI). A fresh baseline bundle was built; folder-workflow.spec.js failed at the missing Choose disk folder dialog. Parent owns docs/e2e/bundle. Backend owner owns backend/**; frontend owner owns frontend/**. No dependency updates expected.

## Folder chooser: frozen API/UI

The default **Add folder** action opens an in-app directory navigator, not a path prompt or a claimed native Finder dialog. Title **Choose disk folder**; place buttons use their returned names (**Home**, **Pictures**, **Drives**, **Mounts** when available). Directory buttons named **Open folder <name>**, **Parent folder**, breadcrumbs, **Previous folders** / **Next folders**, **Use this folder**, **Cancel**. Native disclosure **Advanced path** retains the old **Folder path** input and **Add folder** submit fallback. No pasted path is required for Home/Pictures/mounted-drive workflows.

Explicitly explain that these are folders on the computer running the local service; a remote browser cannot browse its own disk through the server. This implementation requires no GUI executable, subprocess or new native-dialog dependency. Home is the initial place; unavailable places are omitted. Cancel before submission never registers a folder. Once Use this folder or Advanced path registration is submitted, lock dismissal until its response; abort is not rollback.

- `GET /api/folder-browser/places` -> `{ places: [{id: string, name: string, path: string}] }`. Trusted server-known places: canonical Home, Pictures if available, macOS /Volumes or Linux /media and /mnt. Only bounded known places; no arbitrary roots supplied by the request. A small internal factory/function can be injected in tests.
- `POST /api/folder-browser/entries` with `{place_id:string, directory:string, offset:number=0, limit:number=48}` -> `{place:{id,name,path}, directory:string, entries:[{name:string,directory:string}], total:number, truncated:boolean, skipped_unsupported_names:number}`. Directory-only scan; limit<=100, at most5000 examined entries, sorted names, no symlinks/special files. Relative path validation/no-follow ancestor walk. Hidden dot-directories may be omitted and must be documented. No image/file content read or root registration during chooser browsing.
- `POST /api/folder-browser/register` with `{place_id:string,directory:string}` -> FolderRoot (201), same deduplication/max128 semantics as manual registration. Register only the confined browsed directory. Never resolve an attacker-swapped child symlink into a different authorized root. Retain existing Host/Origin/CORS restrictions on all routes.

UI guards stale place/directory/list/register responses with abort plus epochs; retries/cancel and permission/offline errors are actionable. Reuse roots discovery cancellation and navigation guards after successful registration.

## Folder multi-selection and addition

Folder grid: plain click exclusive selection, Ctrl/Cmd toggle, Shift range within the current page. Keyboard Space toggles; Shift range and modifier equivalents; Enter/single-photo Open in Develop remain compatible. Directory entries are never selected as photos. **Select page**, **Clear selection**, count labelled **Selected folder photographs**. Selections persist across pages within one directory, reset on root/directory changes; range anchors reset on page changes. Limit200 selected files per operation, disclosed. No implied recursive import.

**Add selected** prepares only the explicit ordered selected paths through existing `POST /api/folders/{id}/open`, sequentially. It adds linked Catalog records and full Develop previews without copying originals. No background thumbnail request may auto-add records. Show that originals stay on disk. Repeated additions deduplicate stable linked IDs and preserve edits.

Batch lifecycle belongs in Editor/App, not ephemeral FolderBrowser local promises. Own an immutable folder/path snapshot, integrate each successful record without reloading the full catalog per file, preserve any active unsaved session, and expose progress/current filename plus errors. **Cancel adding** stops after the current native preparation completes; do not claim to interrupt native work or roll back already added photos. Busy guards prevent conflicting imports/stack starts/deletes. Directory/workspace navigation and disposal must never let late completion activate another photo.

No automatic Develop switching at batch completion. Keep the added set and an explicit **Develop added photos** action that opens the first successful photo and carries the complete successful set into the filmstrip/previous-next outing. Saved edits must flush successfully before activation; guard pending activation across navigation/disposal just like current folder opens. Partial/cancelled operations show exact completed/failed/skipped counts, list failed filenames and retain completed Catalog records; develop only when the user explicitly chooses the reported successful set. An unsuccessful file must not silently replace another selected source. Batch state is session-only, not a new persistent server job.

Suggested public frontend batch state: status running/completed/cancelled, total, completed, addedIds, errors[{path,message}], currentPath. Exact internal shape belongs to the frontend owner. Preserve existing `openFolder` single-file callers and tests.

## Quick browsing previews

Diagnose and measure first. Current folder thumbnail requests call FolderRegistry.prepare on unindexed photos: full RAW decode + preview.npy + metadata, serially under the heavy lock. Separate quick browsing preview from that operation.

Reuse `GET /api/folders/{id}/thumbnail?path=...`. For already indexed records preserve saved-edit thumbnail/source validation and changed-file rejection; do not fall back to an unedited preview when indexed source verification fails. For unindexed files use a separate bounded browsing cache, not image metadata or preview.npy. Use bounded embedded-JPEG discovery from source bytes before pixel allocation, not native thumbnail extraction. The safety boundary rejects bitmap-only previews and unsupported JPEG modes. The superseding [isolated decoder contract](PREVIEW-WORKER-CONTRACT.md) forbids general-purpose image/metadata parsing in the service process: use capped Node/WASM decoding for JPEG/PNG/TIFF/WebP and bounded embedded-JPEG discovery for RAW, with bounded TIFF orientation fallback and no native RAW opening merely for browsing. Limit output to320px, validate decompression/pixel/byte bounds, no unrestricted full-RAW decode fallback. If no embedded RAW preview is available, report it honestly; adding the photo still generates its Develop preview.

Use read-only descriptor-confined linked_file access with existing before/after fingerprints and no-follow rewalk; no unsafe absolute path reopen. Separate at-most2 quick-preview worker slots from sequential heavy preparation so thumbnails cannot queue behind a whole page of Develop work. Cache publication must be atomic, revalidate source/cache identity, bound entries (256) and bytes (64 MiB), and not serve an indexed replacement generation's stale unedited preview. Offline cache is allowed only with explicit offline/cached disclosure; no bogus fresh status.

Response headers: `X-Source-Status: online|offline`, `X-Thumbnail-Kind: browsing-preview|saved-edits`, existing no-store. Plain img UI uses conservative **Browsing preview · source checked when added/opened** disclosure, and actionable **Preview unavailable · add photo to generate one** fallback; do not claim camera preview matches edits/export. Refresh folder thumbnail URLs after successful additions so saved-edit path can replace browsing previews.

## Verification

- Tight tests count full decode/prepare calls: browsing an unindexed RAW page must perform zero Develop preparations and create no catalog records; compare measured actual CR2 cold/warm timings before/after (Linux, not target Mac).
- API security: place validation, traversal/absolute/symlink ancestors, swap races on registration, bounded enumeration, offline roots and native filenames; preview unsupported/no-embedded/corrupt cases, orientation, cache bounds/publication, indexed edits/generation safety.
- Browser: choose a real temporary folder by navigating Home (no path entry); browse images with responsive placeholders; select two or more photos, add, inspect Catalog/Develop set, cancel/partial errors/stale navigation, original bytes unchanged; desktop/mobile geometry and keyboard.
- Preserve old path fallback/API workflows and actual Canon linked export/detail regressions. Test creation of invalid native filenames skips only filesystem-specific creation failures on macOS.
- Run targeted production browser/Node22/build gates first; final complete suites on an unchanged bundle, independent review, pushed exact-commit CI. No target-Mac/physical drive/native Finder picker claim without evidence.
