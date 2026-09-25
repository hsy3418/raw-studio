import { test, expect } from '@playwright/test';
import { purgeOwnedRemoved } from './trash-ui.js';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

// Generated canvas PNGs are synthetic fixtures, not camera/RAW validation.
async function syntheticPng(page, color = '#739661') {
  return Buffer.from(await page.evaluate(color => {
    const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 96, 64);
    return canvas.toDataURL('image/png').split(',')[1];
  }, color), 'base64');
}

for (const viewport of [{ width: 1440, height: 800 }, { width: 390, height: 844 }]) {
  test(`visible library retains imports and safely deletes only the mistaken copy at ${viewport.width}px`, async ({ page, request }, testInfo) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    expect((await request.get('/api/health')).ok()).toBe(true);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    const baseline = await (await request.get('/api/images')).json();
    const ids = [];
    const list = page.getByTestId('image-list');
    const firstName = 'synthetic-library-keep.png', mistakenName = 'synthetic-library-mistaken.png';
    const originals = [];
    async function importSource(name, color) {
      const bytes = await syntheticPng(page, color);
      const path = testInfo.outputPath(name); await fs.writeFile(path, bytes);
      originals.push({ path, bytes });
      const uploaded = page.waitForResponse(response => response.url().endsWith('/api/images') && response.request().method() === 'POST');
      await page.getByLabel('Import photographs').setInputFiles(path);
      const response = await uploaded; expect(response.status()).toBe(201);
      const record = await response.json(); ids.push(record.id);
      await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${name}`);
      await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
      return record.id;
    }
    try {
      const firstId = await importSource(firstName, '#739661');
      await expect(list.getByRole('button', { name: firstName, exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Hide filmstrip' }).click();
      const mistakenId = await importSource(mistakenName, '#996677');
      await expect(list).toBeVisible();
      await expect(list.locator('.film-card')).toHaveCount(Math.min(24, baseline.length + 2));
      await expect(page.getByRole('heading', { name: `Library ${baseline.length + 2}`, exact: true })).toBeVisible();
      const first = list.getByRole('button', { name: firstName, exact: true });
      const mistaken = list.getByRole('button', { name: mistakenName, exact: true });
      await expect(first).toBeVisible(); await expect(mistaken).toHaveAttribute('aria-pressed', 'true');
      await first.click();
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${firstName}`);
      await mistaken.click();
      await expect(mistaken).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: 'Delete selected' }).click();
      const dialog = page.getByRole('dialog', { name: 'Remove from library?' });
      await expect(dialog).toContainText(mistakenName);
      await expect(dialog).toContainText('Your source file will not be touched.');
      expect(await dialog.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent)).toBe('Cancel');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      const afterCancel = await (await request.get('/api/images')).json();
      expect(afterCancel.map(image => image.id).sort()).toEqual([...baseline.map(image => image.id), firstId, mistakenId].sort());
      await expect(mistaken).toBeVisible();
      await page.getByRole('button', { name: 'Delete selected' }).click();
      await dialog.getByRole('button', { name: 'Remove from library', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(mistaken).toHaveCount(0);
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      const remainingIds = [...baseline.map(image => image.id), firstId].sort();
      expect((await (await request.get('/api/images')).json()).map(image => image.id).sort()).toEqual(remainingIds);
      await page.getByRole('button', { name: 'Hide filmstrip' }).click();
      await page.reload();
      await expect(list).toBeVisible();
      await expect(list.locator('.film-card')).toHaveCount(Math.min(24, baseline.length + 1));
      await expect(list.getByRole('button', { name: new RegExp(firstName) })).toBeVisible();
      await expect(list.getByRole('button', { name: new RegExp(mistakenName) })).toHaveCount(0);
      expect((await (await request.get('/api/images')).json()).map(image => image.id).sort()).toEqual(remainingIds);
      for (const original of originals) expect(await fs.readFile(original.path)).toEqual(original.bytes);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('library-after-reload.png') });
      expect(errors).toEqual([]);
    } finally {
      for (const id of ids) await request.delete(`/api/images/${id}`);
      await purgeOwnedRemoved(request, ids);
    }
  });
}

test('many synthetic imports stay in a bounded scrollable filmstrip with honest placeholders', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  const baseline = await (await request.get('/api/images')).json();
  const batch = randomUUID();
  // This is a many-photo layout test; distinct colors make the sources truly
  // different instead of depending on silently importing identical copies.
  const files = await Promise.all(Array.from({ length: 12 }, async (_, i) => ({ name: `synthetic-library-batch-${batch}-${i}.png`, mimeType: 'image/png', buffer: await syntheticPng(page, `rgb(${90+i}, 150, 97)`) })));
  const ids = [];
  const uploads = [];
  page.on('response', response => {
    if (response.url().endsWith('/api/images') && response.request().method() === 'POST') uploads.push(response.json().then(image => ids.push(image.id)));
  });
  try {
    await page.getByLabel('Import photographs').setInputFiles(files);
    const list = page.getByTestId('image-list');
    // Existing linked/offline records may already fill additional catalog pages.
    await expect(list.locator('.film-card')).toHaveCount(Math.min(24, baseline.length + files.length));
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${files[0].name}`);
    // All newly imported photographs load thumbnails, including unvisited ones.
    // Unrelated retained linked sources may legitimately be offline/changed.
    for (const file of files) {
      await expect.poll(() => list.getByRole('button', { name: file.name, exact: true }).locator('img').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    }
    await expect(list.getByText('Select to preview')).toHaveCount(0);
    for (const viewport of [{ width: 1440, height: 800 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const size = await list.evaluate(element => ({ height: element.clientHeight, width: element.clientWidth, scrollWidth: element.scrollWidth }));
      expect(size.height).toBeLessThanOrEqual(120);
      expect(size.scrollWidth).toBeGreaterThan(size.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const last = list.getByRole('button', { name: new RegExp(files[0].name) });
      await last.click();
      await expect(last).toBeInViewport();
      await expect(last).toHaveAttribute('aria-pressed', 'true');
      expect(await list.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Hide filmstrip' }).click();
      await page.getByRole('button', { name: 'Show filmstrip' }).click();
      await expect(list).toBeVisible();
    }
  } finally {
    await Promise.all(uploads);
    for (const id of ids) await request.delete(`/api/images/${id}`);
      await purgeOwnedRemoved(request, ids);
  }
});
