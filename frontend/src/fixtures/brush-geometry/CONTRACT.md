# Raw Studio: finite geometry-construction feasibility spike

## Verdict: PARTIAL — useful measured default-size task fits, not a universal rate-independent tool

**This is an executed standalone algorithm experiment, not production implementation, UX acceptance, or permission to ship.** No product source, bundle, app process, browser, or renderer was changed or started. All code and results are in `/tmp/raw-brush-geometry-spike`.

Chosen candidate: **previous-valid-endpoint online simplification, epsilon = radius / 50 (2% of radius), pending bound N=128**. Compare N=64 as a resource/capacity tradeoff of the same algorithm, not a second open-ended design exercise. Retain **64 vertices / 32 strokes aggregate**, across all masks including existing strokes. Never truncate or commit a rejected prefix.

Key measured outcomes on Node v22.23.2, Linux ARM64:

- Same 0.4-second, 199 CSS-pixel line, 60/125/1000 Hz: **2 / 2 / 5 vertices**, versus 25/51/401 received samples. First stroke accepted at every measured rate.
- Five half-second passes over a 25%-by-25% patch, default 5% diameter, **plus an erase and two already committed three-point strokes**: **18 / 18 / 36 total vertices**, leaving **46 / 46 / 28**, at 60/125/1000 Hz respectively. Eight total strokes. Repeated on square and landscape sources.
- Same ordered sequence regrouped into coalesced-style batches produces **identical points, rejection, indices and work statistics**. Different received rates do **not** promise equal counts or geometry.
- Real limitation: a **10-second straight stroke at 1000 Hz rejects**, solely from forced buffer emission. Minimum radius .001 also rejects the measured sine and circle at all three rates. Twenty large loops reject at all rates. These are failures/limitations, not hidden successes.
- 240 seeded fuzz sequences (128 accepted, 112 wholly rejected), 1,200 grouping comparisons, 550,987 independent finite-distance sample checks across 236 accepted geometry checks. 39 independent exact Python Fraction oracle cases, 25,591 exact distance tests. 114 unique measurement configurations, 342 timed trials, verified JSONL/JSON agreement.
- N=128 measured worst pending length 128, worst per-input distance tests 127, output length at most 64, maximum output-plus-pending point records 191. No candidate raw history exists beyond the finite pending buffer.

**Recommendation:** N=128 is a credible finite candidate for the stated short/default-radius painting task. Do not call it device-rate independent, topology preserving, universally sufficient at every supported radius, or visually accepted. Integration still needs the cumulative review gates below. If the product requires long careful straight painting without sample-rate-induced rejection, this particular forced-emission rule is insufficient; the spike has not solved that requirement.

## Scope and read-only evidence

Read in full, including its discussion record:

`/home/ubuntu/raw-studio-review-brush-8013/.review/peanut/REVIEW.md`

Also read product `docs/BRUSH-MASKS.md`, source mask schema, and analytic evaluator, plus the local-mask and spike workflow references. Peanut's closed discussion explicitly corrected the unsupported radius/2 claim: finite-segment all-pending testing, finite storage, two-way centreline proof including quantization, and explicit path complexity are required. This spike does not inherit a proof from that original suggestion.

The current production disclosure promises every distinct delivered sample. **This candidate changes that promise to constructing a bounded-error geometric centreline from every received sample.** It consumes samples but deliberately does not preserve every sample as a vertex. Existing renderer representation and point/stroke budgets remain unchanged. The schema/rendering read is context, not a new renderer benchmark or verification of the parent's in-progress lifecycle work.

## Reproduce

No packages or product imports are needed. Python uses only the standard library.

```sh
cd /tmp/raw-brush-geometry-spike
/root/.npm/_npx/52027bd8fc0022aa/node_modules/node/bin/node run.mjs > run-output.json
python3 verify_exact.py
/root/.npm/_npx/52027bd8fc0022aa/node_modules/node/bin/node resource-probe.mjs > resource-output.json
```

The first command overwrites this spike's own result files only; the second requires those files. All three were executed successfully. Timings are observations, not deterministic expectations.

Callable exports from `simplifier.mjs`:

```js
import { StrokeSimplifier, simplify } from './simplifier.mjs';
const stroke = new StrokeSimplifier({
  width: 5796, height: 3870, radius: .025, maxPending: 128,
  committedVertices: 6, committedStrokes: 2, operation: 'add',
});
stroke.push({ x: .325, y: .325 });
stroke.pushBatch([{ x: .4, y: .325 }, { x: .5, y: .325 }]);
const counter = stroke.display(); // exact candidate cost if released NOW
const result = stroke.finish({ x: .575, y: .325 });
// Only if result.accepted: commit result.points as one immutable stroke.
// On rejection result.points is [], never the valid prefix.
```

`pushBatch` iterates its input without copying it; `simplify` also accepts an iterator/generator. `finish(release)` processes the release as an ordinary final sample; if callers already delivered the release, call `finish()` instead. Delivering it again as an exact duplicate has the same geometric result. No test-only oracle cache is used by the callable class.

## Completely specified contract

### Coordinates, radius, and tolerance

- Input samples are finite normalized source-edge coordinates `(x,y)` in `[0,1]^2` on the upright corrected pre-Frame source. Out-of-bounds/nonfinite input rejects the entire candidate rather than clipping and joining a new chord. Actual mapping from a browser to this canvas is outside this spike.
- Source dimensions are fixed positive integers W,H, each at most 100,000 in this standalone contract. `L=max(W,H)`. Source aspect ratio is not discarded: metric coordinates are `(qx*W/1e6, qy*H/1e6)` source pixels. In particular a panorama is not tested in a normalized unit-square metric.
- Radius is within the existing `[.001,.1]` normalized-max-dimension interval. Defaults: r=.025, diameter=5%. In formulas `R=rL` source pixels. For an exact predicate, the code interprets the canonical decimal `Number.toString(radius)` as a rational and uses `epsilon=R/50`. This is an explicit numerical convention, not an exact assertion about a browser renderer's floating-point arithmetic.
- Vertex identity remains strict integer `{x,y}` in `[0,1000000]`; no increased precision or new persisted geometry type. The spike quantizer rounds the exact received IEEE-754 coordinate half-up using BigInt, avoiding multiplication-induced half-tie ambiguity. A production `Math.round(x*1e6)` boundary tie is not claimed bit-identical to this exact quantizer. Existing already-quantized coordinates remain identical when passed as `q/1e6`; porting must explicitly reconcile tie semantics or use an appropriate rounding-error allowance.
- Every exact received coordinate moves at most W/(2e6) horizontally and H/(2e6) vertically. Define `eta=hypot(W,H)/(2e6)`. Relative to the original received piecewise-linear path the bound is **epsilon + eta**; relative to its quantized polyline the bound is epsilon.

The 2%-of-radius choice is intentionally much smaller than radius/2. On 5796×3870 at default radius, epsilon is **2.898 source pixels**, eta **0.0034846275 pixels**, total **2.9014846275 pixels**. At a 796px fitted image width this is **0.39848px**, at 390px width **0.19523px**. This is a rationale for trying the candidate, not a visual-quality result: at source 1:1, a few-pixel edge change can be visible, especially for hard brushes.

### State and the transition on EACH sample

State is: a bounded array `output` of irrevocably selected vertices, whose last entry is the **anchor**; bounded `pending` vertices since that anchor; last quantized sample (an alias, not a raw history); fixed options; rejection/finish flags and constant-size statistics. The constructor receives aggregate already-committed counts. Caller must keep the committed snapshot stable for a gesture; this class is not a full metadata validator or lifecycle controller.

1. Consume and validate/quantize each sample in received order, including every coalesced entry and release. No "latest event only" shortcut. Once rejected, continue consuming/validating without geometry caching; rejection is terminal for this stroke.
2. If identical to the **immediately previous quantized sample**, count and omit it. It changes neither polyline nor tolerance. Do not deduplicate nonconsecutive equal coordinates: they may close a loop or finish a reversal.
3. First nonduplicate sample becomes `output[0]`, a retained press/dot.
4. For each later nonduplicate candidate p, test **every pending vertex q** against the **finite closed segment [anchor,p]**, including clamped projection and zero-length handling. There is deliberately no early exit in the test loop. Anchor and candidate themselves lie on the segment and need no test.
5. If all distances are `<= epsilon`, keep p as the new pending endpoint. Previous pending samples remain in the buffer; no sample is forgotten because only the last one passed.
6. If ANY pending vertex fails, **emit the PREVIOUS pending endpoint** (not p, not the first offending vertex, not an arbitrary farthest point) into output. The chord from old anchor to that endpoint was already validated at its arrival. Clear old pending; make the just-emitted endpoint the new anchor and put p in pending. This new interval is exactly the adjacent received-polyline edge, apart from omitted zero edges; no rescan/backtracking is required.
7. Reserve the candidate's exact cost if released now: `output.length + (pending.length ? 1 : 0)`. If this exceeds `64 - committedVertices`, reject the entire stroke and discard candidate output/pending. Constructor also rejects if no point capacity or no stroke slot remains. **No partial commit, no capacity increase, no silent truncation, no eviction of existing strokes.**
8. If pending reaches N=128 (N=64 in the comparison), **force-emit its latest endpoint**, whose chord was just validated. Clear pending and advance anchor. This is an explicit finite-memory tradeoff, not lossless raw compression.
9. On finish, process any supplied release through the same transition, then append the pending endpoint if one remains. Press and final release coordinates are therefore retained. A duplicate release reuses its identical coordinate rather than appending a zero edge. Empty input is rejected. A closed tiny loop may intentionally end with two equal endpoint coordinates; it is geometrically a dot, not globally deduplicated input.

In exact arithmetic, for integer metric units `X=qx*W, Y=qy*H` (source pixels × 1e6), finite distance testing uses:

- `v=p-a`, `u=b-a`, `d=v·u`, `l=u·u`;
- if `l=0` or `d<=0`, squared distance `v·v`;
- if `d>=l`, squared distance `(p-b)·(p-b)`;
- otherwise squared distance `(vx*uy-vy*ux)^2/l`.

The epsilon is rational; compare products as BigInt, with **no square root, float predicate tolerance, or infinite-line substitution**. Equality passes. This distinction is necessary: `(0.2,0.3) → (0.8,0.3) → (0.21,0.3)` is collinear but a chord to the last point would erase almost the whole excursion. The executed finite-segment control retains three points.

### Display count and commit semantics

`candidateVerticesIfReleasedNow` is **precise**, not the number of raw samples in pending and not `output.length` alone. The pending endpoint must reserve one vertex even if not yet emitted. `remainingAfterReleaseNow` is exact for release at the current endpoint. Future samples can increase the cost, so neither field promises final acceptance. `pendingRawPoints` is separate diagnostic work/storage, not renderer-budget usage.

A rejected draft reports a rejected status and zero committable vertices; do not interpret those zeros as a successful empty stroke. Capacity can be exceeded during movement, but no candidate prefix is committed. The UI must preserve existing strokes and show a visible rejection rather than merely removing an overlay. Visibility, layout stability, focus, cancellation, history and save behavior are integration work **not exercised here**.

## Two-way centreline Hausdorff proof

This is a proof for the **received sample polyline**, not for unknown physical mouse/pen movement between samples, and not for unsampled corners of the analytic path used to generate a fixture.

### Lemma: vertices in a finite-segment tube imply both directions

Let C be a finite continuous polygonal chain with endpoints a,b. Let S be the finite closed segment [a,b], and suppose every vertex of C is within epsilon of S.

**C to S.** The closed epsilon-neighborhood of a finite segment is a convex capsule (a disk for a=b): a Minkowski sum of two convex sets. Every edge of C joins two points in this capsule and therefore stays in it. Thus every point of C is within epsilon of S; checking only vertices is enough for this direction because of convexity.

**S to C, not assumed.** If a=b, S consists of an endpoint already on C, so this direction has distance zero. Otherwise let unit vector u=(b-a)/|b-a| and let projection `h(c)=(c-a)·u`. A continuous traversal of C gives a continuous real-valued h, starting at 0 and ending at |b-a|. For every t in that interval, the intermediate value theorem supplies a point c on C with h(c)=t. Its closest point on the finite segment is exactly `a+t*u`, since t is inside the segment. The first direction gives `|c-(a+t*u)|<=epsilon`. Hence every point of S is within epsilon of C. Projection need not be monotonic; retracing/loops do not invalidate the argument. Continuity and the shared endpoints are essential.

Therefore `H(C,S)<=epsilon` in both directions. An infinite-line test would not place vertices in the finite-segment capsule and fails the first direction for reversals.

### Algorithm invariant and partition

The current pending chain from anchor through its latest endpoint has every vertex within epsilon of its candidate chord. It holds for an adjacent edge and is re-established by checking every pending vertex on every extension. On violation, the previous chord satisfies the invariant; emitting its endpoint finalizes that interval. On a forced emission or finish, the just-validated chord likewise satisfies it. Thus the quantized input path is partitioned into intervals, each replaced by a chord with the two-way bound. A union of these intervalwise correspondences gives the same epsilon bound for the complete accepted centreline. A retained single dot has zero construction error. No error is accumulated per emitted segment: the intervals cover the path, they are not successive approximations of earlier approximations.

### Quantization

Let P be the received unquantized polyline and Q its coordinatewise-quantized version. Correspond corresponding points at equal interpolation parameter on each corresponding input edge. Endpoint displacement norms are <=eta, and the convex combination of the two displacement vectors also has norm <=eta. This proves `H(P,Q)<=eta` in both directions, including zero edges. The Hausdorff triangle inequality now gives **`H(P,output)<=eta+epsilon`**. Both endpoint coordinates are retained on the quantized lattice, rather than claimed unchanged in real coordinates.

Cusps, loops, and doubling back are safe **in this explicitly defined geometric sense**, not in a stronger topological or exact-sample sense. A cusp may be rounded/chamfered within epsilon. A tiny loop wholly within epsilon can collapse. Large excursions cannot vanish outside the bound, including collinear reversals. Homotopy, traversal-speed, winding, pressure, and exact cusp identity are not promised. This is compatible with the renderer's within-stroke max coverage (no flow; repeated retracing does not accumulate paint or erasure).

## Coverage error: what follows and what does not

For nonempty compact centrelines C,D, the Hausdorff bound delta implies `|dist(z,C)-dist(z,D)|<=delta` for every pixel position z, by nearest-point distance and the triangle inequality.

For one stroke with positive feather f, radius R, and max-over-segments coverage,

`B(z) = clamp((R - dist(z,C)) / (R*f), 0, 1)`.

This scalar ramp is 1/(R*f)-Lipschitz, so:

**`|B_C(z)-B_D(z)| <= min(1, delta/(R*f))`.**

Use delta=epsilon for a quantized-input comparison, or epsilon+eta for original received input. An exact scalar/real-field statement is not a bitwise floating renderer/anti-aliasing claim. The stable executable evaluator branches at exterior/interior boundaries and normalizes the gap before dividing by feather, including positive subnormals.

At default f=.5 this bound is **.04** against Q, and **.040048097** against P for 5796×3870. Across square sources at the minimum radius, the latter is at most **.041414214**. The sampled smooth-S comparison observed **.038257332** at f=.5. For f=.1 the measured maximum was .19060918 (bound .20024049); for f=.01 and positive subnormal feather the bound was 1 and a unit error was observed. Small positive feather does not magically imply a small useful bound.

For **hard feather=0**, there is **no uniformly small per-pixel weight bound**, however small delta is: a pixel crossing a closed support boundary can flip 0↔1. An executed shifted-dot boundary witness gives error 1 with only .01-pixel displacement at radius 100. Geometry support can be close while hard-mask pixel weights differ maximally.

For ordered composition, let E bound the previous mask error and delta_i the new stroke's coverage error:

- ADD `max(M,B)` is nonexpansive in the sup norm: next error `<=max(E,delta_i)`.
- ERASE `M*(1-B)` gives next error `<=min(1,E+delta_i)` because both factors lie in [0,1]. A sharper point-specific bound may be possible, but a single-stroke bound does not apply unchanged to a sequence of erases.
- Inversion `1-M` preserves the error. Per-mask exposure and final clipped EV sum would need their own image-effect bounds; this spike does not claim a small final RGB error.

The executed eight-erase scalar witness compares coverage .1 with .14 starting from mask 1, so outputs are `.9^n` versus `.86^n`. Already at two erases the error exceeds .04. This is a generic composition counterexample, not a claim that this simplifier displaces retained dots by epsilon or that a specific brush UI produced these weights. `measurements.json.eraseTrace` records every step. Preserve **max within each stroke before composition**; erasing separately for every segment would change the model and incorrectly accumulate same-stroke overlap.

## Executed fixtures and actual counts

Samples are generated at `t=i/(Hz*seconds)` for integers i before the end, plus an explicit endpoint at t=1: `ceil(Hz*seconds)+1` samples. This is a geometry stream, **not real-time browser injection**. There are no sleeps, browser event loss, scheduler delays or assumed hardware rates. Grouping tests repackage the exact same received list without altering order or contents. Rate changes sample different polygonal paths.

Default radius=.025, source 5796×3870. Counts below are total retained vertices for one isolated stroke with all 64 slots available. Each triple is **60 / 125 / 1000 Hz**:

| Path and time | Explicit complexity | N=64 | Chosen N=128 |
|---|---|---|---|
| 199px line, .4s | Horizontal .25 source width; image fitted to 796px; 497.5 CSS px/s | 2 / 2 / 8 | **2 / 2 / 5** |
| Smooth S, 1.2s | .5 source width, one full sine period, amplitude .05 source height | 16 / 16 / 20 | **16 / 16 / 15** |
| Circle, 1.2s | One closed source-pixel-isotropic circle, radius .1 maxDimension | 37 / 39 / 33 | **37 / 39 / 33** |
| Corners, 1.2s | Four axis-aligned legs, three 90° turns; vertices (.2,.2),(.45,.2),(.45,.5),(.2,.5),(.2,.7) | 7 / 7 / 21 | **7 / 7 / 12** |
| Zigzag, 1s | Ten diagonal legs; .6 width; .15 peak-to-peak source-height swing | 11 / 16 / 21 | **11 / 16 / 11** |
| Double-back, .8s | .35-width outbound, .25-width return on same line | 3 / 3 / 15 | **3 / 3 / 8** |
| Slow line, 10s | Same .25-width line, deliberately slow | 11 / 21 / reject | **6 / 11 / reject** |
| Twenty loops, 4s | Twenty traversals of radius .15 maxDimension circle | reject / reject / reject | **reject / reject / reject** |

Corners are not guaranteed to occur exactly at received sample timestamps; the comparison is to the resulting received polyline. Extra vertices around a sampled turn can be necessary. Higher rates can give fewer geometric vertices (e.g. the circle) or more forced vertices. Counts are not monotone in rate.

The 0.4s line's sample counts 25/51/401 reproduce the **counts**, not the precise browser traces, of Peanut's key rate comparison. Peanut's observed duration varied; this spike deliberately fixes duration across rates. The zigzag is a specified synthetic workload, not claimed to be a replay of Peanut's 921px browser path.

### Representative remaining-budget workflow

Begin with **two already committed strokes, six vertices**, one add and one erase, leaving 58 point slots and 30 stroke slots. They are immutable inputs to the test, not reset between passes. Then:

- Five alternating horizontal passes, each .25 source width, centers y=.325,.375,.425,.475,.525; x spans .325 through .575. Each lasts .5 seconds: 199 CSS pixels at 398 CSS px/s on a 796px fitted width.
- Default diameter .05 maxDimension, feather .5. These are five passes over the nominal patch x=[.325,.575], y=[.3,.55]. Source-square diameter matches the 5% image-height spacing; landscape passes overlap more because radius is in max-dimension units.
- One .5-second vertical erase at x=.4, y=.31 through .54. It has the same default radius and is budgeted like add, not granted free points.

| Rate | Samples per pass/erase | Five add passes | Erase | Already committed | Total / 64 | Remaining |
|---|---:|---:|---:|---:|---:|---:|
| 60 Hz | 31 | 10 | 2 | 6 | **18** | **46** |
| 125 Hz | 64 | 10 | 2 | 6 | **18** | **46** |
| 1000 Hz | 501 | 25 | 5 | 6 | **36** | **28** |

Measured identically for 5796×3870 and 4096×4096, all six new strokes accepted. **This establishes a five-pass workload fits, not a uniformly opaque 25%-square fill.** Positive feather and max composition leave soft seams; on a square source with exactly diameter spacing the midpoint between passes has zero coverage. More overlap/passes would be needed for solid coverage. The geometric footprint/count claim must not be promoted into a quality/coverage-area guarantee.

### Explicit failures and controls

- Minimum radius .001: smooth-S and circle reject at 60,125,1000 Hz. Exact rejection sample indices/counts are recorded in `measurements.json`. All other ordinary radius-extreme rows are retained, including radius=.1, not just selected passing rows.
- Long slow line: N=128 forces 63 emissions and runs out of slots at high rate. More than a few seconds of distinct samples can spend the budget even with zero geometric curvature. N=64 makes this worse.
- Twenty loops: bounded whole-stroke rejection at all tested rates. A large-complexity gesture is not assumed feasible merely because its extent is small.
- Eighty collinear oscillations: rejection rather than silently deleting long turnbacks.
- 10,000 identical dot samples: one retained vertex, duplicates consumed, no forced emissions.
- Exact finite-line reversal, cusp, large closed loop, sub-tolerance loop, all-pending challenge, .5px epsilon boundary, and 100000×1 / 1×100000 source aspect ratios were executed.
- One million generated samples are consumed without a raw list. Whole stroke rejected, empty output, at received sample 32,259 after 24,193 duplicate quantized samples; continued through all one million in **438.916ms** for this run. The late rejection relative to the 1000Hz fixture is due to many duplicate coordinates at this much higher generated density, not a changed budget.

## Work, memory and performance boundaries

### Analytic bounds

- Stable pending buffer has at most N-1 entries because reaching N immediately forces an emit. Transient pending length <=N. Every unique input tests at most N-1 pending points; no recursion, backtracking or repeated rescan of discarded intervals.
- A violation finalizes exactly one previous interval, resets pending, and treats the current sample as an adjacent edge. Per sample is **O(N)** predicate work plus bounded quantization; N is the fixed 128, not path length. Total time is O(number of received samples × N), not constant total time.
- Duplicate input and post-rejection input take constant work without geometry tests. A huge coalesced batch still takes proportional total time. The streaming class neither copies a batch nor bounds browser task scheduling latency; any asynchronous adapter must preserve order and cancellation semantics.
- At most 64 output entries and 128 pending entries plus one transient incoming point. **Conservative implementation allocation bound: 193 point records/slots plus constant scalar state**, with aliasing of anchor/last (measured combined output+pending high-water 191). Finish result copies at most 64 points and at most 64 audit indices. Existing committed document storage is separately limited by the existing aggregate 64 points/32 strokes; it is not a growing per-gesture raw cache.
- For bounded W,H and millionth coordinates, integer metric coordinates are <2^37. Predicate intermediate integer sizes are conservatively below 512 bits for canonical finite radius decimal strings in the allowed range. Exact IEEE quantization handles at most 1074 denominator-shift bits and stays below 1100-bit intermediates. BigInt is therefore bounded-width here, not an unbounded-precision accumulator growing with stroke length.
- JS array/object/BigInt byte overhead is engine-specific; a point-record bound is not a byte-perfect browser heap claim. Statistics are fixed-size numeric counters, not per-sample logs in the candidate. Test-only fixtures, timing arrays, exact oracle caches and JSON outputs are explicitly outside the candidate's memory contract.

### Actual host measurements

All 114 configurations run once for warmup, then three recorded timed simplifications. Timing excludes sample generation and correctness/oracle work. These are synchronous **Node algorithm-only timings**, not input latency, event coalescing, overlay rendering, RAW rendering, browser RSS or target-Mac results.

For N=128, worst of the three 1000Hz stroke trials:

| Workload | Whole-stream maximum |
|---|---:|
| .4s straight / 401 samples | 2.348ms |
| 1.2s smooth S / 1201 samples | 6.731ms |
| 1.2s circle / 1201 samples | 3.461ms |
| 1.2s corners / 1201 samples | 4.397ms |
| 1s zigzag / 1001 samples | 4.701ms |
| .8s double-back / 801 samples | 2.925ms |
| 10s slow straight / 10001 samples, rejected | 32.664ms |

Separate instrumented per-push probes (three repeats, no warmup excluded) observed **maximum active-push p95 11.533 microseconds** and **maximum single active push 461.233 microseconds** for N=128 across the straight/S/slow-line cases. Maximums include host scheduling/GC effects; they are not hard real-time limits. The probe's total peak process RSS was **69,856 KiB**, including runtime/test harness; it is not candidate-only memory. `resource-measurements.json` keeps all percentile distributions and repeats. Work counters, not timing averages, establish per-sample finite work.

## Verification inventory and artifacts

- `simplifier.mjs` — callable finite algorithm; no product dependency and no unbounded raw cache.
- `run.mjs` — deterministic/adversarial/fuzz/grouping/distance/weight/aggregate-task harness; seeded RNG; iterator stress.
- `verify_exact.py` — independently implemented rational projection oracle, exact quantization, configuration dedupe/count checks and JSONL↔JSON verification.
- `resource-probe.mjs` — finite per-push profiling plus derived table/tolerance calculations.
- `measurements.json` — actual overall test counts, environment, all 114 measurement rows, geometry checks, adversarial results, workflows, weight/erase results and million-sample stress.
- `trials.jsonl` — same 114 rows appended as each measured configuration completed; includes all three timing repeats, options, points, acceptance and work counters.
- `oracle-cases.json` — 39 finite test-only source sequences and expected results; never used as candidate state.
- `exact-oracle-results.json` — PASS, 39 exact cases, 25,591 exact distance tests, 114 configurations, 342 timed trials and unique-count/readback checks.
- `resource-measurements.json` — 18 separate instrumented resource trials and derived comparisons.
- `run-output.json`, `resource-output.json` — captured command summaries.

The independent double oracle uses a different scalar distance implementation and an offline first-invalid-prefix partition; the Fraction oracle uses rational clamped closest-point projection, not the candidate's BigInt cross comparison. A deliberate exact epsilon-boundary fixture bypasses the double oracle's near-boundary ambiguity and passes the exact oracle. Forward checks sample every raw and quantized edge; reverse checks sample output edges more densely. These finite samples corroborate the proof; **they are not themselves a proof of a supremum**. Largest observed forward/reverse fraction of epsilon+eta was **0.9985877836**. Invalid inputs and exhausted aggregate/stroke capacity are tested with empty rejected output.

## What remains outside this verdict

No production implementation or acceptance claim. No native/browser/UI integration, no real input hardware, no physical Mac, no stylus pressure, no platform coalescing behavior measurement, no overlay responsiveness, no source/export pixel parity, no perceptual inspection. No known motion between received samples is reconstructed. No budget raising or fallback raster is proposed.

Before adoption the parent still needs a chosen disclosure in `BRUSH-MASKS.md`, source/browser quantization and event-adapter reconciliation, visible in-drag remaining capacity without layout shift, whole-stroke rejection recovery, all first-stroke/lifecycle and prior passed regressions, queued real-rate browser tests with delivered/coalesced counts and latency, appropriate rendering/persistence/export checks, and independent product/technical review. Parent's current first-stroke fix remains independent and was not touched. This document also records the reusable workflow lesson within the authorized scratch ownership: prove the finite-segment tube in both directions, validate exact boundary arithmetic independently, and report rate-induced forced-emission failures alongside ordinary-task successes.
