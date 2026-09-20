# Browse disk folders in place

Raw Studio's **local companion service** can browse photo folders on internal storage and connected external HDDs/SSDs. No per-file import is needed and original files are not copied into the catalog.

## Use it

1. Start the service on the computer connected to the disk and open **Library → Browse folders → Add folder**.
2. Paste an **absolute folder path**, for example `/Users/yourname/Pictures/Outing` or `/Volumes/PhotoSSD/Outing`, then confirm **Add folder**. In Finder, Option-right-click the folder and use **Copy … as Pathname**. Paths refer to the service's computer, not a remote browser device. `~` shortcuts and remote URLs are not accepted.
3. Open subfolders, browse thumbnails, and use the page controls. Double-click a photo or select it and choose **Open in Develop**.
4. Edit and export normally. Edits and derived previews remain in app-managed storage; the disk original stays untouched.

**Catalog** switches back to the existing library of imported copies and photos indexed while browsing. **Rescan folder** refreshes the current directory. Registered roots survive service restarts; bounded folder/page navigation is remembered in the browser. Opening the same registered path preserves its image ID and edits. Registering a parent and child separately creates distinct logical roots; there is no content-wide duplicate-photo reconciliation.

The first version uses a path field, **not a native macOS folder chooser**. It browses directories on demand, not a recursive background watcher. Newly added files appear after rescan; thumbnail preparation happens lazily. A file does not need a permanent imported original copy to become editable.

## Offline and changed files

If a drive/folder is unavailable, a retained directory listing and prepared thumbnails can still be displayed as cached derivatives. These are not proof that the source is currently available. Fresh opening, preview generation, full-resolution detail, export and stacking require the registered source and valid identity. Reconnect the unchanged source at its original path and rescan to recover. A different mount path requires a new registration; automatic drive relocation is not implemented.

A changed file is not silently accepted with old edits. Processing reports a recoverable conflict and preserves old edit metadata. If replacement was intentional, remove its cached catalog entry, then reopen it to create a fresh unedited entry. **Removing cached edits is irreversible**; preserve wanted settings/backups first. Rescan does not silently reset or reinterpret edits.

For linked images, **Delete selected** opens **Remove linked photograph?**. **Remove cached edits** deletes only this app's derived caches and edit metadata, never the disk photograph or containing folder. Existing uploaded photos keep their original “delete local copy” behavior. Removing an indexed entry does not hide the physical file from folder browsing; it can be indexed again. Forget/remove-root and automatic file relocation are not included yet.

## Safety and limits

- Explicit registration is required before relative-path access. Existing loopback/Host/Origin restrictions remain; do not expose this unauthenticated local service publicly.
- Relative paths cannot escape roots. Symlink components and special files are rejected; unsupported image formats are omitted. Native filenames outside the strict UTF-8/path contract are skipped with an omission count, not allowed to break the entire listing.
- Source readers use held read-only descriptors, with content fingerprint checks around processing. Native readers need offset-zero handling on descriptor-backed paths. Path substitution cannot redirect a held reader; another process can still write to the same inode, so checks detect ordinary changes rather than promise globally atomic filesystem snapshots.
- Roots are capped at128. Each directory scan examines at most5,000 directory entries **before filtering**; a truncation notice means the listing is partial. The UI shows48 entries per page. The latest128 directory manifests are cached. Unsupported files can consume the scan budget.
- Source size and decode pixel limits remain64MiB and50 million pixels. Native preparation is coordinated with existing heavy processing; retry when busy. Processing uses one server process/worker.
- Only metadata and derived caches are stored. Total indexed preview storage still grows with browsed photos; this is not a fixed-size disk cache or archival catalog. Keep originals backed up independently.

## Verification boundary

Automated tests exercise temporary internal-folder and disconnected-drive simulations, nested directories, page/request bounds, traversal/symlink protections, read-only originals, source replacement, publication races, edits/export/detail and existing stack workers. The supplied Canon CR2 is exercised as a linked original. Real browser geometry checks ensure thumbnail cards fit inside their scroller and pagination does not overlap them.

Linux temporary-folder tests do not prove physical removable-drive behavior or macOS permission prompts. A dedicated macOS CI smoke job exercises native descriptor access and folder/RAW tests; its actual result is reported on the PR. Finder permissions, removable-volume remount/rename behavior on the user's Mac, Safari and large-library performance still need target-device validation. See [contract](FOLDERS-CONTRACT.md) and [verification](VERIFICATION.md).
