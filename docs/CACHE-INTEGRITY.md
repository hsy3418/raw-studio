# Decoded-cache payload integrity

## Defect and repair

The disposable two-slot decoded-original cache previously checked file identity, NPY structure and dimensions, but not payload contents. A same-sized rewrite with an unchanged observed identity could therefore return corrupted pixels. PR #61's initial CI run failed the existing preserved-mtime corruption test; the runner's precise cause of unchanged or misleading metadata has **not** been measured. Deterministic equal-identity tests reproduce the integrity hole without pretending to measure a natural timestamp collision.

The fix preserves the original regression test and adds 70 cases. It does not advance the fixture's mtime, skip assertions, retry until green, or decode every warm request.

- Version-2 descriptors contain a strictly validated SHA256 digest.
- Publication computes the intended NPY header/data digest from the decoded array, then verifies the written payload before trusting it.
- Every reuse—including an already-open mapping—verifies the complete payload using reads capped at 1 MiB.
- A read-only regular-file descriptor is held through hashing, bounded NPY-header parsing and mapping. Pre/post descriptor and pathname identities reject observed changes.
- Corrupt, legacy, malformed or unreadable cache entries fall back to freshly decoded original pixels. The two-slot LRU, aggregate final/staging budget, one active mapping and original-source validation remain separate.

## Executed local verification

Linux ARM64, Python 3.12.3; not a macOS or CI claim:

- New integrity tests: **70 passed**.
- New integrity plus unchanged comparison-cache suites: **106 passed**.
- Targeted detail/inspection/brush/native tests: **312 passed**, including the supplied Canon CR2 and linked-source path.
- Final complete backend suite: **2,174 passed**, no failures/errors/skips.
- Production inspection/comparison browser workflows: **14 passed in Chromium and 14 in Firefox**, including genuine Canon detail/export pixel equality, original preservation, navigation, pan/zoom and recovery.

Counts overlap; they are not an aggregate unique-test total. Full exact-head CI remains a separate gate recorded in the PR. The optional diagnostic plugin rejected in review was not incorporated.

## Measured cost

Separate baseline and fixed processes exercised actual native decodes and checked full pixel/original hashes. Cache-cold does not mean cold OS file pages. Canon A/B were two registered identities of the same supplied capture, not two scenes.

- Synthetic 24 MP warm alternating cache loads: median **0.394 ms before / 177.091 ms after**.
- Supplied Canon warm alternating cache loads: median **0.487 ms before / 165.163 ms after**.
- Same-photo warm reuse pays approximately the same full-payload scan cost.
- Fixed cache-cold medians: **2.635 s synthetic / 2.360 s Canon**.
- Both workloads retained exactly two initial decodes and zero additional warm decodes. Payload disk budgets stayed unchanged.

These are cache-only Linux measurements, not complete browser latency or physical-Mac performance. Integrity is not free: the additional scan is deliberately reported rather than hidden behind passing tests. Raw logs, JUnit, bounded-read observations and benchmark JSON are retained in ignored `.artifacts/brush/cache-fix/`.

## Boundaries

SHA256 here detects corruption, not an actor who rewrites both payload and descriptor. A held descriptor prevents hash/map pathname substitution but does not freeze the inode. A concurrent writer after validation—or an undetected same-identity writer during a streamed scan—can still alter a mapped consumer. No atomic filesystem snapshot, complete hostile-concurrent-write protection, or strengthened original-file identity guarantee is claimed.
