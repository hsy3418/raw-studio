import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

test.use({ actionTimeout: 5000 });
test('adding a folder opens a browsable chooser rather than requiring a pasted path', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const chooser = page.getByRole('dialog', { name: 'Choose disk folder', exact: true });
  await expect(chooser).toBeVisible({ timeout: 1500 });
  await expect(chooser.getByRole('navigation', { name: 'Folder places', exact: true }).getByRole('button', { name: 'Home', exact: true })).toBeVisible();
  await expect(chooser.getByRole('button', { name: 'Use this folder', exact: true })).toBeVisible();
  await chooser.getByRole('button', { name: 'Cancel', exact: true }).click();
});

const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
async function browseHomeFolder(page, name) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const chooser = page.getByRole('dialog', { name: 'Choose disk folder', exact: true });
  await chooser.getByRole('navigation', { name: 'Folder places', exact: true }).getByRole('button', { name: 'Home', exact: true }).click();
  await chooser.getByRole('button', { name: `Open folder ${name}`, exact: true }).click();
  await chooser.getByRole('button', { name: 'Open folder Outing', exact: true }).click();
  await chooser.getByRole('button', { name: 'Parent folder', exact: true }).click();
  await chooser.getByRole('button', { name: 'Open folder Outing', exact: true }).click();
  await chooser.getByRole('button', { name: 'Use this folder', exact: true }).click();
  await expect(chooser).toHaveCount(0);
}
async function removeOwnedFolder(request, directory) {
  const roots = await (await request.get('/api/folders')).json();
  const root = roots.find(item => item.path === directory);
  if (root) {
    const rows = await (await request.get('/api/images')).json();
    for (const row of rows.filter(item => item.source?.folder_id === root.id)) {
      expect((await request.delete(`/api/images/${row.id}`, { timeout: 120000 })).status()).toBe(204);
    }
  }
}

test('adding selected photos never reloads unrelated or failed folder previews', async ({ page, request }) => {
  const name = `000-RawStudio-picker-${randomUUID()}`;
  const base = path.join(os.homedir(), name), directory = path.join(base, 'Outing');
  let release; const thumbnails = [];
  try {
    await fs.mkdir(directory, { recursive: true });
    for (const filename of ['a.png', 'b.png', 'c.png']) await fs.writeFile(path.join(directory, filename), tiny);
    await fs.writeFile(path.join(directory, 'bad.png'), 'deliberately invalid image');
    page.on('request', req => { const url = new URL(req.url()); if (/\/api\/folders\/[^/]+\/thumbnail$/.test(url.pathname)) thumbnails.push(url); });
    await browseHomeFolder(page, name);
    const grid = page.locator('.folder-browser .library-grid');
    for (const filename of ['a.png', 'b.png', 'c.png']) await expect.poll(() => grid.getByRole('button', { name: filename, exact: true }).locator('img').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const retry = grid.getByRole('button', { name: 'Retry thumbnail for bad.png', exact: true });
    await expect(retry).toBeVisible();
    const unrelated = grid.getByRole('button', { name: 'c.png', exact: true }).locator('img');
    const before = await unrelated.getAttribute('src');
    let entered; const second = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/folders/*/open', async route => {
      if (route.request().postDataJSON().path === 'b.png') { entered(); await gate; }
      await route.continue();
    });
    await grid.getByRole('button', { name: 'a.png', exact: true }).click();
    await grid.getByRole('button', { name: 'b.png', exact: true }).click({ modifiers: ['Control'] });
    await page.getByRole('button', { name: 'Add selected', exact: true }).click();
    await second;
    await expect(unrelated).toHaveAttribute('src', before);
    await expect(retry).toBeVisible();
    release();
    await expect(page.getByRole('region', { name: 'Adding folder photographs', exact: true })).toContainText('Adding complete');
    await expect(unrelated).toHaveAttribute('src', before);
    // Opening Browse folders can first show a previously registered root. Count
    // every request for this root, not same-named files from that prior root.
    const target = new URL(before, page.url()).pathname;
    const ownRequests = thumbnails.filter(url => url.pathname === target);
    expect(ownRequests.filter(url => url.searchParams.get('path') === 'c.png')).toHaveLength(1);
    expect(ownRequests.filter(url => url.searchParams.get('path') === 'bad.png')).toHaveLength(1);
  } finally {
    release?.(); await page.unrouteAll({ behavior: 'wait' }); await page.goto('about:blank');
    await removeOwnedFolder(request, directory); await fs.rm(base, { recursive: true, force: true });
  }
});

test('cancelling a folder addition finishes one file, skips the rest and does not activate after navigation', async ({ page, request }) => {
  const name = `000-RawStudio-picker-${randomUUID()}`;
  const base = path.join(os.homedir(), name), directory = path.join(base, 'Outing');
  let release;
  const requests = [];
  try {
    await fs.mkdir(directory, { recursive: true });
    for (const filename of ['a.png', 'b.png', 'c.png']) await fs.writeFile(path.join(directory, filename), tiny);
    await browseHomeFolder(page, name);
    await page.getByRole('button', { name: 'Select page', exact: true }).click();
    let entered; const started = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/folders/*/open', async route => {
      requests.push(route.request().postDataJSON().path);
      const response = await route.fetch(); entered(); await gate; await route.fulfill({ response });
    });
    await page.getByRole('button', { name: 'Add selected', exact: true }).click();
    await started;
    await page.getByRole('button', { name: 'Catalog', exact: true }).click();
    const batch = page.getByRole('region', { name: 'Adding folder photographs', exact: true });
    await batch.getByRole('button', { name: 'Cancel adding', exact: true }).click();
    await expect(batch).toContainText('Stopping after the current photograph finishes.');
    release();
    await expect(batch.getByRole('status')).toContainText('Adding cancelled');
    await expect(batch.getByRole('status')).toContainText('1 completed · 0 failed · 2 skipped');
    expect(requests).toEqual(['a.png']);
    await expect(page.getByRole('button', { name: 'Catalog', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const root = (await (await request.get('/api/folders')).json()).find(item => item.path === directory);
    const added = (await (await request.get('/api/images')).json()).filter(row => row.source?.folder_id === root.id);
    expect(added.map(row => row.filename)).toEqual(['a.png']);
    for (const filename of ['a.png', 'b.png', 'c.png']) expect(await fs.readFile(path.join(directory, filename))).toEqual(tiny);
  } finally {
    release?.(); await page.unrouteAll({ behavior: 'wait' }); await page.goto('about:blank');
    await removeOwnedFolder(request, directory); await fs.rm(base, { recursive: true, force: true });
  }
});

test('a failed source is reported without losing successful additions or silently adding it to Develop', async ({ page, request }) => {
  const name = `000-RawStudio-picker-${randomUUID()}`;
  const base = path.join(os.homedir(), name), directory = path.join(base, 'Outing');
  try {
    await fs.mkdir(directory, { recursive: true });
    for (const filename of ['a.png', 'b.png', 'c.png']) await fs.writeFile(path.join(directory, filename), tiny);
    await browseHomeFolder(page, name);
    await page.getByRole('button', { name: 'Select page', exact: true }).click();
    // Simulate a source disappearing after selection; no fabricated API result.
    await fs.unlink(path.join(directory, 'b.png'));
    await page.getByRole('button', { name: 'Add selected', exact: true }).click();
    const batch = page.getByRole('region', { name: 'Adding folder photographs', exact: true });
    await expect(batch.getByRole('status')).toContainText('Adding complete');
    await expect(batch.getByRole('status')).toContainText('2 completed · 1 failed · 0 skipped');
    await batch.locator('summary').click(); await expect(batch).toContainText('b.png');
    await batch.getByRole('button', { name: 'Develop added photos', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.png');
    const strip = page.getByTestId('image-list');
    await expect(strip.locator('.film-card')).toHaveCount(2);
    await expect(strip.getByRole('button', { name: 'b.png', exact: true })).toHaveCount(0);
    expect(await fs.readFile(path.join(directory, 'a.png'))).toEqual(tiny);
    expect(await fs.readFile(path.join(directory, 'c.png'))).toEqual(tiny);
  } finally {
    await page.goto('about:blank'); await removeOwnedFolder(request, directory);
    await fs.rm(base, { recursive: true, force: true });
  }
});

for (const width of [1440, 390]) {
  test(`browse without paths, preview without indexing and add a selected Develop set at ${width}px`, async ({ page, request }) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 844 });
    // Real directories on the companion-service host; never mocked picker results.
    const name = `000-RawStudio-picker-${randomUUID()}`;
    const base = path.join(os.homedir(), name), directory = path.join(base, 'Outing');
    const opens = [];
    try {
      await fs.mkdir(directory, { recursive: true });
      for (const filename of ['a.png', 'b.png', 'c.png']) await fs.writeFile(path.join(directory, filename), tiny);
      page.on('request', req => { if (/\/api\/folders\/[^/]+\/open$/.test(new URL(req.url()).pathname)) opens.push(req.postDataJSON().path); });
      await browseHomeFolder(page, name);
      const root = (await (await request.get('/api/folders')).json()).find(item => item.path === directory);
      expect(root).toBeTruthy();
      const grid = page.locator('.folder-browser .library-grid');
      await expect(grid.locator('.library-card')).toHaveCount(3);
      for (const filename of ['a.png', 'b.png', 'c.png']) {
        await expect.poll(() => grid.getByRole('button', { name: filename, exact: true }).locator('img').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
      }
      expect(opens).toEqual([]);
      expect((await (await request.get('/api/images')).json()).filter(row => row.source?.folder_id === root.id)).toHaveLength(0);
      await grid.getByRole('button', { name: 'a.png', exact: true }).click();
      await grid.getByRole('button', { name: 'c.png', exact: true }).click({ modifiers: ['Control'] });
      await expect(page.getByLabel('Selected folder photographs', { exact: true })).toHaveText('2 selected');
      await page.getByRole('button', { name: 'Add selected', exact: true }).click();
      const batch = page.getByRole('region', { name: 'Adding folder photographs', exact: true });
      await expect(batch.getByRole('status')).toContainText('Adding complete');
      await expect(batch.getByRole('status')).toContainText('2 completed · 0 failed · 0 skipped');
      await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(opens).toEqual(['a.png', 'c.png']);
      const added = (await (await request.get('/api/images')).json()).filter(row => row.source?.folder_id === root.id);
      expect(added.map(row => row.filename).sort()).toEqual(['a.png', 'c.png']);
      await batch.getByRole('button', { name: 'Develop added photos', exact: true }).click();
      const preview = page.getByTestId('photo-preview');
      await expect(preview).toHaveAttribute('alt', 'Edited preview of a.png');
      const strip = page.getByTestId('image-list');
      await expect(strip.locator('.film-card')).toHaveCount(2);
      await expect(strip.getByRole('button', { name: 'a.png', exact: true })).toBeVisible();
      await expect(strip.getByRole('button', { name: 'c.png', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Next photograph', exact: true }).click();
      await expect(preview).toHaveAttribute('alt', 'Edited preview of c.png');
      if (width === 1440) {
        const photoHeight = await preview.evaluate(img => { const r = img.getBoundingClientRect(); return Math.min(r.height, r.width * img.naturalHeight / img.naturalWidth); });
        expect(photoHeight, 'Completed addition details must not crowd the Develop photograph').toBeGreaterThan(400);
      }
      await expect(batch).toHaveCount(0);
      await page.getByRole('button', { name: 'Addition results', exact: true }).click();
      await expect(batch.getByRole('status')).toContainText('2 completed · 0 failed · 0 skipped');
      await batch.getByRole('button', { name: 'Hide addition details', exact: true }).click();
      await expect(preview).toHaveAttribute('alt', 'Edited preview of c.png');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      for (const filename of ['a.png', 'b.png', 'c.png']) expect(await fs.readFile(path.join(directory, filename))).toEqual(tiny);
    } finally {
      await page.goto('about:blank');
      await removeOwnedFolder(request, directory);
      await fs.rm(base, { recursive: true, force: true });
    }
  });
}
