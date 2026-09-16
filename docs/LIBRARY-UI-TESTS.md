# Library UI regression coverage

## Reproduced defect

The Library reused `.library-query-hint` both inside a wrapping row of query controls and directly inside the column workspace. Its `flex-basis: 100%; order: 1` rules therefore claimed the workspace's vertical space and moved the export hint below pagination. On the production build, real browser measurements showed:

- 1440 × 900: export hint 516.5px tall; thumbnail viewport only 48px tall.
- 1280 × 800: export hint 416.5px tall; thumbnail viewport only 48px tall.
- 390 × 844: export hint 142.5px tall; thumbnail viewport only 24px tall.

Existing Library browser tests passed because card existence/visibility and automated clicks do not prove that a whole thumbnail fits in its clipped scroll container. Playwright can also scroll a target into view before clicking.

## Fix

- Apply row wrapping and ordering only to help text directly inside the query controls.
- Keep the export hint content-sized, with matching horizontal padding.
- On mobile, allow wrapped tools to occupy normal document flow and give the photo grid its own bounded scroll area rather than squeezing it into a guessed remaining viewport height.

No catalog records, image data, editing controls or backend behavior are changed. This patch is independent of the unfinished full-resolution inspection feature.

## Automated acceptance

`e2e/library-layout.spec.js` imports synthetic PNGs through the real API and tests the production app at the three viewports above. It verifies:

1. Compact help text and a complete first card inside the grid's actual clipping rectangle, before any card focus or auto-scrolling click.
2. Browser hit-testing at the first card's center, followed by a physical coordinate click.
3. No horizontal document overflow.
4. Selection and usable geometry after reload.
5. Opening the selected image in Develop.
6. No uncaught browser errors.

Successful runs attach layout measurements and a screenshot for each viewport. These are evidence artifacts, not pixel-diff golden snapshots. Fixture cleanup deletes only the records created by that test.

Run the focused production-browser check from the repository root:

```sh
uv sync --locked
npm --prefix frontend ci
npm --prefix e2e ci
npm --prefix frontend run build
cd e2e
npx playwright install chromium
CI=1 npm test -- library-layout.spec.js
```

The suite starts its own local service and uses its isolated browser-test library. The existing CI `npm test` command automatically includes the new spec.

## Verification evidence

- RED: all three tests failed before the CSS fix on the oversized hint assertion.
- Intermediate: desktop passed after scoping the hint rules; mobile still failed because a card extended to y=895 beyond the grid bottom at y=689.5.
- GREEN: all three passed after correcting the mobile layout.
- Independent clean worktree with locked dependency installation: **471 backend tests**, **268 frontend tests**, and **36 production-browser tests passed**. Frontend production build and `git diff --check` passed.
- Backend dependency deprecation warnings and the Node localStorage experimental warning remain non-failing.

Verification platform: Linux/headless Chromium. This is not Safari, target-Mac, or real-camera image-quality validation. Geometry and hit-testing establish the reported layout defect and its fix; screenshot capture alone is not a visual design review.
