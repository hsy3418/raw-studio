# Export a photograph or a selected set

Batch export is being verified on the current feature branch. Consult VERIFICATION.md and the PR for completed checks; this guide is not a deployment or CI claim.

## Prepare

1. In **Develop**, Export targets the active photograph. In **Library → Catalog**, explicitly select the photographs to export; hidden/discarded selections are never included. Browse folders must first add photographs to Catalog.
2. Open **Export**. Review **Export photographs**: exact count, source filenames, output names, per-photo dimensions and edit source. The selection is captured; later browsing cannot silently retarget an accepted job.
3. Choose **Current edits where available** or **Saved edits only**. Current drafts may be exported even if saving failed; export does not mark those drafts saved. Saved-only uses an authoritative captured snapshot and rejects a target that changes before admission.
4. Choose JPEG or PNG, JPEG quality, and Original size, Long edge or Fit box. Full-size JPEG, Web JPEG (2048px) and Full-size PNG presets fill ordinary visible settings; these are output settings, not edit presets. Valid output settings are remembered, not target selections or destination paths.
5. Select **Prepare export**. The local service processes one photograph at a time. Progress names the current stage and each outcome rather than inventing smooth native-decoder percentages.

Output remains 8-bit RGB with embedded sRGB. Original EXIF/GPS is stripped. Resize is shrink-only after full-resolution edits; preview pixels are not used as an export source. A small final image still requires the existing full RAW decode/render memory budget.

## Download and retain

One photo offers **Download image**. A set offers **Download ZIP**, containing successful images and a manifest of every target's outcome. Successful files also have individual links. A partial/cancelled batch does not become a full success merely because its ZIP downloads. Names are sanitized and case-insensitive collisions receive numeric suffixes in captured order.

The browser chooses Downloads or asks where to save. Raw Studio cannot inspect existing destination files, select an arbitrary folder, overwrite originals, or prove that clicking a link saved a file to disk. The application uses direct local-service attachment URLs rather than retaining an entire archive as a JavaScript Blob. A failed transfer can retry the same prepared file without rerendering.

The initial UI keeps one current result accessible. Before preparing another batch, download what you need and explicitly **Discard prepared files** using the named confirmation. **Hide progress** only hides the panel; **Export progress** reopens it. Hiding never discards results or cancels work. The service retains at most eight jobs across local clients; this is not a multi-job history interface.

Prepared results are temporary, process-local and expire after one hour or service restart. Active downloads pin their files; discard/expiry must not remove a file under an ongoing transfer. User originals, saved edits and derived masters are not temporary export results.

## Cancellation and recovery

**Cancel export** is cooperative. The current native decode, resize or encode may need to finish before cancellation takes effect; progress explains this wait. Previously published successes remain downloadable. An incomplete current output is removed and untouched remaining targets are skipped. Cancelled ZIP preparation can be retried without rerendering the photographs and can be cancelled again.

Reload restores export tracking before requesting work that could wait on the renderer. A lost start response is not proof that nothing started: the client retains its request identity and looks it up rather than submitting another job. Pending admission is reported separately from definitive absence. If no job ID is known, cancellation targets that request identity and prevents a delayed original request from starting before the client forgets it. Cancellation markers are bounded and retained for one hour.

Missing/changed/inapplicable targets fail individually; valid peers continue. Spool exhaustion or an export-storage infrastructure failure can stop the remaining job. Cleanup failure keeps the affected storage reservation blocked until verified cleanup succeeds; an unrelated successful cleanup cannot clear another job's failure. If filesystem setup fails before an entry's identity can be verified, the app will not guess ownership or remove that existing entry automatically. Operator restoration/cleanup of the reserved scratch may be required. All failures remain visible, with no claim of atomic success across a set.

The configured application storage and its ancestors must be trusted and writable only by the intended app owner, with one service writer. The `.exports` namespace is reserved for this service, not shared with other applications or used to store unrelated files. Default creation modes are 0700 for directories and 0600 for files; existing permissions/ACLs remain an operator responsibility. Checks detect some substitutions but do not provide filesystem-wide atomicity against privileged or same-user processes changing the spool. External photo folders are handled separately by the source-validation boundary.

## Limits

- 1–200 unique explicit targets; one export/stack job admitted at a time, one rendered photo at a time.
- Existing 50-million-source/output-pixel budget, maximum output edge 32,768px; oversize requests are rejected, not silently resized.
- Job submission at most 2 MiB; ordinary request limits remain unchanged.
- Encoded image at most 256 MiB; image results at most 1 GiB/job; archive at most 1 GiB plus 8 MiB overhead. Global export spool at most 4 GiB, including staging/archive duplication, with a 256 MiB free-space reserve. These are storage limits, not a hard RSS guarantee.
- No high-bit-depth/print-profile export, cloud delivery, automatic destination-folder writes or original replacement.

See [contract](BATCH-EXPORT-CONTRACT.md), [performance process](PERFORMANCE-UX.md), and [verification](VERIFICATION.md). Linux/synthetic checks, supplied Canon CR2 pipeline checks, target-Mac behavior and real photographic quality are reported separately.
