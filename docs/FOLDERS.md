# Browse folders and add photographs in place

Raw Studio's **local companion service** browses internal storage and connected external HDDs/SSDs. Folder photos are linked, not copied or moved; edits and full Develop previews stay in app-managed storage.

## Choose a folder without finding its path

1. Open **Library → Browse folders → Add folder**.
2. In **Choose disk folder**, start from **Home**, **Pictures**, or the available **Drives/Mounts** location. Open directory buttons, use breadcrumbs or **Parent folder**, then choose **Use this folder**.
3. Browse subfolders and their preview grid. No path entry is required for this normal flow.

The chooser is part of the web interface, **not a native Finder dialog**. It browses the computer running the local service—not a different computer merely viewing the webpage. Start the service on the Mac connected to your photos. Hidden dot-directories are omitted; inaccessible locations show an error/retry. Cancel before confirmation does not register a root; once registration is submitted, wait for it to finish.

**Advanced path** retains manual absolute-path registration for locations outside the offered places, for example `/Users/yourname/Pictures/Outing` or `/Volumes/PhotoSSD/Outing`. `~` shortcuts and remote URLs are not accepted.

## Add multiple photos together

- Click a photo for an exclusive selection; Ctrl/Cmd-click toggles it. Shift-click selects a range within the current page. Space toggles a focused photo; Shift with arrows/Home/End extends a page range. **Select page** and **Clear selection** provide pointer alternatives.
- Selections can span pages within the same directory. Changing root or subdirectory clears selection; changing page resets the range anchor. Directory entries are never added recursively. An operation is limited to **200 photographs**.
- Choose **Add selected**. The service prepares selected photos sequentially and adds linked records to **Catalog**. Progress shows the current filename and completed/failed/skipped counts. Browsing alone does not add records.
- **Cancel adding** stops after the current photo finishes; already completed additions remain. It does not promise to interrupt native decoding or roll back added photos.
- On completion, **Develop added photos** explicitly opens the successful set: one active editing canvas, with the added set in the filmstrip and previous/next navigation. A failed save blocks activation rather than discarding existing edits. Batch completion itself never changes the active photo. Addition details hide after successful activation to preserve photo space; **Addition results** reopens them, and **Hide addition details** does not cancel work or remove records.
- Partial failures name the failed files and retain successful additions. Choosing **Develop added photos** then uses only the disclosed successful set. A new addition does not reset existing edits or create another copy of an already indexed linked photo.

Double-click or **Open in Develop** remains available for a single selected photo. Batch progress is browser-session state: completed records persist, but an unfinished queue is not resumed after a reload. A currently running server preparation may still finish.

**Rescan folder** refreshes the directory. Registered roots and edits survive service restarts; folder/page navigation is remembered in the browser. Registering parent and child directories separately creates distinct logical roots; there is no content-wide duplicate-photo reconciliation.

## Faster browsing previews

An unindexed RAW uses bounded embedded-JPEG discovery rather than native thumbnail extraction, a full RAW decode or Develop preparation. Source reads, JPEG bytes, dimensions and parsing work are bounded before pixel decoding. RAW source orientation uses only bounded TIFF IFD0 entries; bitmap-only and unsupported JPEG preview formats fail closed with a placeholder. JPEG/PNG/TIFF/WebP metadata and pixel decoding run in a disposable Node/WASM process, never through Pillow in the service’s browsing path. These small browsing previews may differ in crop/color from the editable image and do not establish full-resolution quality. The UI labels them **Browsing preview · source checked when added/opened**.

If no embedded preview is available or the source cannot be read, a placeholder explains that adding the photo can generate its Develop preview. There is no silent full-RAW decode fallback for every visible thumbnail. Indexed photos keep the existing saved-edit thumbnail path, including source/generation validation.

The decoder has a **256 MiB WASM linear-memory maximum**, separately bounded input/IPC buffers, V8 heap flags, CPU limits and a 15-second wall deadline. These are not a total-RSS ceiling or an OS filesystem/network sandbox. Node 22 and `npm --prefix frontend ci` are runtime prerequisites; missing dependencies fail closed. See [worker contract](PREVIEW-WORKER-CONTRACT.md) and [implementation/third-party notices](../frontend/preview-worker/README.md).

Quick previews have an independent two-worker limit and a **session-only cache capped at 256 entries and 64 MiB**. Restart loses unindexed browsing previews; registered folders, directory manifests and indexed edits/previews persist. Source fingerprints and no-follow revalidation remain enabled on cold and warm preview reads.

The earlier in-process prototype’s **0.168 s cold / 0.065 s warm** measurements do not describe the isolated decoder now used here. The original full-preparation baseline was **3.953 s cold / 0.097 s warm** for three copies of the supplied Canon CR2. The final isolated-path measurement is **0.964 s cold / 0.065 s warm**, including fresh child/engine startup. Cold launched three children; warm launched none. Each phase performed six source hashes, zero native RAW opens/unpacks/preparations, and created zero Catalog records. Three cached JPEGs occupied 37,284 bytes. This run overlapped backend verification on the same host; OS caches were not flushed. These are not browser-paint, external-drive or target-Mac benchmarks. Reproduce with:

```sh
.venv/bin/python backend/benchmarks/folder_previews.py
```

## Offline and changed files

Unavailable folders can show retained listings and previously validated cached previews with an offline/cached disclosure. This does not prove that the original is currently available. Unindexed offline previews are available only while their browsing-cache session survives. Fresh Develop, detail, export and stacking require the registered source and valid identity.

Reconnect an unchanged source at its original path and rescan. A different mount path requires registration again; automatic drive relocation is not implemented. An indexed file changed on disk is rejected rather than silently applying old edits to different pixels. If replacement was intentional, remove its cached Catalog entry and reopen/add it. **Removing cached edits is irreversible**; preserve wanted settings first.

For linked images, **Delete selected → Remove linked photograph? → Remove cached edits** removes only app caches and edit metadata, never the disk photograph or containing folder. The physical file remains visible in folder browsing. Uploaded copies retain the existing delete-local-copy behavior. Root removal and recursive watching are not included.

## Safety, bounds and verification

- The chooser lists only directories within trusted server-known places. It does not register or read image contents until the explicit confirmation/opening boundary. Registered roots authorize image access; loopback/Host/Origin restrictions remain required. Do not expose this unauthenticated local service publicly.
- Relative paths cannot escape roots; symlink components and special files are rejected. Unrepresentable native filenames are omitted with a count. Source readers hold read-only descriptors, hash content before/after use and rewalk the pathname before publication. These detect ordinary changes, not globally atomic filesystem snapshots against simultaneous external writes.
- At most 128 registered roots, 5,000 examined directory entries per scan, 48 displayed entries per page, and 128 retained folder manifests. Unsupported files consume the scan budget. Source limits remain 64 MiB and 50 million pixels; native Develop preparation still has its own time/memory cost. Use one server worker.
- Only the disposable quick-preview cache has the fixed bound above. Indexed Develop previews and edit storage grow with explicitly added photos; this is not an archival catalog. Keep independent original backups.
- Automated tests cover real temporary-directory navigation without pasted paths, selection, addition/cancel/partial errors, source preservation, no implicit indexing, cache/registration races, and the supplied Canon CR2. macOS CI covers native descriptor, chooser and preview tests. Exact results are recorded in the PR and [verification history](VERIFICATION.md).
- Physical drive behavior, Finder/macOS permissions, Safari and target-Mac performance still need device testing. See the [workflow contract](FOLDER-WORKFLOW-CONTRACT.md) and [original source-safety contract](FOLDERS-CONTRACT.md).
