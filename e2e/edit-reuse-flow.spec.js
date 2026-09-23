import { test, expect } from '@playwright/test';
import { reuseRows, saved, current, browse, card, develop, reuseMenu, onlyCategories, copyCategories, pasteCategories, decodedExport, originalHashes, cleanReuse } from './reuse-helpers.js';

test.use({ actionTimeout: 5000 });

test('copy live edits, selectively paste to Library B/C, and undo each photo without changing A or originals', async ({ page, request }) => {
  test.setTimeout(120000);
  const owned = [];
  const pageErrors = []; page.on('pageerror', error => pageErrors.push(error.message));
  try {
    const { prefix, rows } = await reuseRows(request, owned);
    rows[0] = await saved(request, rows[0], { white_balance_red: 1.5, frame: { ...rows[0].adjustments.frame, rotation: 90 }, contrast: 15 });
    rows[1] = await saved(request, rows[1], { exposure: -.4, white_balance_blue: 1.3, frame: { ...rows[1].adjustments.frame, rotation: 180 } });
    rows[2] = await saved(request, rows[2], { exposure: -.7, saturation: 12 });
    const hashes = await originalHashes(owned);
    const beforePixels = await decodedExport(request, rows[1]);
    await browse(page, prefix);
    await develop(page, rows[0]);
    await page.route(`**/api/images/${rows[0].id}/adjustments`, route => route.fulfill({ status: 503, json: { detail: 'Injected source save failure' } }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1.5');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    const copy = await reuseMenu(page, 'Copy edits');
    await expect(copy).toContainText(rows[0].filename);
    for (const name of ['Exposure', 'White balance', 'Frame']) await expect(copy.getByRole('checkbox', { name, exact: true })).not.toBeChecked();
    await onlyCategories(copy, ['Exposure', 'White balance', 'Frame']);
    await copy.getByRole('button', { name: 'Copy selected categories', exact: true }).click();
    expect((await current(request, rows[0].id)).adjustments.exposure).toBe(0);
    await browse(page, prefix, false);
    await card(page, rows[1]).click();
    await card(page, rows[2]).click({ modifiers: ['Control'] });
    const scroll = await page.locator('.library-grid').evaluate(el => el.scrollTop);
    const paste = await reuseMenu(page, 'Paste edits');
    for (const row of rows.slice(1)) await expect(paste).toContainText(row.filename);
    for (const name of ['Exposure', 'White balance', 'Frame']) await expect(paste.getByRole('checkbox', { name, exact: true })).not.toBeChecked();
    await expect(paste.getByRole('button', { name: 'Apply edits', exact: true })).toBeDisabled();
    await paste.getByRole('checkbox', { name: 'Exposure', exact: true }).check();
    const renderRequests = [];
    const onRequest = req => { if (/\/(preview|detail)$/.test(new URL(req.url()).pathname)) renderRequests.push(req.url()); };
    page.on('request', onRequest);
    await paste.getByRole('button', { name: 'Apply edits', exact: true }).click();
    await expect.poll(async () => (await current(request, rows[2].id)).adjustments.exposure).toBe(1.5);
    const results = page.getByRole('region', { name: 'Edit reuse results', exact: true });
    await expect(results).toContainText(rows[1].filename);
    await expect(results).toContainText(rows[2].filename);
    for (const row of rows.slice(1)) expect((await current(request, row.id)).adjustments).toEqual({ ...row.adjustments, exposure: 1.5 });
    expect(renderRequests).toEqual([]);
    page.off('request', onRequest);
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
    expect(await page.locator('.library-grid').evaluate(el => el.scrollTop)).toBe(scroll);
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1.5');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    expect((await current(request, rows[0].id)).adjustments.exposure).toBe(0);
    await page.unroute(`**/api/images/${rows[0].id}/adjustments`);
    await page.getByRole('button', { name: 'Retry save', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    for (const row of rows.slice(1)) {
      await browse(page, prefix, false); await develop(page, row);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue(String(row.adjustments.exposure));
      await expect.poll(async () => (await current(request, row.id)).adjustments.exposure).toBe(row.adjustments.exposure);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await expect.poll(async () => (await current(request, row.id)).adjustments.exposure).toBe(1.5);
    }
    const afterPixels = await decodedExport(request, await current(request, rows[1].id));
    expect(afterPixels.size).toEqual(beforePixels.size);
    afterPixels.pixel.forEach((value, i) => expect(value).toBeGreaterThan(beforePixels.pixel[i]));
    await page.reload();
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1.5');
    expect(await originalHashes(owned)).toEqual(hashes);
    expect(pageErrors).toEqual([]);
  } finally { await cleanReuse(page, request, owned); }
});

test('partial apply reports each failure, preserves unsupported target, and continues without rendering every photo', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await reuseRows(request, owned);
    rows[0] = await saved(request, rows[0], { exposure: 1 });
    await browse(page, prefix); await develop(page, rows[0]);
    await copyCategories(page, ['Exposure']);
    await browse(page, prefix, false);
    await card(page, rows[1]).click(); await card(page, rows[2]).click({ modifiers: ['Control'] });
    await page.route(`**/api/images/${rows[1].id}/apply-edits`, route => route.fulfill({ status: 422, json: { detail: 'Injected incompatible target settings' } }));
    const result = await pasteCategories(page, ['Exposure']);
    await expect.poll(async () => (await current(request, rows[2].id)).adjustments.exposure).toBe(1);
    await expect(result).toContainText('Injected incompatible target settings');
    await expect(result).toContainText(rows[1].filename);
    await expect(result).toContainText(rows[2].filename);
    expect((await current(request, rows[1].id)).adjustments).toEqual(rows[1].adjustments);
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
  } finally { await cleanReuse(page, request, owned); }
});

test('cancel applying finishes the current target and skips remaining explicit targets', async ({ page, request }) => {
  const owned = [];
  let release; const gate = new Promise(resolve => { release = resolve; });
  let arrived = false;
  try {
    const { prefix, rows } = await reuseRows(request, owned, 4);
    rows[0] = await saved(request, rows[0], { exposure: .8 });
    await browse(page, prefix); await develop(page, rows[0]); await copyCategories(page, ['Exposure']);
    await browse(page, prefix, false);
    await card(page, rows[1]).click(); await card(page, rows[3]).click({ modifiers: ['Shift'] });
    const requests = [];
    await page.route('**/api/images/*/apply-edits', async route => {
      requests.push(new URL(route.request().url()).pathname);
      if (requests.length === 1) { arrived = true; await gate; }
      await route.continue();
    });
    const results = await pasteCategories(page, ['Exposure']);
    await expect.poll(() => arrived).toBe(true);
    await results.getByRole('button', { name: 'Cancel applying', exact: true }).click();
    release();
    await expect.poll(async () => (await current(request, rows[1].id)).adjustments.exposure).toBe(.8);
    await expect(results).toContainText(/skipped/i);
    expect(requests).toEqual([`/api/images/${rows[1].id}/apply-edits`]);
    for (const row of rows.slice(2)) expect((await current(request, row.id)).adjustments).toEqual(row.adjustments);
  } finally { release(); await cleanReuse(page, request, owned); }
});

test('lost apply response keeps an activated target visibly unresolved until explicit guarded recovery', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await reuseRows(request, owned, 2);
    rows[0] = await saved(request, rows[0], { exposure: 1 });
    await browse(page, prefix); await develop(page, rows[0]); await copyCategories(page, ['Exposure']);
    await browse(page, prefix, false); await card(page, rows[1]).click();
    await page.route(`**/api/images/${rows[1].id}/apply-edits`, async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    const results = await pasteCategories(page, ['Exposure']);
    await expect(results).toContainText(/uncertain/i);
    expect((await current(request, rows[1].id)).adjustments.exposure).toBe(1);
    await develop(page, rows[1]);
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('0');
    const copy = await reuseMenu(page, 'Copy edits');
    await expect(copy).toContainText(/unsaved|uncertain|unconfirmed|save failed/i);
    await copy.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.unroute(`**/api/images/${rows[1].id}/apply-edits`);
    await page.getByRole('button', { name: 'Retry save', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    expect((await current(request, rows[1].id)).adjustments.exposure).toBe(0);
    await expect(results).toContainText(/no transfer was retried/i);
  } finally { await cleanReuse(page, request, owned); }
});

for (const width of [1440, 390]) {
  test(`Edit reuse keyboard/dialog opt-in and framing are reachable at ${width}px`, async ({ page, request }) => {
    const owned = [];
    try {
      const { prefix, rows } = await reuseRows(request, owned, 2);
      rows[0] = await saved(request, rows[0], { frame: { ...rows[0].adjustments.frame, rotation: 90 } });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await browse(page, prefix); await develop(page, rows[0]);
      const trigger = page.getByRole('button', { name: 'Edit reuse', exact: true });
      await trigger.focus(); await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitem', { name: 'Copy edits', exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Copy edits', exact: true });
      await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await copyCategories(page, ['Frame']);
      await browse(page, prefix, false); await card(page, rows[1]).click();
      const before = await decodedExport(request, rows[1]);
      await pasteCategories(page, ['Frame']);
      await expect.poll(async () => (await current(request, rows[1].id)).adjustments.frame.rotation).toBe(90);
      const after = await decodedExport(request, await current(request, rows[1].id));
      expect(after.size).toEqual([before.size[1], before.size[0]]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await cleanReuse(page, request, owned); }
  });
}
