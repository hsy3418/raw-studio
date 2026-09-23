# Add and remove photographs in Library

## Add photographs

Use **Add photos** in the Catalog toolbar at any time, including after the first import. The header **Import** action and file drop remain available. Import makes app-managed working copies; linking through Browse folders keeps originals in place.

Import results report confirmed additions and per-file errors. **Show imported photos** switches to Catalog, clears search/filters, sorts by newest import, selects surviving additions and opens a page containing the first selected addition. This is an explicit change to the browsing view: later imports do not silently discard existing filters or move away from Browse folders. The first import into an empty Catalog is selected automatically only if you have not navigated, selected, or scrolled elsewhere while it runs.

Catalog import and reveal do not replace the active Develop photograph or discard its draft/history. Ordinary successful Develop imports still activate the new photograph; their results stay collapsed so they cannot cover the filmstrip. Use **Import results** to reopen them. Failed imports open file-specific details; a damaged file is not a reason to reconnect a healthy service.

A lost response can leave an unknown outcome. Check Catalog before repeating that file: uploads are not automatically resent. Results are temporary UI state, not a resumable import queue. Reload restores the catalog and saved navigation, not the import-results history.

## Remove a mistaken import

1. Select the intended Catalog card(s). Modifier/range selection can span pages.
2. Choose **Remove selected**. Delete/Backspace on a focused photo card opens the same confirmation; typing in Search does not.
3. Read the names and count. Cancel is initially focused.
4. Choose **Remove from library** only for those named targets.

Removal deletes app-managed copies, cached derivatives and edit metadata. External source files are not deleted. It cannot be undone; importing/linking again starts without those removed edits. Derived masters that belong to a removed record are app-managed artifacts, not external originals.

At most 200 photographs can be removed in one operation. The frozen Catalog selection is independent of the photo open in Develop. Removing B while A is being edited does not switch to B or discard A's draft. If the active photo itself is removed, continuation stays within the existing outing or clears the editor rather than opening an unrelated hidden photo.

Protected photos in running stack/export jobs cannot be removed. Linked-record generations are checked again under the backend mutation lock; a replaced linked record is rejected rather than deleting its replacement.

Partial results name failures and retain successful removals. An uncertain server/network outcome is not automatically retried. Check Catalog before attempting removal again. Import and removal result panels are mutually exclusive and can be reopened without overlaying each other.

## Browse and cull

Search remains visible. **Filters** opens sort, flag/rating, image-kind and saved-edit filters; an active indicator and **Clear search and filters** make restrictions visible even when collapsed. Pick/Reject, ratings, comparison, edit reuse and merge actions remain available. Reject is a classification only, never deletion.

Narrow-screen result feedback uses document/header flow instead of covering photo cards. The collapsed filter layout preserves existing thumbnail sizes and control hit targets.

## Deliberate limits

- This correction does **not** implement duplicate detection or automatic deduplication. Reimporting identical bytes still creates an independent copy. That needs an explicit skip-versus-alternate-copy policy, not silent merging of edited records.
- There is no delete-from-external-disk action, recycle bin, undo-removal, cloud import, or native Mac rewrite.
- Local Linux browser checks and macOS CI establish different things; a passed CI job is not a target-Mac interactive-performance measurement.
