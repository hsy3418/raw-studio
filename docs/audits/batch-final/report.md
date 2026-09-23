# Batch export final performance and UX audit

## Integrity and scope

Final unchanged probes and the batch-specific harness completed on the final ownership/metadata-guard source and unchanged production bundle. Raw measurements and all diagnostics are retained; `summarize.py` regenerates `aggregate.json`. This is Linux/headless Chromium evidence, not Mac, Safari, physical touch, screen-reader or image-quality validation.

Feature samples: **119** across **29** preparations: {'succeeded': 25, 'partial': 1} plus 3 real active RAW cancellations. Original-source and managed-copy preservation checks passed. Two Canon imports are independent identities of one supplied scene, not two-scene quality evidence.

## Unchanged workload compared with the pre-batch baseline

Compare `reuse-final` (the actual pre-batch baseline), not the earlier pre-reuse workload. Raw requests 285 → 285; thumbnails 165 → 165. Fitted Develop/RAW geometry and Library grid/card rectangles match at all three sizes.

| Width | Flow | Before median ms | After median ms | Delta ms |
|---|---|---:|---:|---:|
| 1440 | back_to_library | 37.15 | 21.90 | -15.25 |
| 1440 | detail100 | 338.02 | 335.88 | -2.14 |
| 1440 | develop | 136.87 | 134.07 | -2.81 |
| 1440 | library_load | 103.20 | 104.87 | +1.67 |
| 1280 | back_to_library | 20.66 | 22.31 | +1.65 |
| 1280 | detail100 | 335.42 | 334.83 | -0.59 |
| 1280 | develop | 136.55 | 136.15 | -0.41 |
| 1280 | library_load | 107.49 | 91.28 | -16.20 |
| 390 | back_to_library | 27.55 | 29.31 | +1.75 |
| 390 | detail100 | 229.64 | 229.54 | -0.09 |
| 390 | develop | 136.58 | 135.60 | -0.98 |
| 390 | library_load | 103.85 | 90.99 | -12.86 |

Each timing cell n=3; keep small shared-host shifts as observations, not causal regressions or statistically established speedups. All other flows/samples are in aggregate JSON. Existing hidden Library previews, below-fold mobile filename and short-laptop photo density remain.

Backend fixed 512×512 detail regions, two linked Canon copies, three cycles; OS caches not flushed:
- cold_pair: median 2048.47 → 2044.62ms; native decodes 6 → 6.
- warm_alternating_pair: median 182.26 → 181.50ms; native decodes 0 → 0.
- same_B_warm: median 181.66 → 181.05ms; native decodes 0 → 0.
- Cache bytes including descriptors: [269166684, 538333368]; sampled backend RSS peak 844353536 bytes. No cache-budget change or demonstrated native slowdown in this finite workload.

## New export workflow (no old batch speedup claim)

Synthetic single 301×201 PNG and pair 301×201/201×301 shrunk to a 100px long edge. Per-cell n=3; readiness includes UI polling/automation and proxy overhead, not just rendering or compositor paint. Native attachment completion is timed separately and verified from the completed download plus decoded pixels/dimensions/profile/metadata.

| Width | Workload | Capture ms | Prepare→ready ms | Download ms | Named discard ms |
|---|---|---:|---:|---:|---:|
| 1440 | single-original-png | 63.84 | 1427.94 | 68.02 | 207.97 |
| 1440 | pair-long100-png | 63.56 | 1417.79 | 65.68 | 226.30 |
| 1280 | single-original-png | 62.88 | 1403.31 | 42.07 | 157.26 |
| 1280 | pair-long100-png | 63.76 | 1392.90 | 55.03 | 183.51 |
| 390 | single-original-png | 63.54 | 1371.98 | 35.79 | 109.67 |
| 390 | pair-long100-png | 63.34 | 1356.42 | 34.21 | 125.48 |

### RAW and cancellation
- Canon two-photo long-edge256 JPEG capture-form-ready: 82.63ms.
- Canon two-photo long-edge256 JPEG prepare-terminal-and-link-ready: 5435.45ms.
- Canon two-photo long-edge256 JPEG direct-download-complete: 74.17ms, 20227 downloaded bytes.
- Canon two-photo long-edge256 JPEG named-discard-complete: 311.91ms.
- canon-cancel-1440: cancel acknowledgment 87.58ms; terminal 1391.66ms. Still running at acknowledgment; final counts {'total': 2, 'completed': 2, 'succeeded': 0, 'failed': 0, 'cancelled': 1, 'skipped': 1}.
- canon-cancel-1280: cancel acknowledgment 71.59ms; terminal 1127.91ms. Still running at acknowledgment; final counts {'total': 2, 'completed': 2, 'succeeded': 0, 'failed': 0, 'cancelled': 1, 'skipped': 1}.
- canon-cancel-390: cancel acknowledgment 54.45ms; terminal 1106.83ms. Still running at acknowledgment; final counts {'total': 2, 'completed': 2, 'succeeded': 0, 'failed': 0, 'cancelled': 1, 'skipped': 1}.

These RAW cases are n=1 each. Cancellation is cooperative and waited for the current native operation; no instantly interrupted decoder claim. Small resized outputs still required full RAW decoding. The 200-target dialog fixture used real tiny imports, captured at each viewport but submitted no render jobs: layout/capture only, not 200-photo throughput.

## Traffic, resources and usability

- Authoritative wire requests: **2231**; browser observations **1243** overlap and must not be added. Wire kinds: {'other': 844, 'metadata-capture-or-readback': 1081, 'prepare-post': 29, 'poll': 219, 'download': 26, 'discard': 29, 'cancel': 3}.
- Maximum wire in-flight: 6; by kind: {'other': 6, 'metadata-capture-or-readback': 1, 'prepare-post': 1, 'poll': 1, 'download': 1, 'discard': 1, 'cancel': 1}. Poll totals include both UI and explicit observer status reads, not UI-only concurrency or native parallelism.
- Sampled resources: {'rss_samples': 1817, 'disk_samples': 364, 'server_rss_bytes': 846229504, 'tree_rss_bytes': 846229504, 'managed_logical_bytes': 74594135, 'managed_allocated_bytes': 74633216, 'spool_logical_bytes': 39223, 'spool_allocated_bytes': 45056}. RSS every50ms, disk every250ms. Disk-null rows are missing observations, never zero; peaks above use real disk snapshots. Tree RSS excludes Chromium/proxy/sampler, and may miss brief child/peak allocations. Logical/allocated spool includes staging/results/archive; these small-output observations are not quota stress or hard RSS bounds.
- 96 geometry checkpoints: enabled Cancel/Close/Prepare/Hide controls are in-view and center-hit-testable before auto-scrolling. Native keyboard focus, browser-chrome boundary and return checks passed. Baseline photograph geometry is unchanged.
- Remaining workflow friction: preparation is asynchronous and roughly one-second polling contributes to readiness even for tiny images; a retained result requires explicit named discard before another export. Large target lists require nested scrolling and authoritative per-target metadata reads. These are measured/observed costs, not hidden by functional success.

## Diagnostics, attempts and cleanup

- Zero unexpected/unresolved errors. Retained diagnostic classifications: {'browser-discard-channel-event-after-verified-deletion': 29, 'expected-absence-read-after-verified-discard': 29}. Expected absence reads and DELETE-channel abort notifications are annotated only with exact successful named-discard/wire204/subsequent404 evidence, not silently removed.
- First harness attempt failed at CONNECT proxy setup before product measurements. Second completed flows/cleanup but lacked the verified-discard classifier; preserved as observer-development evidence, not presented as a passing run. The final classifier has ten positive/negative tests. Source manifests now include untracked implementation files and the helper. An LLM report worker later timed out; aggregation was completed directly from retained JSON with this script.
- Vision inspection was attempted but the provider rejected its temperature field. Screenshots remain evidence, with no visual-model inspection claim. Findings use live DOM, focus, hit tests, real requests and decoded artifacts.
- All owned jobs/images were removed/read back; spool empty, original hashes preserved, API/browser/proxy/sampler/service closed, owned PID/process group gone, port8000 free, scratch removed, source/bundle identities unchanged. See raw cleanup and identity records.

## Safety and verification boundary

The spool requires trusted configured storage/ancestors/permissions and one app writer. UNKNOWN filesystem identities refuse automatic removal and can require operator intervention; no arbitrary same-UID writer or filesystem-wide atomicity guarantee. Browser destinations remain browser-controlled. Edited output remains8-bit sRGB with sourceEXIF/GPS stripped.

The pipeline's initial124-case browser run started before the final metadata-constructor guard; its backend provenance is recorded separately. The unchanged probes and feature audit include that guard (source hashes retained). A subsequent complete backend/browser rerun and exact pushed-head Linux/macOS CI are final delivery gates, reported separately in VERIFICATION.md/PR rather than inferred here.
