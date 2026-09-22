# Isolated browsing decoder — #46

The user explicitly chose broad preview support with an isolated decoder, not reduced-format metadata stripping. This supplements FOLDER-WORKFLOW-CONTRACT.md and supersedes its in-process Pillow decoding path. No web UI or full-quality Develop engine rewrite.

## Validated foundation / ownership

Disposable proof: /tmp/finite-wasm-probe/{README.md,cap.mjs,worker.mjs,run.mjs,wasm-report.json,results.json}. Pinned @imagemagick/magick-wasm 0.0.43 (Apache wrapper; retain all bundled NOTICE/license material). Stock wasm32 hash `5a4ed1017eda113144c86ae839c22c610afebcfebfa22b1da18e00e98d78b0f7`, 16 MiB initial / 4 GiB max; validated transformation changes only defined memory maximum to256 MiB. Engine growth above max throws before allocation. The public initializeImageMagick(WebAssembly.Module, config) accepts it. Synthetic JPEG/PNG/TIFF/WebP and actual Canon embedded JPEG ran successfully in fresh Node22 children. This does not establish a total RSS ceiling or native macOS resource-limit behavior.

Node worker owner: frontend/preview-worker/**, frontend/package.json + package-lock.json, backend/worker_tests/** ONLY. Python integration owner: backend/raw_studio/** and backend/tests/** ONLY (not backend/worker_tests). Parent: docs, e2e, CI, final build/benchmark/review. Neither worker changes UI components. Frozen IPC below permits parallel implementation.

## Executable / process boundary

Node entry `frontend/preview-worker/decoder.mjs`, dependencies installed by existing `npm --prefix frontend ci`; pin the runtime dependency exactly. Worker tests under backend/worker_tests/*.test.mjs run via new frontend script `test:preview-worker` (not discovered by Vitest). Do not commit node_modules or generated wasm binaries; hash-check and cap the trusted installed wasm bytes in memory at worker startup. Fail closed on version/hash/layout changes.

Production Python launches a fresh process for each uncached preview, with at most2 existing preview-worker slots. Use a small stdlib-only Python launcher that sets RLIMIT_CPU (soft8/hard10 seconds), RLIMIT_CORE=0, then execs Node; do not use preexec_fn in the multithreaded server. Parent enforces a hard15-second wall deadline and kills/reaps the owned process group on deadline, invalid output, failure or cancellation. Exit observation uses `waitid(WNOWAIT)` where CPython exposes it, and Darwin `kqueue`/`EVFILT_PROC`/`NOTE_EXIT` on macOS. The leader is not reaped until after group kill; the authoritative exit status comes from the subsequent wait. Darwin’s zombie-only group EPERM is accepted only after `getpgid` reports no live leader and a bounded `proc_listpids(PROC_PGRP_ONLY)` snapshot contains exactly the unreaped leader; failed or ambiguous probes remain errors. Kernel rationale: [pinned XNU killpg1](https://github.com/apple-oss-distributions/xnu/blob/2c2f96dc2b9a4408a43d3150ae9c105355ca3daa/bsd/kern/kern_sig.c#L1667-L1713) and [group enumeration](https://github.com/apple-oss-distributions/xnu/blob/2c2f96dc2b9a4408a43d3150ae9c105355ca3daa/bsd/kern/proc_info.c#L364-L474). No shell or pickle. No unlimited stderr/stdout capture.

Node flags: --max-old-space-size=96, --max-semi-space-size=8, --v8-pool-size=1. OS address-space caps are not assumed portable; WASM linear memory is the native image-decoder allocation boundary. V8 old-space is not the entire JS/process RSS. Explicitly document bounded input/artifact/output buffers plus engine/runtime overhead; do not call this an OS filesystem/network sandbox.

Use explicit child environment with only necessary execution/locale/temp settings and deterministic single-thread settings; do not inherit API keys, NODE_OPTIONS, PYTHONPATH, preload/debug hooks or arbitrary parent credentials. Python -I/-B launcher; Node executable resolved deliberately and must exist. Missing dependency/unsupported launcher -> actionable preview-unavailable/503, never an unsafe in-process fallback.

## Frozen arguments and IPC

Node arguments: `--fd <decimal descriptor> --format <JPEG|PNG|TIFF|WEBP|RAW>`. No user path/name/URL, no arbitrary coders. Parent passes only the held read-only original descriptor. Worker validates descriptor is a regular file, sizes it, allocates at most64 MiB, reads with explicit finite byte counts, and checks source size/stat consistency afterward. No unbounded fs.readFileSync(fd). Source identity/fingerprint and final no-follow rewalk also remain in the parent linked_file scope until child completion and cache publication.

Worker stdout is a <=1024-byte UTF-8 JSON header followed by exactly the declared JPEG bytes:

Success: `{"ok":true,"width":320,"height":213,"length":12345}\n<JPEG>`
Failure: `{"ok":false,"code":"invalid|limit|unavailable","message":"safe bounded generic message"}\n`

A fully handled failure frame exits zero, just like a completed success frame; the strict `ok`/`code` fields determine the HTTP error. Crashes, signals, incomplete output and any nonzero exit are rejected as invalid, never accepted as success.

Success output <=256 KiB, width/height 1..320, JPEG signature and no trailing data. Parent caps total stdout at256 KiB+1024, stderr at8 KiB while reading; it validates JSON field types/ranges, exact byte length, process exit and deadline. Returned messages are safe static text, not decoder traceback/file contents. Invalid/flooded protocol, signal/crash or timeout becomes a controlled preview error with the service still responsive. No fallback decoder in the service process.

## Decoder behavior and limits

All general-purpose metadata and pixel decoding runs INSIDE capped WASM. Parent must not invoke Pillow/ExifRead/native RAW metadata parsing on untrusted image data merely to browse or validate worker output. Source hashing, finite reads and bounded simple header helpers are permitted; do not return to patching individual metadata-field amplification cases.

Allow only JPEG/PNG/TIFF/WebP normal inputs and an explicit RAW embedded-preview path. Policy disables external delegates, filters, filesystem paths, pseudoformats, disk/map/file spill. ResourceLimits are defense-in-depth: 192 MiB pixel cache, profile limits, finite dimensions/list length and decoder time; they are NOT the primary memory cap. Decode a single frame, orient once, resize to <=320, output JPEG with normalized orientation and no EXIF/XMP. Retain bounded valid ICC or implement/test an explicit conversion to sRGB; never label unconverted pixels with a fabricated sRGB profile.

RAW must never demosaic/unpack sensor data just for browsing. Try a capped ImageMagick/LibRaw thumbnail-only ping/profile path only if its actual API behavior is proved with Canon data and upstream control flow; permit encoded thumbnail extraction under the worker cap. If unavailable, a bounded existing-JPEG extraction path inside the worker is acceptable, with honest RAW-format limits. No full-RAW fallback. Missing embedded preview returns invalid/unavailable and explicit Add can still use the normal full-quality pipeline.

The first integration must demonstrate ordinary JPEG/PNG/TIFF/WebP and the supplied Canon CR2. Broad format support is not a promise that every file below the source-size limit fits the preview memory/time budget. Multipage/animated input uses the first frame if supported, otherwise fails explicitly; not an unbounded collection decode.

## Tests / delivery gates

- TDD before production integration: parent unsafe decoder must not be invoked; bridge launch/FD/env/deadline/protocol tests with small controlled child fixtures; no silent fallback.
- Same capped artifact: memory.grow beyond max fails without successful large allocation. Actual decoder resource exhaustion under a lowered test-only cap fails while a normal-cap control succeeds. Runtime configuration must never permit a cap above256 MiB.
- Policy rejects pseudoformats, external paths/URLs and delegates. Bad dependency hash/layout fails closed before decoding.
- Real encoded JPEG/PNG/TIFF/WebP and Canon previews; orientation/ICC assertions; malformed overlapping TIFF/EXIF fixture; bounded IPC overflow, early EOF, crash, hang, stderr flood, child reaping, source mutation/symlink/eviction races and warm-cache validation.
- Adapt existing browsing tests to the worker boundary while preserving their source/format/security assertions; remove unused in-process unsafe decoder helpers. Do not weaken tests into mocks that claim real decoder support.
- Node worker tests and Python bridge/integration tests run in Linux and macOS CI with Node22/dependencies installed BEFORE backend tests. Parent updates CI and setup docs. No Mac enforcement claim from Linux-only output.
- Rebenchmark cold/warm three-CR2 page after integration; report added isolation startup overhead honestly. Re-run frontend/build/browser and full backend on final code, independent security review, exact pushed-commit CI. No public deployment or merge implied.
