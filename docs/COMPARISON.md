# Compare two photographs

In **Library → Catalog**, select exactly two photographs and choose **Compare selected**. Existing Ctrl/Cmd-toggle, Shift-range and keyboard selection work; only explicitly selected records in the current query are eligible. Original/original and original/stack-result pairs are supported. Unindexed folder files must first be added to Catalog.

## Read-only views, explicit targets

- Left/right initially follow your query order. Each side names its photograph, original/derived kind and edit state.
- Comparison captures a snapshot of saved edits, or the current unsaved edit session when present. **Current edits (unsaved)** describes that snapshot. Comparison does not change or synchronize adjustments and never duplicates originals.
- **Before** switches only that side to the original/default master rendering; it is not a RAW sensor-mosaic or highlight-recovery view.
- **Swap sides** moves the displayed photographs and their view state. **Edit left/right** opens the photograph actually shown on that side in Develop, respecting existing save-failure and switching guards.
- **Back to Library** or Escape returns to the previous selection, page, query and scroll. Comparison itself is temporary, not a saved album or second edit history.
- Import/export and conflicting actions cannot silently target a hidden Develop photo while comparison is open. Observed source-generation replacement invalidates comparison rather than attaching old settings to replacement pixels.

## Fit, full detail and linked movement

**Fit** uses a reduced preview. **100%** uses the same full-resolution region renderer as Develop inspection: one rendered output pixel per CSS pixel, including the effect of current crop/straighten/lens/detail/tone settings. Zoom can magnify those pixels to 400%. A high-DPI screen still uses CSS-pixel semantics, not one camera pixel per physical panel pixel.

Drag or focus a detail pane and use arrows to pan. With **Link pan and zoom** checked, mode, zoom and the requested normalized upright-source position are shared. With it unchecked, each pane moves independently. Re-linking adopts the active side's visible position. Before remains independently selectable.

For different dimensions/crops, matching positions mean matching fractions of the upright source width/height, then mapping through each photo's own Frame. Crops and viewport edges may clamp independently. **This is not automatic feature alignment**: nearby moments, shifted cameras, derived alignment crops and different lens corrections need visual judgment. The displayed disclosure makes that limitation explicit.

Mobile layouts may stack the two panes vertically. Each has its own filename and controls; scrolling to the other side does not change its state.

## Loading, failures and resources

The pair shares one request scheduler for preview and full-detail work. It coalesces rapid gestures into the latest request per side and permits only one fetch at a time. Busy retries are bounded; **Retry preview/detail** is explicit after failure. A reduced preview is never presented as loaded 1:1 detail. Old regions disappear when their identity/rectangle changes.

Leaving comparison aborts/invalidate browser work. A native RAW decode can still finish before releasing server admission; cancellation is not a promise of immediate LibRaw interruption. Source validation and the existing single native-operation limit remain in force.

A two-entry disposable decoded-original cache avoids repeatedly decoding a fitting pair. Its **total payload/staging budget is unchanged** from single-photo inspection; only one mapping is active. When two originals do not fit, least-recently-used data is evicted rather than raising the bound. Derived masters are mapped directly, not duplicated. The cache is not an archive, and failures fall back to correct decoding without changing originals.

## Performance and UX evidence

The [before baseline](audits/comparison-baseline/report.md) records repeat timings, raw request counts, memory/cache samples, recovery checks and existing UI friction. The [after review](audits/comparison-after/report.md) records the matching samples and remaining UX friction. Warm alternating 512×512 RAW-pair median dropped from 4,117.28 to 365.19 ms across three Linux cycles; cold pair time stayed about 4.1 s. Actual cache disk use doubled for a fitting pair while the aggregate ceiling and one-active-mapping policy stayed unchanged. Larger browser regions still showed visible latency, and mobile panes require scrolling. These measurements precede the final Escape-guard-only correction; full final-bundle regression results are recorded separately. Fixtures/platform and small sample counts are documented; p95 from three samples is the maximum, not a stable tail estimate.

Baseline alternating fixed 512×512 requests for two copied Canon CR2 files re-decoded every time; the cache change addresses that measured bottleneck. First decode is still full-source work, and a larger/uncacheable pair may still be slow. No target-Mac, Safari, physical-drive or two-scene image-quality claim follows from Linux synthetic/fixture tests.

See [comparison contract](COMPARISON-CONTRACT.md), [inspection semantics](INSPECTION.md) and [verification](VERIFICATION.md). This feature does not introduce edit copying, presets, batch export or automatic quality ranking.
