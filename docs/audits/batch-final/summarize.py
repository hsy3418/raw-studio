"""Recompute batch audit totals from retained real measurements; no browser work."""
import collections
import json
import math
from pathlib import Path
import re
import statistics

HERE = Path(__file__).resolve().parent
BEFORE = HERE.parent / "reuse-final"

def read(path):
    return json.loads(path.read_text())

def stats(values):
    values = sorted(values)
    return {"n": len(values), "median_ms": statistics.median(values),
            "min_ms": values[0], "max_ms": values[-1],
            "p95_ms": values[math.ceil(.95 * len(values)) - 1], "samples_ms": values}

feature = read(HERE / "feature/batch-export.json")
before, after = read(BEFORE / "browser.json"), read(HERE / "unchanged/browser.json")
old_detail, detail = read(BEFORE / "detail.json"), read(HERE / "unchanged/detail.json")
resources = [json.loads(line) for line in (HERE / "feature/resources.jsonl").read_text().splitlines()]
assert feature["complete"] and not feature["unexpectedErrors"]
assert feature["expectedPreparationCount"] == feature["actualPreparationCount"]
assert feature["cleanup"]["identityUnchanged"] and feature["cleanup"]["portFree"]
assert not feature["cleanup"]["errors"] and feature["cleanup"]["scratchRemoved"]

comparisons = []
for width in (1440, 1280, 390):
    for flow in sorted({s["flow"] for s in before["samples"] if s["width"] == width}):
        b = [s["ms"] for s in before["samples"] if s["width"] == width and s["flow"] == flow]
        a = [s["ms"] for s in after["samples"] if s["width"] == width and s["flow"] == flow]
        assert a and len(a) == len(b)
        comparisons.append({"width": width, "flow": flow, "before": stats(b), "after": stats(a),
                            "delta_ms": statistics.median(a) - statistics.median(b)})
repeated = collections.defaultdict(list)
for sample in feature["samples"]:
    match = re.fullmatch(r"(1440|1280|390)-(single-original-png|pair-long100-png)-r\d+", sample["label"])
    if match:
        repeated[(int(match[1]), match[2], sample["flow"])].append(sample["ms"])
assert all(len(values) == 3 for values in repeated.values())
repeated = [{"width": w, "workload": workload, "flow": flow, **stats(values)}
            for (w, workload, flow), values in sorted(repeated.items())]
wire = feature["transportRequests"]
browser_events = feature["browserRequests"]
by_kind = collections.Counter(r["kind"] for r in wire)
concurrency = {kind: max(r["categoryInFlightAtStart"] for r in wire if r["kind"] == kind) for kind in by_kind}
disk = [row["disk"] for row in resources if row.get("disk") is not None]
resource_peaks = {
    "rss_samples": len(resources), "disk_samples": len(disk),
    "server_rss_bytes": max(row["serverRssBytes"] for row in resources),
    "tree_rss_bytes": max(row["treeRssBytes"] for row in resources),
    "managed_logical_bytes": max(row["totalBytes"] for row in disk),
    "managed_allocated_bytes": max(row["allocatedBytes"] for row in disk),
    "spool_logical_bytes": max(row["spoolBytes"] for row in disk),
    "spool_allocated_bytes": max(sum(f["allocatedBytes"] for f in row["files"] if f["path"].startswith(".exports/")) for row in disk),
}
geometry = []
for av in after["viewports"]:
    bv = next(v for v in before["viewports"] if v["width"] == av["width"])
    geometry.append({"width": av["width"], "develop_equal": av["geometry"]["develop"]["fitted"] == bv["geometry"]["develop"]["fitted"],
                     "raw_equal": av["geometry"]["raw"]["fitted"] == bv["geometry"]["raw"]["fitted"],
                     "library_rects_equal": all([e["rect"] for e in av["geometry"]["library"]["elements"][key]] == [e["rect"] for e in bv["geometry"]["library"]["elements"][key]] for key in (".library-grid", ".library-card"))})
assert all(all(v for k, v in row.items() if k != "width") for row in geometry)
control_failures = [{"label": g["label"], "control": c} for g in feature["geometries"] for c in g["controls"]
                    if c["text"] in {"Cancel", "Close dialog", "Prepare export", "Cancel export", "Hide progress"}
                    and not c["disabled"] and (not c["inViewport"] or not c["hit"])]
assert not control_failures
layout = [o for o in feature["observations"] if o["kind"] == "layout-only-200-real-targets"]
assert len(layout) == 3 and all(o["targetCount"] == 200 and o["submittedJobs"] == 0 for o in layout)
cancels = [{"label": s["label"], "ack_ms": s["acknowledgmentMs"], "terminal_ms": s["ms"],
            "active_at_ack": s["stillActiveAtAcknowledgment"], "counts": s["complete"]["counts"]}
           for s in feature["samples"] if s["flow"] == "active-cancel-native-terminal"]
assert len(cancels) == 3 and all(s["active_at_ack"] for s in cancels)
canon = [s for s in feature["samples"] if s["label"] == "canon-pair-long256-jpeg"]
terminal_counts = collections.Counter(o["job"]["status"] for o in feature["observations"] if o["kind"] == "terminal")
assert sum(terminal_counts.values()) + len(cancels) == feature["actualPreparationCount"]
assert len({o["job"]["id"] for o in feature["observations"] if o["kind"] == "admission"}) == feature["actualPreparationCount"]
result = {
    "source_identity": feature["identityAfter"], "sample_count": len(feature["samples"]),
    "preparations": feature["actualPreparationCount"], "terminal_counts": dict(terminal_counts),
    "cancellations": cancels, "canon": canon, "repeated": repeated, "unchanged_comparisons": comparisons,
    "unchanged_requests": {label: {"raw": sum(v["requestSummary"]["raw"] for v in data["viewports"]), "thumbnails": sum(v["requestSummary"]["thumbnailRaw"] for v in data["viewports"])} for label, data in (("before", before), ("after", after))},
    "backend": {"before": old_detail["summary"], "after": detail["summary"], "decode_before": old_detail["decode_totals"], "decode_after": detail["decode_totals"], "cache_bytes": sorted({r["cache_bytes"] for r in detail["requests"]}), "sampled_peak_rss_bytes": max(r["sampled_peak_rss_bytes"] for r in detail["requests"])},
    "wire_requests": len(wire), "browser_observations_nonadditive": len(browser_events), "wire_by_kind": dict(by_kind), "wire_max_inflight": max(r["inFlightAtStart"] for r in wire), "wire_kind_max_inflight": concurrency,
    "resources": resource_peaks, "geometry": geometry, "control_failures": control_failures, "layout": layout,
    "error_classifications": dict(collections.Counter(e["classification"] for e in feature["errors"])),
    "cleanup": feature["cleanup"],
}
(HERE / "aggregate.json").write_text(json.dumps(result, indent=2) + "\n")
lines = ["# Batch export final performance and UX audit", "", "## Integrity and scope", "",
         "Final unchanged probes and the batch-specific harness completed on the final ownership/metadata-guard source and unchanged production bundle. Raw measurements and all diagnostics are retained; `summarize.py` regenerates `aggregate.json`. This is Linux/headless Chromium evidence, not Mac, Safari, physical touch, screen-reader or image-quality validation.", "",
         f"Feature samples: **{result['sample_count']}** across **{result['preparations']}** preparations: {dict(terminal_counts)} plus {len(cancels)} real active RAW cancellations. Original-source and managed-copy preservation checks passed. Two Canon imports are independent identities of one supplied scene, not two-scene quality evidence.", "",
         "## Unchanged workload compared with the pre-batch baseline", "",
         f"Compare `reuse-final` (the actual pre-batch baseline), not the earlier pre-reuse workload. Raw requests {result['unchanged_requests']['before']['raw']} → {result['unchanged_requests']['after']['raw']}; thumbnails {result['unchanged_requests']['before']['thumbnails']} → {result['unchanged_requests']['after']['thumbnails']}. Fitted Develop/RAW geometry and Library grid/card rectangles match at all three sizes.", "",
         "| Width | Flow | Before median ms | After median ms | Delta ms |", "|---|---|---:|---:|---:|"]
for row in comparisons:
    if row["flow"] in {"library_load", "develop", "detail100", "back_to_library"}:
        lines.append(f"| {row['width']} | {row['flow']} | {row['before']['median_ms']:.2f} | {row['after']['median_ms']:.2f} | {row['delta_ms']:+.2f} |")
lines += ["", "Each timing cell n=3; keep small shared-host shifts as observations, not causal regressions or statistically established speedups. All other flows/samples are in aggregate JSON. Existing hidden Library previews, below-fold mobile filename and short-laptop photo density remain.", "", "Backend fixed 512×512 detail regions, two linked Canon copies, three cycles; OS caches not flushed:"]
for phase in detail["summary"]:
    lines.append(f"- {phase}: median {old_detail['summary'][phase]['median_ms']:.2f} → {detail['summary'][phase]['median_ms']:.2f}ms; native decodes {old_detail['decode_totals'][phase]} → {detail['decode_totals'][phase]}.")
lines += [f"- Cache bytes including descriptors: {result['backend']['cache_bytes']}; sampled backend RSS peak {result['backend']['sampled_peak_rss_bytes']} bytes. No cache-budget change or demonstrated native slowdown in this finite workload.", "", "## New export workflow (no old batch speedup claim)", "",
          "Synthetic single 301×201 PNG and pair 301×201/201×301 shrunk to a 100px long edge. Per-cell n=3; readiness includes UI polling/automation and proxy overhead, not just rendering or compositor paint. Native attachment completion is timed separately and verified from the completed download plus decoded pixels/dimensions/profile/metadata.", "",
          "| Width | Workload | Capture ms | Prepare→ready ms | Download ms | Named discard ms |", "|---|---|---:|---:|---:|---:|"]
for width in (1440, 1280, 390):
    for workload in ("single-original-png", "pair-long100-png"):
        cells = [next(r["median_ms"] for r in repeated if r["width"] == width and r["workload"] == workload and r["flow"] == flow)
                 for flow in ("capture-form-ready", "prepare-terminal-and-link-ready", "direct-download-complete", "named-discard-complete")]
        lines.append(f"| {width} | {workload} | " + " | ".join(f"{v:.2f}" for v in cells) + " |")
lines += ["", "### RAW and cancellation"]
for sample in canon:
    lines.append(f"- Canon two-photo long-edge256 JPEG {sample['flow']}: {sample['ms']:.2f}ms" + (f", {sample['bytes']} downloaded bytes" if "bytes" in sample else "") + ".")
for sample in cancels:
    lines.append(f"- {sample['label']}: cancel acknowledgment {sample['ack_ms']:.2f}ms; terminal {sample['terminal_ms']:.2f}ms. Still running at acknowledgment; final counts {sample['counts']}.")
lines += ["", "These RAW cases are n=1 each. Cancellation is cooperative and waited for the current native operation; no instantly interrupted decoder claim. Small resized outputs still required full RAW decoding. The 200-target dialog fixture used real tiny imports, captured at each viewport but submitted no render jobs: layout/capture only, not 200-photo throughput.", "", "## Traffic, resources and usability", "",
          f"- Authoritative wire requests: **{len(wire)}**; browser observations **{len(browser_events)}** overlap and must not be added. Wire kinds: {dict(by_kind)}.",
          f"- Maximum wire in-flight: {result['wire_max_inflight']}; by kind: {concurrency}. Poll totals include both UI and explicit observer status reads, not UI-only concurrency or native parallelism.",
          f"- Sampled resources: {resource_peaks}. RSS every50ms, disk every250ms. Disk-null rows are missing observations, never zero; peaks above use real disk snapshots. Tree RSS excludes Chromium/proxy/sampler, and may miss brief child/peak allocations. Logical/allocated spool includes staging/results/archive; these small-output observations are not quota stress or hard RSS bounds.",
          f"- {len(feature['geometries'])} geometry checkpoints: enabled Cancel/Close/Prepare/Hide controls are in-view and center-hit-testable before auto-scrolling. Native keyboard focus, browser-chrome boundary and return checks passed. Baseline photograph geometry is unchanged.",
          "- Remaining workflow friction: preparation is asynchronous and roughly one-second polling contributes to readiness even for tiny images; a retained result requires explicit named discard before another export. Large target lists require nested scrolling and authoritative per-target metadata reads. These are measured/observed costs, not hidden by functional success.", "", "## Diagnostics, attempts and cleanup", "",
          f"- Zero unexpected/unresolved errors. Retained diagnostic classifications: {result['error_classifications']}. Expected absence reads and DELETE-channel abort notifications are annotated only with exact successful named-discard/wire204/subsequent404 evidence, not silently removed.",
          "- First harness attempt failed at CONNECT proxy setup before product measurements. Second completed flows/cleanup but lacked the verified-discard classifier; preserved as observer-development evidence, not presented as a passing run. The final classifier has ten positive/negative tests. Source manifests now include untracked implementation files and the helper. An LLM report worker later timed out; aggregation was completed directly from retained JSON with this script.",
          "- Vision inspection was attempted but the provider rejected its temperature field. Screenshots remain evidence, with no visual-model inspection claim. Findings use live DOM, focus, hit tests, real requests and decoded artifacts.",
          "- All owned jobs/images were removed/read back; spool empty, original hashes preserved, API/browser/proxy/sampler/service closed, owned PID/process group gone, port8000 free, scratch removed, source/bundle identities unchanged. See raw cleanup and identity records.", "", "## Safety and verification boundary", "",
          "The spool requires trusted configured storage/ancestors/permissions and one app writer. UNKNOWN filesystem identities refuse automatic removal and can require operator intervention; no arbitrary same-UID writer or filesystem-wide atomicity guarantee. Browser destinations remain browser-controlled. Edited output remains8-bit sRGB with sourceEXIF/GPS stripped.", "",
          "The pipeline's initial124-case browser run started before the final metadata-constructor guard; its backend provenance is recorded separately. The unchanged probes and feature audit include that guard (source hashes retained). A subsequent complete backend/browser rerun and exact pushed-head Linux/macOS CI are final delivery gates, reported separately in VERIFICATION.md/PR rather than inferred here.", ""]
(HERE / "report.md").write_text("\n".join(lines))
print(json.dumps({"samples": result["sample_count"], "preparations": result["preparations"], "wire": len(wire), "resources": resource_peaks, "report": str(HERE / "report.md")}))
