# Local-mask loading and recovery — revision 6

## Scope

The locating preview reserves its source-aspect layout before response/decode arrival. Enabled Add linear/radial buttons stay put through loading, errors and retry so native press/release creates exactly one mask. No brush/eraser schema or renderer budget is introduced.

A permanently reserved 132px feedback slot is outside the picture: beside it on desktop, below it on mobile. Progress never covers the image. HTTP update failures retain the existing visible preview, with a failed-update label. The two Add actions share one stable row before the feedback slot. The short failure label and Retry share its top row; only the label is a live alert. The conditional overflow cue and full diagnostics remain outside the live region. Explicit Retry repairs focus only when it is inside the disappearing error region, using a persistent selected-mask control or Add; it preserves focus elsewhere and never steals focus on asynchronous completion. Empty, selected and maximum-mask states are covered. Error text is independently scrollable and keyboard-focusable; native Tab, PageDown, Shift+Tab and Enter recovery is covered. Both Add buttons and Retry remain fully visible at zero body scroll on the tested narrow/short viewports. Decode failure does not falsely promise a previous picture. Request/lifecycle/placement/cancel rules and source-stage size caps are unchanged.

## Evidence

- Frontend: **1377 passed in 88 files**; typecheck/build passed. Existing >500kB chunk advisory retained.
- Backend: **2027 passed**, no errors/failures/skips; **28 preview-worker checks passed**. No backend/dependency changes in this PR.
- Final revision6 targeted production browser suite: **57 passed each in Chromium and Firefox**. Covers linear/radial initial-arrival and retry native clicks, portrait/panorama HTTP/decode/long-error recovery, status/photo non-overlap, retained old image on HTTP update failure, press Add → failure arrives → release, existing focus/UX/radial checks. Saved masks and reload are checked through the real API.
- Final complete production Chromium: **212 passed, 0 unexpected, 0 skipped**.
- Pinned main `1f7eb8b26d4fac941b9db3b251c2128e02eb368e`: all four initial native-click cases failed before implementation (zero masks saved). Subsequent independent review produced two panorama Retry failures and four image-covering-feedback failures on revision2; all were reproduced in the actual app before revision6. Revision3 then failed six no-scroll Add reachability cases. An independent finite layout study rejected merely moving the slot and validated grouped Add actions with Retry first. Earlier 196/200/212-test runs are superseded: the final accessibility refinement also restores persistent Retry focus and limits live alerts to the short failure label, with native regressions.
- Linux ARM64 and Node22.23.2; browser/executable identities, trusted event records and rectangles are in [machine-readable evidence](local-mask-loading-audit.json). Physical Mac, real touch and screen-reader behavior are not claimed. CI extends Firefox and opt-in macOS tests without enabling macOS automatically.

## Before/after workflow samples

Visible native file chooser, synthetic 1200x800 PNGs and real backend previews. Milliseconds include existing debounce; one observation per row, not a statistical speedup claim. All six fitted-preview width/height pairs are identical; two preview requests per Add (Develop + locating), unchanged. No page errors or Catalog membership changes. Raw repeated edits, requests and JS-heap samples are retained in JSON; sampled JS heap is not total RSS.

|Kind|Width|Open before/after|Add preview before/after|Saved before/after|
|---|---:|---:|---:|---:|
|linear|1366|160.9 / 162.7|542.6 / 564.9|747.2 / 770.0|
|linear|1280|263.3 / 158.9|526.1 / 549.3|757.2 / 779.0|
|linear|390|159.7 / 158.0|531.2 / 529.4|732.4 / 732.2|
|radial|1366|150.1 / 159.5|555.0 / 566.0|758.3 / 773.3|
|radial|1280|160.5 / 161.9|547.5 / 541.3|754.0 / 773.8|
|radial|390|162.2 / 160.6|530.7 / 529.0|733.1 / 761.1|

## Reproduce

```sh
# Node22; use the checkout own environment and verify actual imported backend path.
unset PYTHONPATH
npm --prefix frontend test -- --reporter=dot
npm --prefix frontend run build
.venv/bin/python -m pytest -q
npm --prefix frontend run test:preview-worker
cd e2e
CI=1 ./node_modules/.bin/playwright test --browser=chromium
CI=1 ./node_modules/.bin/playwright test local-mask-loading.spec.js local-mask-recovery.spec.js local-mask-feedback.spec.js local-mask-reachability.spec.js local-mask-focus.spec.js local-mask-ux.spec.js radial-mask.spec.js --browser=firefox
# For each separately served pinned-main and revision6 build, use isolated storage:
RAW_STUDIO_URL=http://127.0.0.1:8014 node audit-local-masks.mjs /tmp/mask-audit-linear linear
RAW_STUDIO_URL=http://127.0.0.1:8014 node audit-local-masks.mjs /tmp/mask-audit-radial radial
```

Never run concurrent Playwright suites against shared output/storage. Final full runs use fresh suite-managed storage; previous test data is retained and restored. A symlinked editable venv can import another checkout and a persistent PYTHONPATH can contaminate subsequent runs: verify imported module and served bundle identity, rather than treating a mismatched-source run as evidence.

## Independent review

{
  "technical": {
    "revision": 6,
    "passed": true,
    "security_concerns": [],
    "logic_errors": [],
    "suggestions": [],
    "method": "Fresh independent read-only review of final combined diff and untracked browser tests. All revision6 source/test/CI/bundle hashes matched working checkout and frozen snapshot. Focus containment, ownerDocument scoping, later-declared ref safety, disabled/closed guards, selected/empty/max8 tests and outside-focus preservation reviewed."
  },
  "Peanut": {
    "revision": 6,
    "accepted": true,
    "scope": "loading/feedback fix",
    "source_report_sha256": "634fecd85dd4c8e2557baca4feb750f1877f3382d9743af920ba11e9aae38d3f",
    "verified_report": "docs/LOCAL-MASK-LOADING-REVIEW.md",
    "method": "Independent frozen-build source/HTTP hash check and reproducible rebuild; corrected 24/24 Chromium reachability, native CR2 and held-response gestures, focus recovery and short alert structure. Peer independently repeated 77 dialog tests and proved two guard tests RED on prior source.",
    "limits": [
      "Peer did not run Firefox or full suite; parent separately ran both",
      "Physical Mac, real touch and screen-reader announcements unverified",
      "Retry-to-busy real UI path not reproduced",
      "1920px first-Add recentering remains separate scope"
    ]
  }
}

Peanut reviews the private ubuntu-owned frozen source/bundle at port8012; its exact manifest is included in JSON. An accessible review server or request for review is not itself approval. Real-camera quality and physical-Mac claims remain separate from these browser and existing native-RAW correctness gates. No automatic merge is authorized.
