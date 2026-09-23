# Batch export review resolution

PR #50 (selective edit reuse/presets) merged as `c5c5111ce4832e18e55c4ac3781f0d6e49607eae`. Its tree was verified identical to the previously tested `d86f4f8`; existing batch work was preserved and aligned to main rather than reimplemented. This feature is reviewed against the [batch contract](BATCH-EXPORT-CONTRACT.md).

## Ownership model and resolved findings

The final model distinguishes UNKNOWN from VERIFIED identity and keeps accounting through failed cleanup. It does not pretend POSIX mkdir supplies an atomic creation descriptor.

- **Directory setup:** register UNKNOWN immediately after successful creation; initial pathname stat is only a candidate. Promote after descriptor/path validation succeeds. An ensuing EMFILE/fstat failure cannot authorize removal of a substituted directory.
- **File setup:** register both reservation and UNKNOWN identity immediately after exclusive open, before fstat/fdopen. Identity comes only from the held creation FD. One bounded read-only retry may establish cleanup identity while the original operation still fails without encoding. Persistent unknown entries remain blocked; later pathname reads cannot manufacture ownership.
- **Absence recovery:** refuse deletion of an existing unknown entry; independently verified absence and parent validation/fsync can release its accounting. Operator restoration/cleanup can be required. This tradeoff is explicit rather than silently deleting an unverified object.
- **Descriptor handoffs:** root initialization/repeated open, read/spool wrappers, metadata reading, enclosing directory exit and response-constructor failure all close or transfer resources exactly once. Non-owning fdopen plus an explicit owner avoids ambiguous partial-constructor ownership. Metadata keeps its 64 KiB bound and propagates the original failure.
- **Job cleanup:** retain the actual owner's byte/admission/source protection after failure, not another job's global blocked state. Failed discard always restores recovery visibility (`removing=False`). A successful cleanup clears only its owner; root-safety blockers remain separate.
- **Lifecycle:** recover failed expiry-timer launch; reset archive retry cancellation flag/event together without rewriting photo outcomes; classify source errors per item while genuine spool failures stop the job. Pending admission, request-ID cancellation/tombstones, terminal epoch fencing and explicit current-result disposition remain intact.

The configured spool, ancestors, permissions/ACLs and exclusive single writer are operational prerequisites. New files/directories request 0600/0700; there is no permission rewrite or claim of filesystem-wide CAS against same-UID/privileged writers. Restart recovery assumes the exclusively reserved namespace. Untrusted source folders/images retain their separate read-only validation boundary.

## Evidence and final gates

Tight RED→GREEN tests reproduced the original staging fstat KeyError, premature directory ownership, FD leaks/partial constructors, healthy-worker/foreign-cleanup overlap, timer launch failure, pin handoff, and stale terminal responses. Existing tests that asserted automatic cleanup after unverifiable directory setup were corrected to verify fail-closed behavior and operator-established absence, not weakened to ignore failure.

Final local results: **1,592 backend**, **1,020 frontend across 68 files**, production build/Ruff, and **124 production Chromium tests** pass. The final complete backend/browser rerun includes the last metadata-constructor guard. Independent backend/ownership, frontend and final metadata reviews have no remaining blockers. [Machine-readable verification](audits/batch-final/verification.json).

The real performance/UX harness completed 119 timing samples across 29 preparations, including actual Canon JPEG/cancellation and 200 real tiny records for layout only. All final wire events, source/bundle identities, resource samples, artifact checks and cleanup are retained. [Audit report](audits/batch-final/report.md).

Early harness attempts remain local: one failed at CONNECT setup, another completed the workload but misclassified witnessed DELETE204/GET404 diagnostics. The final classifier retains events and attaches exact evidence; ten observer tests include negative cases. The user explicitly authorized publication without an optional archive of the earlier attempts. No invented measurements or failed product samples were substituted.

Exact pushed-head Linux/macOS CI is the remote release gate, recorded in the PR after publication. Merging remains the user's action. Physical drives, target-Mac interaction speed, Safari, screen-reader/touch ergonomics and broader camera/stack quality are not established by these Linux measurements.
