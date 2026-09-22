# Finite browsing preview worker

Production entry: `decoder.mjs`. This is a fresh-process **browsing** decoder, not
an image development engine, a total-RSS limit, or an OS filesystem/network
sandbox. The Python parent owns admission, descriptor authorization, CPU/wall
limits, environment filtering, source identity/fingerprint revalidation,
process-group disposal, and bounded IPC collection. See the frozen
[`PREVIEW-WORKER-CONTRACT.md`](../../docs/PREVIEW-WORKER-CONTRACT.md).

## Install and run

Use Node 22, on Linux or macOS; no native Node ABI addon or external ImageMagick
executable is required. macOS execution remains a CI/integration gate, not a
claim inferred from the Linux run.

```sh
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend run test:preview-worker
# Caller supplies held regular-file descriptor N; this is not a path argument:
node --max-old-space-size=96 --max-semi-space-size=8 --v8-pool-size=1 \
  frontend/preview-worker/decoder.mjs --fd N --format JPEG
# Optional standalone timings, with synthetic raster fixtures and tracked Canon:
node backend/worker_tests/benchmark.mjs
```

Only `--fd <decimal N>=3` and `--format JPEG|PNG|TIFF|WEBP|RAW` are accepted, in
that order. No environment variable or CLI option changes the memory ceiling,
policy, source path, or decoder format. Missing or changed dependency artifacts
fail closed with `unavailable`. Invalid data and limits produce static generic
frames, never decoder messages or metadata. Success is exactly the frozen JSON
header plus its declared JPEG. Handled failures have no body and exit zero:
`ok:false` is the result, while exit zero means the IPC exchange completed.
Crashes, uncaught failures, and interrupted output retain nonzero exits and are
rejected by the parent even if they emitted a plausible success header.

## Bounds and color behavior

- Input: one regular FD, at most **64 MiB**; positional reads of at most 64 KiB,
  including short-read handling; before/after dev/inode/size/mtime/ctime checks.
  No filename from source data reaches host file APIs. Concurrent-source
  publication validation remains the parent's responsibility.
- WASM: **256 MiB** maximum linear memory (4,096 64-KiB pages), initially 16 MiB.
  `memory.mjs` checks package artifact SHA-256, canonical u32 section sizes,
  extents, exactly one defined unshared wasm32 memory with explicit min/max,
  function-only imports, absence of a start section, and engine validation.
  Only the memory maximum and its necessary section-length encoding change;
  prefix/suffix bytes and minimum are checked unchanged. Runtime page arguments
  can only lower the ceiling, never raise it; only internal tests use that seam.
- Trusted installed `dist/x86/magick.wasm`: 14,828,458 bytes; the directory name
  means the wasm32 build, not a native x86 dependency. Both the installed
  package version **0.0.43** and stock SHA-256
  `5a4ed1017eda113144c86ae839c22c610afebcfebfa22b1da18e00e98d78b0f7`
  are checked. No generated or vendor WASM binary is committed.
- JS/external buffers are separate from the WASM limit: input up to 64 MiB,
  stock and capped artifact buffers about 14.1 MiB each, bounded ICC and JPEG
  copies, compiled-module/runtime overhead, and V8 generations. Old-space
  flags do **not** cap all of these or total RSS/virtual address space.
- Policy: only JPEG/PNG/TIFF/WebP reads and JPEG writes; all delegates, filters,
  other coders and paths denied. Disk/map/file spill resources zero; 192 MiB
  pixel cache; decoded width/height 8,192; list length four; profile resource
  one MiB; decoder time ten seconds. These are defense in depth, not the hard
  allocator boundary. JPEG first pings inside the same capped WASM/policy and
  uses a size hint clamped to each original edge and 320; libjpeg-turbo can
  otherwise upscale small inputs during IDCT. The parent wall deadline handles
  synchronous decoder hangs.
- Read settings explicitly request frame index zero/count one, not a collection
  decode. Synthetic two-frame TIFF and WebP are exercised; unsupported animated
  variants may fail, never fall back to an unlimited collection.
- Pixels are oriented once and resized to at most **320 x 320** inside WASM,
  without enlarging images already within the bounds.
  Output JPEG quality is 82, at most **256 KiB**; JSON header at most 1 KiB.
  All EXIF, XMP, comments and other attributes/profiles are stripped inside WASM.
- Existing ICC is retained byte-for-byte only when at most **64 KiB**, matching
  the image's RGB/gray/CMYK channel space and passing bounded header/tag-directory
  extent checks (at most 256 tags). This is structural validation, **not** rich
  ICC parsing, a semantic profile certification, or an sRGB conversion. Profile
  strings/LUTs are never interpreted in JS. Invalid, oversized or mismatched
  profiles fail explicitly; no fabricated sRGB profile is assigned. Unprofiled
  sources remain unprofiled. Unusual profiled spaces such as Lab/linear RGB are
  not promised. ImageMagick may perform its ordinary JPEG colorspace conversion
  for unprofiled inputs. ICC-bearing RGB synthetic inputs are verified exactly;
  this does not establish colorimetric camera accuracy.
- The public `getProfile().data` is a **borrowed WASM view**: it must be copied
  before `strip()` frees it. Do not use `ColorProfile` metadata getters; this
  wrapper implements those parsers in JavaScript, outside the decoder heap.

## RAW: deliberately no sensor unpack fallback

The public `MagickImageCollection.ping` + `dng:read-thumbnail=true` API was
actually tested on tracked Canon `1P5A4470.CR2`: it returned a 1,397,569-byte JPEG
profile. Upstream [ImageMagick 7.1.2-30 `coders/dng.c`](https://github.com/ImageMagick/ImageMagick/blob/7.1.2-30/coders/dng.c)
provides the corresponding control-flow evidence: `ReadLibRawThumbnail` calls
`libraw_unpack_thumb` / `libraw_dcraw_make_mem_thumb` (lines 368–374);
`ReadLibRawThumbnail` precedes the ping early return (538–545), and full
`libraw_unpack` is only afterward (552). However, the same ping requires an
ImageMagick temporary filename and fails `NotAuthorized` under no-path policy.
The test-only investigation is retained in `raw-api-child.mjs`; production does
not enable DNG or relax the path policy.

Production instead scans the already bounded source snapshot for existing
8-bit, one/three-component DCT JPEGs. It selects the largest supported frame
without demosaicing or calling LibRaw. Shared limits survive failed candidates:
32 SOIs, 4,096 markers/fill bytes, two MiB segment headers, 64 MiB entropy search,
16 MiB per encoded JPEG, and 8,192 per source-preview edge. Entropy searches use
bounded borrowed slices, not unrestricted searches beyond each candidate.
Classic-TIFF IFD0 orientation reads at most 256 fixed entries, only inline
SHORT/count=1, and follows no values or IFD chains. Valid embedded JPEG EXIF
orientation takes precedence, including identity; only absent/invalid embedded
orientation falls back to the container orientation, then identity.

Bitmap-only thumbnails, lossless sensor JPEGs, DNL/hierarchical frames, BigTIFF
orientation and arbitrary RAW container variants are not supported by this
browsing path. Missing/unsupported embedded JPEG returns invalid/limit; there is
**no full-RAW fallback**. Explicit Add/Develop can still use the separate normal
full-quality pipeline. The actual Canon source produces a **320 x 213,
12,428-byte JPEG**; it has no embedded ICC and is not assigned one.

## Verification and measured startup

Tests live under `backend/worker_tests`, outside Vitest. They cover the actual
four raster codecs and Canon, all eight orientations for **each** raster format
by decoded pixels, exact ICC preservation/privacy stripping, malformed TIFF and
EXIF overlap counts, RAW framing/work budgets, FD bounds/short reads/mutation,
static protocol/errors, dependency hash/version failures, policy denials,
actual engine `memory.grow` failure without allocating to the ceiling, and actual
2048x2048 PNG decoder exhaustion at a lowered 16-MiB cap with a successful
256-MiB control using the same resource settings. These tests do not substitute
for the parent's process-kill/race/protocol-flood tests or macOS CI.

Baseline standalone measurements (before the integration no-enlargement ping)
are in `benchmark-results.json`, produced by the benchmark script on Linux arm64
/ Node v22.23.2. Three fresh children per format;
files are prepared/opened outside the timed region. Median initialization after
module imports: **119 ms**. Median whole fresh child including Node startup,
FD snapshot, compile/init, decode/resize and output: JPEG **408 ms**, PNG
**609 ms**, TIFF **494 ms**, WebP **417 ms**, Canon RAW **459 ms**. Four raster
fixtures are synthetic 640x400 inputs; RAW is the actual Canon file. This is not
a macOS measurement or the integrated three-CR2 page benchmark.

## Attribution and redistribution

Uses **magick-wasm**, Copyright Dirk Lemstra, Apache-2.0 wrapper, and
**ImageMagick**, Copyright ImageMagick Studio LLC, under the ImageMagick license.
Complete installed wrapper LICENSE and aggregate dependency NOTICE are copied
unchanged under `licenses/`. Keep both in any distributed package alongside the
installed dependency's notices. The aggregate NOTICE includes all bundled
libraries, not only coders enabled by policy, including LGPL components such as
LibRaw, libheif, libde265, glib and lqr. Disabling a coder does not remove its
license obligations from the WASM binary. A binary distribution must review and
satisfy applicable source/relinking/install-information obligations; preserving
notices alone is not a claim of complete LGPL distribution compliance. No binary
release/packaging or legal compliance certification is performed here.

Modification notice: at startup this application changes the installed
ImageMagick WASM **memory maximum only** (and the necessary section-size encoding)
in memory from 4 GiB to 256 MiB. The installed binary is not modified on disk.
Any dependency update requires an explicit new artifact/layout audit and cap
proof; never merely update the expected hash to make tests pass.
