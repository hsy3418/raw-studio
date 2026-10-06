# CI route-drain follow-up (test only)

The first PR60 run on `a828b27d02459b85e97465111bc5cb0a7f76f9d0` passed 2027 backend tests, 28 preview-worker tests, 1377 frontend tests/build and all 212 Chromium browser tests. Its final Firefox step passed 45 cases and failed one pending-preview reachability case with `route.fulfill: Route is already handled!`; context closure then caused a secondary cleanup error. [Exact failed run](https://github.com/hsy3418/raw-studio/actions/runs/37394122344).

## Cause and minimal fix

The test released a paused locating callback and immediately called `unrouteAll({behavior: 'wait'})`. Playwright clears its route list before waiting. A concurrently completing bypass callback can then update interception patterns and implicitly continue the still-paused request; its later fulfill is a second handling attempt. `wait` is not sufficient ownership of the test's paused callback.

A standalone public-API diagnostic with two real loopback HTTP requests reproduced the same error on both Firefox and Chromium. Releasing and awaiting the paused callback before removing routing eliminates the error, even while the bypass callback is still pending. This is a test interception lifecycle issue, not a measured product-layout regression or a claim that CodeBuild itself is broken.

The reachability fixture now resolves a completion promise in the owned callback's `finally` and drains it before `unrouteAll`. It does not catch/ignore route errors, disable assertions, add retries, change product behavior or weaken timeouts. All original geometry, focus, status and persistence assertions remain.

## Executed evidence

- Failing Firefox pending case: **50/50 repeated runs passed** after the fix.
- Complete reachability file: **12/12 Firefox and 12/12 Chromium passed**.
- Deterministic negative control reproduces the original route error in each browser; drain-first control has no errors.
- [Structured results](audits/local-mask-route-drain.json).

The product source and existing bundle remain identical to the accepted UI commit. Original rendering/UX measurements stay attached to that commit; the new exact-head CI result is recorded in the PR and must not be inferred from these focused local runs.

```sh
# From the repository, with Node22 and e2e dependencies/browsers installed:
node docs/audits/local-mask-route-drain-repro.cjs /tmp/route-drain-repro.json
cd e2e
CI=1 npx playwright test local-mask-reachability.spec.js --browser=firefox --grep 'landscape phone, pending' --repeat-each=50
CI=1 npx playwright test local-mask-reachability.spec.js --browser=firefox
CI=1 npx playwright test local-mask-reachability.spec.js --browser=chromium
```
