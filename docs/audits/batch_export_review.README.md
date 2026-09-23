# Finite batch-export review harness — authoring handoff

The harness has now been exercised. The first run failed during proxy setup because Playwright's API context uses CONNECT for plain HTTP; the observer now accepts only the owned plaintext origin and passes tunneled HTTP through the same accounting path. A second run completed all flows and cleanup but failed its error classifier on verified discard diagnostics. The classifier now requires exact named-discard completion plus wire DELETE204 and a subsequent GET404 for that job/phase; it retains the diagnostics and their proof rather than blanket-ignoring errors. Ten observer unit tests pass, including missing/failed/out-of-order evidence rejection. Earlier attempts remain preserved; final post-fix measurements belong to the separately named output run, not to these development attempts.

## Run after handoff

From `/root/projects/raw-studio-workspace`, use an output directory that does not already exist (its parent must exist):

```sh
/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/batch_export_review.mjs /tmp/raw-studio-batch-export-review-1 --shots
```

Omit `--shots` to retain DOM geometry/keyboard evidence without PNG screenshots. Do not launch alongside other native benchmarks, browser suites or builds. Do not rebuild during the run. This is a separate feature probe; rerun the original baseline probes **unchanged** independently.

Syntax-only check, safe while another suite owns the service:

```sh
/tmp/raw-folder-node22/node_modules/node/bin/node --check docs/audits/batch_export_review.mjs
```

## Fixed finite sequence

1. Refuse an occupied loopback port 8000; create private temporary managed storage. Start one owned production uvicorn service and confirm the listener inode belongs to that service. Existing services/storage are never stopped or reused.
2. At **1440×900 → 1280×720 → 390×844**, import a fresh, fixed-order solid-color synthetic PNG pair (301×201, 201×301). Run **n=3 single original PNG** and **n=3 pair long-edge 100 PNG** at each viewport. Each flow separately records Export-to-form-ready, Prepare-to-terminal-and-visible-image/ZIP-link, native download completion/bytes and named UI discard completion. Successful downloaded PNGs are checked against the full expected decoded pixel-array hash, not merely encoded bytes or one pixel.
3. At each size, n=1 pair fit-box 90×60 PNG and n=1 Web JPEG 2048 preset. Verify displayed/actual half-up shrink-only dimensions, preset control values, output-settings persistence after reload and real native artifacts. JPEG corner tolerance is 3 code values/channel; decoded hashes, profile and metadata results are retained, not advertised as photographic-quality validation.
4. Exercise one-current-result via **actual UI**: Hide → Export reopens the existing result without capture/POST; named discard Cancel preserves identity/files; reload preserves result/settings; normal next-job admission follows `discardViaUI`. No direct session token clearing, no API-only reset between normal jobs.
5. Real missing-target partial case: capture two targets, hash/verify and delete one managed image through the actual API before submission, download the real ZIP/manifest and confirm the valid peer, partial status and named discard.
6. Import **two copies of the actual supplied Canon `test-data/cr2/single/1P5A4470.CR2`**, not fabricated RAW data. One successful two-photo JPEG batch at long-edge 256, then one real active Hide/Reopen/Cancel attempt at each viewport with long-edge 128. Observe actual status/cancel responses and native-wait wording while active. At most these four two-item RAW jobs are attempted; no full-resolution output export or retry-until-fast/slow loop. RAW decoding itself remains full-resolution and can use substantial memory.
7. Import **200 real 7×3 PNG records once**, then capture/inspect the export dialog at all three viewports. Initial focus/heading/Cancel/first target/list geometry and hit tests precede field focus or deliberate scrolling; real Tab traversal, browser-chrome focus boundary and Escape return are recorded. Deliberately scroll the independent list separately. Never submit this set. This fixture measures layout/capture only, **not 200-photo rendering throughput**. There is no `route.fulfill`, invented metadata/job/status or fake download response.
8. Finally, quiesce browser, resolve ambiguous owned request identities, cancel/wait/discard any owned jobs, verify empty export spool, verify original bytes and saved adjustments, delete/read back every remaining owned image, stop/reap the owned service/process group/sampler/proxy, verify port and source/bundle identities, then remove storage. Cleanup failures preserve scratch and return failure rather than deleting away the evidence.

All fixture names, ordering, output settings and repeats are fixed. Fresh contexts isolate viewport settings; ordinary result reuse/reload inside a flow does **not** clear settings or tracking. The two Canon imports are one scene with two identities, not two-scene image-quality evidence.

## Evidence

- `batch-export.json`: parameters, commit/source/bundle/harness hashes, originals, settings, all samples, UI/keyboard observations, every transport/browser request, errors, phase/concurrency/resource summaries and cleanup results.
- `transport.jsonl`: append-only authoritative wire request/start/body-digest/headers/completion rows. A transparent owned loopback proxy forwards real headers and streamed bytes unchanged, including Chromium's native attachment channel. JSON request/response bodies up to 2 MiB are retained; binary uploads/downloads use byte counts and hashes. Every request occurrence counts; nothing is deduplicated away.
- `browser-events.jsonl`: overlapping browser request observations, **not additive** to transport totals. A browser download-channel `ERR_ABORTED` is only annotated as such when the same URL has an independently verified completed native artifact. Other failures remain unexpected/unresolved or explicitly cleanup-associated.
- `resources.jsonl`: independent Python sampler, current RSS every 50 ms for the uvicorn PID and its recursively discovered descendants, separately identified. Disk snapshots every 250 ms include every managed file and logical/allocated bytes, including all `.exports` staging, archive and result files. `disk: null` means no new disk scan in that RSS sample, not zero disk usage.
- `server.log`, `sampler.stderr.log`, saved genuine downloaded PNG/JPEG/ZIP artifacts, optional geometry screenshots.

Request phase refers to request **start**; end phase/duration is also retained. `poll` includes both UI polls and explicit audit status/readback calls. The browser trace can distinguish browser-observed polls; do not describe aggregate wire concurrency as UI-only concurrency or native worker parallelism. Native file completion is measured to the actual browser download temporary path; copying into the output directory and decoding/asserting the artifact occur afterward and are outside delivery latency.

## Limits and first-run integration checks

- This is Linux `/proc`/headless-Chromium evidence, not Mac, Safari, a physical phone, compositor-paint or screen-reader evidence. Sampling misses brief peaks/children. The proxy, automation and sampler add overhead; no comparison to a differently instrumented baseline is implied.
- Application/OS caches are not forcibly flushed; warm carryover is explicit. n=3 is a small sample; supplemental/RAW cases are n=1. No latency percentile/significance or hard RSS/storage-allocation bounds.
- Real cancellation may finish before the observer reaches Cancel/native-wait wording. The harness deliberately fails that coverage gap and preserves the attempt rather than fabricating or repeatedly submitting until cancellation happens. Inspect the real acknowledgment/status trace before deciding whether a narrowly scoped observer adjustment is needed.
- The transparent proxy must capture native downloads and API-context traffic on the installed Playwright/Chromium version. The harness asserts genuine native attachment requests/bytes; do not weaken it to browser-event-only evidence if integration differs.
- The installed Python environment must provide the existing native backend and Pillow helper dependencies, Chromium must already be installed, and the production bundle must already be built. Missing prerequisites fail; the harness never installs/builds or substitutes fixtures.
- All actions/native waits have finite timeouts; new phase admission stops after 40 minutes, with separate bounded cleanup. SIGINT/SIGTERM requests page shutdown and enters ordinary `finally` cleanup; SIGKILL/host loss cannot be made cleanup-safe. Ownership paths and append-only logs are persisted for recovery.
- An occupied port, missing Canon fixture, changed source/bundle, unexpected/unresolved error, count mismatch or cleanup failure produces a nonzero exit. A failed attempt is retained; use a new output directory for a corrected rerun.
