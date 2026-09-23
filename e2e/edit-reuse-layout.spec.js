import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { syntheticPng, saved, current, card, cleanReuse, reuseRows } from './reuse-helpers.js';

test.use({ actionTimeout: 5000 });
const root = path.resolve(import.meta.dirname, '..');
const out = process.env.REUSE_LAYOUT_EVIDENCE;

// This observer never scrolls or focuses. A successful locator.click alone is
// not evidence of discoverability: Playwright scrolls offscreen controls.
async function rect(locator) {
  return locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom,
      contained: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      hit: !!hit && (el === hit || el.contains(hit)), scrollY, scrollTop: el.scrollTop,
      clientHeight: el.clientHeight, scrollHeight: el.scrollHeight,
      focused: document.activeElement === el, focusVisible: el.matches(':focus-visible') };
  });
}
for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
  test(`reuse layout: contained keyboard menus, native preset focus, foreground cancel and photo at ${width}`, async ({ page, request }) => {
    test.setTimeout(120000);
    const ownedPresets = [];
    const owned = [], data = { width, height, probes: {}, clicks: [], requests: [], pageErrors: [] };
    const name = `layout-${width}`;
    let release = () => {}, gateTimer;
    const probe = async (label, locator, check = true) => {
      const value = await rect(locator); data.probes[label] = value;
      if (check) { expect.soft(value.contained, `${label} viewport containment`).toBe(true); expect.soft(value.hit, `${label} hit testing`).toBe(true); }
      return value;
    };
    const shot = async label => { if (out) await page.screenshot({ path: path.join(out, `${name}-${label}.png`) }); };
    const click = async (locator, options) => {
      data.clicks.push({ text: await locator.innerText(), before: await rect(locator) });
      await locator.click(options);
      data.clicks.at(-1).afterScrollY = await page.evaluate(() => scrollY);
    };
    const keyboardMenu = async action => {
      const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
      await trigger.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
      await expect(trigger).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('[role="menuitem"]:not(:disabled)').first()).toBeFocused();
      if (action === 'Presets' || action === 'Paste edits') await page.keyboard.press('End');
      if (action === 'Paste edits') await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      return page.getByRole('dialog', { name: action, exact: true });
    };
    try {
      if (out) await fs.mkdir(out, { recursive: true });
      page.on('pageerror', error => data.pageErrors.push(error.message));
      await page.setViewportSize({ width, height });
      const prefix = `l${randomUUID().slice(0, 5)}`;
      const rows = [];
      for (let i = 0; i < 4; i++) {
        const response = await request.post('/api/images', { multipart: { file: { name: `${prefix}-${i}.png`, mimeType: 'image/png', buffer: syntheticPng(960, 640) } } });
        expect(response.status()).toBe(201); const row = await response.json(); rows.push(row); owned.push(row.id);
      }
      rows[0] = await saved(request, rows[0], { exposure: .8 });
      await page.goto('/');
      await click(page.getByRole('button', { name: 'Library', exact: true }));
      await click(page.getByRole('button', { name: 'Catalog', exact: true }));
      await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
      await openLibraryFilters(page);
      await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
      await openLibraryFilters(page);
      await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      await click(card(page, rows[0]));
      await click(page.getByRole('button', { name: 'Open in Develop', exact: true }));
      const image = page.getByTestId('photo-preview');
      await expect.poll(() => image.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
      await page.evaluate(() => scrollTo(0, 0));
      await expect(image).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
      await page.evaluate(() => document.fonts.ready);
      data.initialLayout = await page.locator('.app-header, .image-toolbar, .edit-toolbar, .history-actions, .stage').evaluateAll(els => els.map(el => ({ className: el.className, text: el.textContent, rect: el.getBoundingClientRect().toJSON(), children: [...el.children].map(c => ({ text: c.textContent, rect: c.getBoundingClientRect().toJSON() })) })));
      data.photo = await image.evaluate(el => {
        const r = el.getBoundingClientRect(), scale = Math.min(r.width / el.naturalWidth, r.height / el.naturalHeight);
        return { x: r.x + (r.width - el.naturalWidth * scale) / 2, y: r.y + (r.height - el.naturalHeight * scale) / 2, width: el.naturalWidth * scale, height: el.naturalHeight * scale, scrollY };
      });
      await shot('photo');
      if (width === 390) {
        // The original audit's 193.7px was at document scrollY=33, not 0.
        // Assert both coordinates so auto-scroll cannot manufacture a pass.
        expect.soft(data.photo.y).toBeCloseTo(226.7, 0);
        expect.soft(data.photo.width).toBeCloseTo(374, 0); expect.soft(data.photo.height).toBeCloseTo(249.33, 0);
        await page.evaluate(() => scrollTo(0, 33));
        data.baselineScrollPhoto = await rect(image);
        expect.soft(data.baselineScrollPhoto.scrollY).toBe(33);
        expect.soft(data.baselineScrollPhoto.y).toBeCloseTo(193.7, 0);
        await shot('photo-baseline-scroll33');
        await page.evaluate(() => scrollTo(0, 0));
      }
      for (const label of ['Undo', 'Redo']) {
        const r = await probe(label, page.getByRole('button', { name: label, exact: true }));
        expect.soft(r.width).toBeGreaterThanOrEqual(24); expect.soft(r.height).toBeGreaterThanOrEqual(30);
      }
      for (const workspace of ['Develop', 'Catalog']) {
        if (workspace === 'Catalog') { await click(page.getByRole('button', { name: 'Library', exact: true })); await page.evaluate(() => scrollTo(0, 0)); }
        const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
        await probe(`${workspace}-trigger`, trigger);
        await trigger.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
        await expect(trigger).toBeFocused();
        expect.soft((await rect(trigger)).focusVisible).toBe(true);
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Copy edits', exact: true })).toBeFocused();
        await probe(`${workspace}-menu`, page.getByRole('menu'));
        for (const action of ['Copy edits', 'Paste edits', 'Presets']) await probe(`${workspace}-${action}`, page.getByRole('menuitem', { name: action, exact: true }));
        await shot(`${workspace}-menu`);
        await page.keyboard.press('Enter');
        const copy = page.getByRole('dialog', { name: 'Copy edits', exact: true });
        await expect(copy.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
        await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
        const preset = await keyboardMenu('Presets');
        const cancel = preset.getByRole('button', { name: 'Cancel', exact: true });
        await expect(cancel).toHaveCount(1); await expect(cancel).toBeFocused();
        data.probes[`${workspace}-preset-dialog`] = await rect(preset);
        await probe(`${workspace}-preset-title`, preset.getByRole('heading', { name: 'Presets', exact: true }));
        await probe(`${workspace}-preset-close`, preset.getByRole('button', { name: 'Close dialog' }));
        await probe(`${workspace}-preset-cancel`, cancel);
        await probe(`${workspace}-preset-first-field`, preset.getByRole('combobox', { name: 'Preset', exact: true }));
        expect.soft((await rect(preset)).scrollTop).toBe(0);
        await shot(`${workspace}-preset-initial`);
        if (workspace === 'Develop') {
          // Deliberate form scrolling is separate from the initial-focus probe.
          await preset.getByRole('textbox', { name: 'Preset name', exact: true }).fill(`Layout ${width}`);
          for (const checkbox of await preset.getByRole('checkbox').all()) if (await checkbox.isChecked()) await click(checkbox);
          await click(preset.getByRole('checkbox', { name: 'Exposure', exact: true }));
          const save = preset.getByRole('button', { name: 'Save preset', exact: true });
          await save.scrollIntoViewIfNeeded();
          await probe('preset-save-after-deliberate-body-scroll', save);
          const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/presets');
          await click(save); const response = await created; expect(response.status()).toBe(201);
          const record = await response.json(); ownedPresets.push(record);
          expect(record.transfer.categories).toEqual({ exposure: { exposure: .8 } });
          const collection = await (await request.get('/api/presets')).json();
          expect(collection.presets.find(p => p.id === record.id)).toEqual(record);
          await expect(preset.getByRole('checkbox', { name: 'Exposure', exact: true })).not.toBeChecked();
          await probe('preset-close-after-body-scroll', preset.getByRole('button', { name: 'Close dialog' }));
          await probe('preset-cancel-after-body-scroll', cancel);
          data.probes.presetBody = await rect(preset.locator('.preset-dialog-body'));
          await shot('preset-scrolled-body');
        }
        await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
      }
      // Copy one category, explicitly select only B/C/D. Setup clicks are
      // recorded separately and may scroll; reset before measured admission.
      const copy = await keyboardMenu('Copy edits');
      for (const checkbox of await copy.getByRole('checkbox').all()) if (await checkbox.isChecked()) await click(checkbox);
      await click(copy.getByRole('checkbox', { name: 'Exposure', exact: true }));
      await click(copy.getByRole('button', { name: 'Copy selected categories', exact: true }));
      await click(page.getByRole('button', { name: 'Dismiss notification' }));
      await click(card(page, rows[1])); await click(card(page, rows[3]), { modifiers: ['Shift'] });
      await page.evaluate(() => scrollTo(0, 0));
      const navigation = async () => ({ selection: await page.getByLabel('Selected photographs', { exact: true }).innerText(), query: await page.getByRole('searchbox', { name: 'Search filenames' }).inputValue(), gridScroll: await page.locator('.library-grid').evaluate(el => el.scrollTop) });
      data.navigationBefore = await navigation();
      let arrived = false;
      const gate = new Promise(resolve => { release = resolve; gateTimer = setTimeout(resolve, 20000); });
      await page.route('**/api/images/*/apply-edits', async route => {
        data.requests.push(new URL(route.request().url()).pathname);
        arrived = true; await gate; await route.continue();
      });
      const paste = await keyboardMenu('Paste edits');
      await click(paste.getByRole('checkbox', { name: 'Exposure', exact: true }));
      const apply = paste.getByRole('button', { name: 'Apply edits', exact: true });
      await probe('apply-before-click', apply);
      await click(apply);
      await expect.poll(() => arrived).toBe(true);
      await expect(paste).not.toBeVisible();
      const result = page.getByRole('region', { name: 'Edit reuse results', exact: true });
      const cancel = result.getByRole('button', { name: 'Cancel applying', exact: true });
      await probe('cancel-on-admission', cancel); await probe('progress-on-admission', result.getByRole('progressbar'));
      data.admissionScrollY = await page.evaluate(() => scrollY);
      expect.soft(data.admissionScrollY).toBe(0);
      await shot('cancel-before-any-scroll');
      const hide = result.getByRole('button', { name: 'Hide edit reuse results' });
      await probe('hide-before-click', hide); await click(hide);
      const reopen = page.getByRole('button', { name: 'Edit reuse results', exact: true });
      await probe('reopen-before-click', reopen); await click(reopen);
      await probe('cancel-on-reopen', cancel); await probe('progress-on-reopen', result.getByRole('progressbar'));
      expect.soft(await page.evaluate(() => scrollY)).toBe(data.admissionScrollY);
      await shot('cancel-reopened-before-scroll');
      await click(cancel); release(); clearTimeout(gateTimer);
      await expect(result).toContainText('Edit reuse complete');
      await expect(result.locator('li')).toHaveCount(3);
      await expect(result).toContainText('skipped');
      data.navigationAfter = await navigation(); expect(data.navigationAfter).toEqual(data.navigationBefore);
      expect(data.requests).toEqual([`/api/images/${rows[1].id}/apply-edits`]);
      expect((await current(request, rows[1].id)).adjustments.exposure).toBe(.8);
      for (const row of [rows[0], ...rows.slice(2)]) expect((await current(request, row.id)).adjustments).toEqual(row.adjustments);
      data.probes.results = await rect(result); data.probes.resultList = await rect(result.locator('ul'));
      await shot('complete');
      expect(data.pageErrors).toEqual([]);
    } finally {
      release(); clearTimeout(gateTimer);
      for (const record of ownedPresets) {
        expect((await request.delete(`/api/presets/${record.id}?expected_revision=${record.revision}`)).status()).toBe(204);
        expect((await (await request.get('/api/presets')).json()).presets.some(p => p.id === record.id)).toBe(false);
      }
      await cleanReuse(page, request, owned);
      for (const id of owned) expect((await request.get(`/api/images/${id}`)).status()).toBe(404);
      data.cleanup = 'all owned images deleted and 404 verified';
      if (out) {
        data.bundle = {};
        for (const file of await fs.readdir(path.join(root, 'frontend/dist/assets'))) if (/\.(js|css)$/.test(file)) data.bundle[file] = createHash('sha256').update(await fs.readFile(path.join(root, 'frontend/dist/assets', file))).digest('hex');
        data.writerSourceSha256 = createHash('sha256').update(await fs.readFile(path.join(root, 'frontend/src/editor.ts'))).digest('hex');
        await fs.writeFile(path.join(out, `${name}.json`), JSON.stringify(data, null, 2));
      }
    }
  });
}


test('mobile long target results scroll independently while cancellation survives page scroll and reopen', async ({ page, request }) => {
  test.setTimeout(120000);
  const owned = [], data = { clicks: [], requests: [] };
  let release = () => {}, timer;
  const click = async locator => {
    data.clicks.push({ text: await locator.innerText(), before: await rect(locator) });
    await locator.click();
  };
  const reachable = async locator => { const r = await rect(locator); expect(r.contained).toBe(true); expect(r.hit).toBe(true); return r; };
  try {
    const { prefix, rows } = await reuseRows(request, owned, 13);
    rows[0] = await saved(request, rows[0], { exposure: .6 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await click(page.getByRole('button', { name: 'Library', exact: true }));
    await click(page.getByRole('button', { name: 'Catalog', exact: true }));
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(rows[0].filename);
    await click(card(page, rows[0]));
    await click(page.getByRole('button', { name: 'Open in Develop', exact: true }));
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
    const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
    await trigger.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    const copy = page.getByRole('dialog', { name: 'Copy edits', exact: true });
    for (const checkbox of await copy.getByRole('checkbox').all()) if (await checkbox.isChecked()) await click(checkbox);
    await click(copy.getByRole('checkbox', { name: 'Exposure', exact: true }));
    await click(copy.getByRole('button', { name: 'Copy selected categories', exact: true }));
    // Keep the copy toast: foreground controls must also be above it.
    await click(page.getByRole('button', { name: 'Library', exact: true }));
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
    await click(page.getByRole('button', { name: 'Select all results', exact: true }));
    await page.evaluate(() => scrollTo(0, 0));
    const gate = new Promise(resolve => { release = resolve; timer = setTimeout(resolve, 20000); });
    await page.route('**/api/images/*/apply-edits', async route => { data.requests.push(new URL(route.request().url()).pathname); await gate; await route.continue(); });
    await trigger.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('End'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
    const paste = page.getByRole('dialog', { name: 'Paste edits', exact: true });
    await click(paste.getByRole('checkbox', { name: 'Exposure', exact: true }));
    const apply = paste.getByRole('button', { name: 'Apply edits', exact: true });
    await reachable(apply); await click(apply);
    await expect.poll(() => data.requests.length).toBe(1);
    const results = page.getByRole('region', { name: 'Edit reuse results', exact: true });
    const cancel = results.getByRole('button', { name: 'Cancel applying', exact: true });
    data.admission = await reachable(cancel);
    await page.evaluate(() => scrollTo(0, 400));
    data.scrolled = await reachable(cancel);
    const hide = results.getByRole('button', { name: 'Hide edit reuse results', exact: true });
    await reachable(hide); await click(hide);
    const reopen = page.getByRole('button', { name: 'Edit reuse results', exact: true });
    await reachable(reopen); await click(reopen);
    data.reopened = await reachable(cancel);
    expect(data.reopened.scrollY).toBe(data.scrolled.scrollY);
    await click(cancel); release(); clearTimeout(timer);
    await expect(results).toContainText('Edit reuse complete');
    await expect(results.locator('li')).toHaveCount(13);
    expect(data.requests).toHaveLength(1);
    const completedId = data.requests[0].split('/')[3];
    for (const row of rows) {
      const actual = await current(request, row.id);
      expect(actual.adjustments).toEqual({ ...row.adjustments, ...(row.id === completedId ? { exposure: .6 } : {}) });
    }
    const list = results.locator('ul');
    data.list = await rect(list);
    expect(data.list.scrollHeight).toBeGreaterThan(data.list.clientHeight);
    expect(data.list.height).toBeLessThanOrEqual(844 * .24 + 1);
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    data.last = await reachable(list.locator('li').last());
    data.close = await reachable(results.getByRole('button', { name: 'Close', exact: true }));
    expect(await page.evaluate(() => scrollY)).toBe(data.reopened.scrollY);
    if (out) await page.screenshot({ path: path.join(out, 'long-results-scrolled.png') });
    await click(results.getByRole('button', { name: 'Close', exact: true }));
    await expect(results).not.toBeVisible();
  } finally {
    release(); clearTimeout(timer); await cleanReuse(page, request, owned);
    for (const id of owned) expect((await request.get(`/api/images/${id}`)).status()).toBe(404);
    data.cleanup = 'all owned images deleted and 404 verified';
    if (out) await fs.writeFile(path.join(out, 'long-results.json'), JSON.stringify(data, null, 2));
  }
});
