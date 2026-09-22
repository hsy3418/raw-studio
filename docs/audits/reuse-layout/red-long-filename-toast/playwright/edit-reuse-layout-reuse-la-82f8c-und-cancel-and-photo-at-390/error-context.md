# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: edit-reuse-layout.spec.js >> reuse layout: contained keyboard menus, native preset focus, foreground cancel and photo at 390
- Location: e2e/edit-reuse-layout.spec.js:25:3

# Error details

```
Error: expect(received).toBeCloseTo(expected, precision)

Expected: 193.7
Received: 271.703125

Expected precision:    0
Expected difference: < 0.5
Received difference:   78.00312500000001
```

```
Error: Develop-menu viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-Copy edits viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-Paste edits viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-Presets viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-preset-title viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-preset-title hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-preset-close viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Develop-preset-close hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: expect(received).toBe(expected) // Object.is equality

Expected: 0
Received: 42
```

```
Error: Catalog-menu viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-Copy edits viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-Paste edits viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-Presets viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-preset-title viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-preset-title hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-preset-close viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: Catalog-preset-close hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: expect(received).toBe(expected) // Object.is equality

Expected: 0
Received: 42
```

```
Error: cancel-on-admission viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: cancel-on-admission hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: progress-on-admission viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: progress-on-admission hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: hide-before-click viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: hide-before-click hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: reopen-before-click viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: reopen-before-click hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: cancel-on-reopen viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: cancel-on-reopen hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: progress-on-reopen viewport containment

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

```
Error: progress-on-reopen hit testing

expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

# Test source

```ts
  1   | import { test, expect } from '@playwright/test';
  2   | import fs from 'node:fs/promises';
  3   | import path from 'node:path';
  4   | import { createHash, randomUUID } from 'node:crypto';
  5   | import { syntheticPng, saved, current, card, cleanReuse } from './reuse-helpers.js';
  6   |
  7   | test.use({ actionTimeout: 5000 });
  8   | const root = path.resolve(import.meta.dirname, '..');
  9   | const out = process.env.REUSE_LAYOUT_EVIDENCE;
  10  |
  11  | // This observer never scrolls or focuses. A successful locator.click alone is
  12  | // not evidence of discoverability: Playwright scrolls offscreen controls.
  13  | async function rect(locator) {
  14  |   return locator.evaluate(el => {
  15  |     const r = el.getBoundingClientRect();
  16  |     const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  17  |     return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom,
  18  |       contained: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
  19  |       hit: !!hit && (el === hit || el.contains(hit)), scrollY, scrollTop: el.scrollTop,
  20  |       clientHeight: el.clientHeight, scrollHeight: el.scrollHeight,
  21  |       focused: document.activeElement === el, focusVisible: el.matches(':focus-visible') };
  22  |   });
  23  | }
  24  | for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
  25  |   test(`reuse layout: contained keyboard menus, native preset focus, foreground cancel and photo at ${width}`, async ({ page, request }) => {
  26  |     test.setTimeout(120000);
  27  |     const owned = [], data = { width, height, probes: {}, clicks: [], requests: [], pageErrors: [] };
  28  |     const name = `layout-${width}`;
  29  |     let release = () => {}, gateTimer;
  30  |     const probe = async (label, locator, check = true) => {
  31  |       const value = await rect(locator); data.probes[label] = value;
> 32  |       if (check) { expect.soft(value.contained, `${label} viewport containment`).toBe(true); expect.soft(value.hit, `${label} hit testing`).toBe(true); }
      |                                                                                                                                             ^ Error: progress-on-reopen hit testing
  33  |       return value;
  34  |     };
  35  |     const shot = async label => { if (out) await page.screenshot({ path: path.join(out, `${name}-${label}.png`) }); };
  36  |     const click = async (locator, options) => {
  37  |       data.clicks.push({ text: await locator.innerText(), before: await rect(locator) });
  38  |       await locator.click(options);
  39  |       data.clicks.at(-1).afterScrollY = await page.evaluate(() => scrollY);
  40  |     };
  41  |     const keyboardMenu = async action => {
  42  |       const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
  43  |       await trigger.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  44  |       await expect(trigger).toBeFocused();
  45  |       await page.keyboard.press('Enter');
  46  |       await expect(page.locator('[role="menuitem"]:not(:disabled)').first()).toBeFocused();
  47  |       if (action === 'Presets' || action === 'Paste edits') await page.keyboard.press('End');
  48  |       if (action === 'Paste edits') await page.keyboard.press('ArrowUp');
  49  |       await page.keyboard.press('Enter');
  50  |       return page.getByRole('dialog', { name: action, exact: true });
  51  |     };
  52  |     try {
  53  |       if (out) await fs.mkdir(out, { recursive: true });
  54  |       page.on('pageerror', error => data.pageErrors.push(error.message));
  55  |       await page.setViewportSize({ width, height });
  56  |       const prefix = `layout-${randomUUID()}`;
  57  |       const rows = [];
  58  |       for (let i = 0; i < 4; i++) {
  59  |         const response = await request.post('/api/images', { multipart: { file: { name: `${prefix}-${i}.png`, mimeType: 'image/png', buffer: syntheticPng(960, 640) } } });
  60  |         expect(response.status()).toBe(201); const row = await response.json(); rows.push(row); owned.push(row.id);
  61  |       }
  62  |       rows[0] = await saved(request, rows[0], { exposure: .8 });
  63  |       await page.goto('/');
  64  |       await click(page.getByRole('button', { name: 'Library', exact: true }));
  65  |       await click(page.getByRole('button', { name: 'Catalog', exact: true }));
  66  |       await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
  67  |       await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
  68  |       await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
  69  |       await click(card(page, rows[0]));
  70  |       await click(page.getByRole('button', { name: 'Open in Develop', exact: true }));
  71  |       const image = page.getByTestId('photo-preview');
  72  |       await expect.poll(() => image.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
  73  |       await page.evaluate(() => scrollTo(0, 0));
  74  |       data.photo = await image.evaluate(el => {
  75  |         const r = el.getBoundingClientRect(), scale = Math.min(r.width / el.naturalWidth, r.height / el.naturalHeight);
  76  |         return { x: r.x + (r.width - el.naturalWidth * scale) / 2, y: r.y + (r.height - el.naturalHeight * scale) / 2, width: el.naturalWidth * scale, height: el.naturalHeight * scale, scrollY };
  77  |       });
  78  |       await shot('photo');
  79  |       if (width === 390) { expect.soft(data.photo.y).toBeCloseTo(193.7, 0); expect.soft(data.photo.width).toBeCloseTo(374, 0); expect.soft(data.photo.height).toBeCloseTo(249.33, 0); }
  80  |       for (const label of ['Undo', 'Redo']) {
  81  |         const r = await probe(label, page.getByRole('button', { name: label, exact: true }));
  82  |         expect.soft(r.width).toBeGreaterThanOrEqual(24); expect.soft(r.height).toBeGreaterThanOrEqual(30);
  83  |       }
  84  |       for (const workspace of ['Develop', 'Catalog']) {
  85  |         if (workspace === 'Catalog') { await click(page.getByRole('button', { name: 'Library', exact: true })); await page.evaluate(() => scrollTo(0, 0)); }
  86  |         const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
  87  |         await probe(`${workspace}-trigger`, trigger);
  88  |         await trigger.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  89  |         await expect(trigger).toBeFocused();
  90  |         expect.soft((await rect(trigger)).focusVisible).toBe(true);
  91  |         await page.keyboard.press('Enter');
  92  |         await expect(page.getByRole('menuitem', { name: 'Copy edits', exact: true })).toBeFocused();
  93  |         await probe(`${workspace}-menu`, page.getByRole('menu'));
  94  |         for (const action of ['Copy edits', 'Paste edits', 'Presets']) await probe(`${workspace}-${action}`, page.getByRole('menuitem', { name: action, exact: true }));
  95  |         await shot(`${workspace}-menu`);
  96  |         await page.keyboard.press('Enter');
  97  |         const copy = page.getByRole('dialog', { name: 'Copy edits', exact: true });
  98  |         await expect(copy.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  99  |         await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
  100 |         const preset = await keyboardMenu('Presets');
  101 |         const cancel = preset.getByRole('button', { name: 'Cancel', exact: true });
  102 |         await expect(cancel).toHaveCount(1); await expect(cancel).toBeFocused();
  103 |         data.probes[`${workspace}-preset-dialog`] = await rect(preset);
  104 |         await probe(`${workspace}-preset-title`, preset.getByRole('heading', { name: 'Presets', exact: true }));
  105 |         await probe(`${workspace}-preset-close`, preset.getByRole('button', { name: 'Close dialog' }));
  106 |         await probe(`${workspace}-preset-cancel`, cancel);
  107 |         await probe(`${workspace}-preset-first-field`, preset.getByRole('combobox', { name: 'Preset', exact: true }));
  108 |         expect.soft((await rect(preset)).scrollTop).toBe(0);
  109 |         await shot(`${workspace}-preset-initial`);
  110 |         await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
  111 |       }
  112 |       // Copy one category, explicitly select only B/C/D. Setup clicks are
  113 |       // recorded separately and may scroll; reset before measured admission.
  114 |       const copy = await keyboardMenu('Copy edits');
  115 |       for (const checkbox of await copy.getByRole('checkbox').all()) if (await checkbox.isChecked()) await click(checkbox);
  116 |       await click(copy.getByRole('checkbox', { name: 'Exposure', exact: true }));
  117 |       await click(copy.getByRole('button', { name: 'Copy selected categories', exact: true }));
  118 |       await click(card(page, rows[1])); await click(card(page, rows[3]), { modifiers: ['Shift'] });
  119 |       await page.evaluate(() => scrollTo(0, 0));
  120 |       const navigation = async () => ({ selection: await page.getByLabel('Selected photographs', { exact: true }).innerText(), query: await page.getByRole('searchbox', { name: 'Search filenames' }).inputValue(), gridScroll: await page.locator('.library-grid').evaluate(el => el.scrollTop) });
  121 |       data.navigationBefore = await navigation();
  122 |       let arrived = false;
  123 |       const gate = new Promise(resolve => { release = resolve; gateTimer = setTimeout(resolve, 20000); });
  124 |       await page.route('**/api/images/*/apply-edits', async route => {
  125 |         data.requests.push(new URL(route.request().url()).pathname);
  126 |         arrived = true; await gate; await route.continue();
  127 |       });
  128 |       const paste = await keyboardMenu('Paste edits');
  129 |       await click(paste.getByRole('checkbox', { name: 'Exposure', exact: true }));
  130 |       const apply = paste.getByRole('button', { name: 'Apply edits', exact: true });
  131 |       await probe('apply-before-click', apply);
  132 |       await click(apply);
```