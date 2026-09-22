# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: edit-reuse-layout.spec.js >> reuse layout: contained keyboard menus, native preset focus, foreground cancel and photo at 1280
- Location: e2e/edit-reuse-layout.spec.js:25:3

# Error details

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
Received: 120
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
Received: 120
```

# Test source

```ts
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
  32  |       if (check) { expect.soft(value.contained, `${label} viewport containment`).toBe(true); expect.soft(value.hit, `${label} hit testing`).toBe(true); }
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
  56  |       const prefix = `l${randomUUID().slice(0, 5)}`;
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
  74  |       await expect(image).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
  75  |       await page.evaluate(() => document.fonts.ready);
  76  |       data.initialLayout = await page.locator('.app-header, .image-toolbar, .edit-toolbar, .history-actions, .stage').evaluateAll(els => els.map(el => ({ className: el.className, text: el.textContent, rect: el.getBoundingClientRect().toJSON(), children: [...el.children].map(c => ({ text: c.textContent, rect: c.getBoundingClientRect().toJSON() })) })));
  77  |       data.photo = await image.evaluate(el => {
  78  |         const r = el.getBoundingClientRect(), scale = Math.min(r.width / el.naturalWidth, r.height / el.naturalHeight);
  79  |         return { x: r.x + (r.width - el.naturalWidth * scale) / 2, y: r.y + (r.height - el.naturalHeight * scale) / 2, width: el.naturalWidth * scale, height: el.naturalHeight * scale, scrollY };
  80  |       });
  81  |       await shot('photo');
  82  |       if (width === 390) {
  83  |         // The original audit's 193.7px was at document scrollY=33, not 0.
  84  |         // Assert both coordinates so auto-scroll cannot manufacture a pass.
  85  |         expect.soft(data.photo.y).toBeCloseTo(226.7, 0);
  86  |         expect.soft(data.photo.width).toBeCloseTo(374, 0); expect.soft(data.photo.height).toBeCloseTo(249.33, 0);
  87  |         await page.evaluate(() => scrollTo(0, 33));
  88  |         data.baselineScrollPhoto = await rect(image);
  89  |         expect.soft(data.baselineScrollPhoto.scrollY).toBe(33);
  90  |         expect.soft(data.baselineScrollPhoto.y).toBeCloseTo(193.7, 0);
  91  |         await shot('photo-baseline-scroll33');
  92  |         await page.evaluate(() => scrollTo(0, 0));
  93  |       }
  94  |       for (const label of ['Undo', 'Redo']) {
  95  |         const r = await probe(label, page.getByRole('button', { name: label, exact: true }));
  96  |         expect.soft(r.width).toBeGreaterThanOrEqual(24); expect.soft(r.height).toBeGreaterThanOrEqual(30);
  97  |       }
  98  |       for (const workspace of ['Develop', 'Catalog']) {
  99  |         if (workspace === 'Catalog') { await click(page.getByRole('button', { name: 'Library', exact: true })); await page.evaluate(() => scrollTo(0, 0)); }
  100 |         const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
  101 |         await probe(`${workspace}-trigger`, trigger);
  102 |         await trigger.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  103 |         await expect(trigger).toBeFocused();
  104 |         expect.soft((await rect(trigger)).focusVisible).toBe(true);
  105 |         await page.keyboard.press('Enter');
  106 |         await expect(page.getByRole('menuitem', { name: 'Copy edits', exact: true })).toBeFocused();
  107 |         await probe(`${workspace}-menu`, page.getByRole('menu'));
  108 |         for (const action of ['Copy edits', 'Paste edits', 'Presets']) await probe(`${workspace}-${action}`, page.getByRole('menuitem', { name: action, exact: true }));
  109 |         await shot(`${workspace}-menu`);
  110 |         await page.keyboard.press('Enter');
  111 |         const copy = page.getByRole('dialog', { name: 'Copy edits', exact: true });
  112 |         await expect(copy.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  113 |         await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
  114 |         const preset = await keyboardMenu('Presets');
  115 |         const cancel = preset.getByRole('button', { name: 'Cancel', exact: true });
  116 |         await expect(cancel).toHaveCount(1); await expect(cancel).toBeFocused();
  117 |         data.probes[`${workspace}-preset-dialog`] = await rect(preset);
  118 |         await probe(`${workspace}-preset-title`, preset.getByRole('heading', { name: 'Presets', exact: true }));
  119 |         await probe(`${workspace}-preset-close`, preset.getByRole('button', { name: 'Close dialog' }));
  120 |         await probe(`${workspace}-preset-cancel`, cancel);
  121 |         await probe(`${workspace}-preset-first-field`, preset.getByRole('combobox', { name: 'Preset', exact: true }));
> 122 |         expect.soft((await rect(preset)).scrollTop).toBe(0);
      |                                                     ^ Error: expect(received).toBe(expected) // Object.is equality
  123 |         await shot(`${workspace}-preset-initial`);
  124 |         await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
  125 |       }
  126 |       // Copy one category, explicitly select only B/C/D. Setup clicks are
  127 |       // recorded separately and may scroll; reset before measured admission.
  128 |       const copy = await keyboardMenu('Copy edits');
  129 |       for (const checkbox of await copy.getByRole('checkbox').all()) if (await checkbox.isChecked()) await click(checkbox);
  130 |       await click(copy.getByRole('checkbox', { name: 'Exposure', exact: true }));
  131 |       await click(copy.getByRole('button', { name: 'Copy selected categories', exact: true }));
  132 |       await click(page.getByRole('button', { name: 'Dismiss notification' }));
  133 |       await click(card(page, rows[1])); await click(card(page, rows[3]), { modifiers: ['Shift'] });
  134 |       await page.evaluate(() => scrollTo(0, 0));
  135 |       const navigation = async () => ({ selection: await page.getByLabel('Selected photographs', { exact: true }).innerText(), query: await page.getByRole('searchbox', { name: 'Search filenames' }).inputValue(), gridScroll: await page.locator('.library-grid').evaluate(el => el.scrollTop) });
  136 |       data.navigationBefore = await navigation();
  137 |       let arrived = false;
  138 |       const gate = new Promise(resolve => { release = resolve; gateTimer = setTimeout(resolve, 20000); });
  139 |       await page.route('**/api/images/*/apply-edits', async route => {
  140 |         data.requests.push(new URL(route.request().url()).pathname);
  141 |         arrived = true; await gate; await route.continue();
  142 |       });
  143 |       const paste = await keyboardMenu('Paste edits');
  144 |       await click(paste.getByRole('checkbox', { name: 'Exposure', exact: true }));
  145 |       const apply = paste.getByRole('button', { name: 'Apply edits', exact: true });
  146 |       await probe('apply-before-click', apply);
  147 |       await click(apply);
  148 |       await expect.poll(() => arrived).toBe(true);
  149 |       await expect(paste).not.toBeVisible();
  150 |       const result = page.getByRole('region', { name: 'Edit reuse results', exact: true });
  151 |       const cancel = result.getByRole('button', { name: 'Cancel applying', exact: true });
  152 |       await probe('cancel-on-admission', cancel); await probe('progress-on-admission', result.getByRole('progressbar'));
  153 |       data.admissionScrollY = await page.evaluate(() => scrollY);
  154 |       await shot('cancel-before-any-scroll');
  155 |       const hide = result.getByRole('button', { name: 'Hide edit reuse results' });
  156 |       await probe('hide-before-click', hide); await click(hide);
  157 |       const reopen = page.getByRole('button', { name: 'Edit reuse results', exact: true });
  158 |       await probe('reopen-before-click', reopen); await click(reopen);
  159 |       await probe('cancel-on-reopen', cancel); await probe('progress-on-reopen', result.getByRole('progressbar'));
  160 |       await shot('cancel-reopened-before-scroll');
  161 |       await click(cancel); release(); clearTimeout(gateTimer);
  162 |       await expect(result).toContainText('Edit reuse complete');
  163 |       await expect(result.locator('li')).toHaveCount(3);
  164 |       await expect(result).toContainText('skipped');
  165 |       data.navigationAfter = await navigation(); expect(data.navigationAfter).toEqual(data.navigationBefore);
  166 |       expect(data.requests).toEqual([`/api/images/${rows[1].id}/apply-edits`]);
  167 |       expect((await current(request, rows[1].id)).adjustments.exposure).toBe(.8);
  168 |       for (const row of [rows[0], ...rows.slice(2)]) expect((await current(request, row.id)).adjustments).toEqual(row.adjustments);
  169 |       data.probes.results = await rect(result); data.probes.resultList = await rect(result.locator('ul'));
  170 |       await shot('complete');
  171 |       expect(data.pageErrors).toEqual([]);
  172 |     } finally {
  173 |       release(); clearTimeout(gateTimer);
  174 |       await cleanReuse(page, request, owned);
  175 |       for (const id of owned) expect((await request.get(`/api/images/${id}`)).status()).toBe(404);
  176 |       data.cleanup = 'all owned images deleted and 404 verified';
  177 |       if (out) {
  178 |         data.bundle = {};
  179 |         for (const file of await fs.readdir(path.join(root, 'frontend/dist/assets'))) if (/\.(js|css)$/.test(file)) data.bundle[file] = createHash('sha256').update(await fs.readFile(path.join(root, 'frontend/dist/assets', file))).digest('hex');
  180 |         data.writerSourceSha256 = createHash('sha256').update(await fs.readFile(path.join(root, 'frontend/src/editor.ts'))).digest('hex');
  181 |         await fs.writeFile(path.join(out, `${name}.json`), JSON.stringify(data, null, 2));
  182 |       }
  183 |     }
  184 |   });
  185 | }
  186 |
```