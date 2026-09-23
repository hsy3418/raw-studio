import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { syntheticPng } from './reuse-helpers.js';
import { exportOriginalHashes as originalHashes, openExport, prepareExport, downloadExport, inspectArtifact, exportProgress, jobStatus, discardViaUI, cleanupExportResources } from './export-ui.js';

test.use({ actionTimeout: 5000 });
async function importPhotographs(page, request, owned) {
  const prefix = `synthetic-export-${randomUUID()}`;
  const names = ['A', 'B', 'C'].map(letter => `${prefix}-${letter}.png`);
  const sizes = [[96, 64], [64, 96], [80, 60]];
  const colors = [[95, 75, 55], [40, 120, 180], [150, 60, 90]];
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await page.getByLabel('Import photographs').setInputFiles(names.map((name, i) => ({ name, mimeType: 'image/png', buffer: syntheticPng(...sizes[i], colors[i]) })));
  let rows;
  await expect.poll(async () => {
    rows = (await (await request.get('/api/images')).json()).filter(r => names.includes(r.filename));
    rows.forEach(row => owned.add(row.id));
    return rows.length;
  }).toBe(3);
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${names[0]}`);
  return { rows: names.map(name => rows.find(row => row.filename === name)), sizes, colors };
}
const photo = (page, row) => page.locator('.library-card').filter({ hasText: row.filename });
const outputName = row => row.filename.replace('.png', '-edited.png');

// Real jobs and decoded attachments; synthetic photographs are not RAW-quality evidence.
test('Develop A then Library B/C exports only B/C pixels and keeps hidden/empty selections disabled', async ({ page, request }) => {
  const images = new Set(), jobs = new Set(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let releaseSave;
  const saving = new Promise(resolve => { releaseSave = resolve; });
  try {
    const { rows: [a, b, c], sizes, colors } = await importPhotographs(page, request, images);
    const hashes = await originalHashes([...images]);
    await page.route('**/api/images/*/adjustments', async route => { await saving; await route.continue(); });
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await photo(page, b).click();
    await photo(page, c).click({ modifiers: ['Control'] });
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    // Browsing must leave A's live draft alone, including a pending autosave.
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${a.filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1');
    await expect(page.getByTestId('save-status')).not.toHaveText('Saved locally');
    releaseSave();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.reload();
    // Workspace navigation retains the set; reload retains only primary C.
    await expect(photo(page, c)).toHaveAttribute('aria-pressed', 'true');
    for (const row of [a, b]) await expect(photo(page, row)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.library-card[aria-pressed="true"]')).toHaveCount(1);
    // Export order follows the query, not click order. Make B/C's expected
    // archive order explicit rather than assuming the default newest-first sort.
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
    await photo(page, b).click();
    await photo(page, c).click({ modifiers: ['Control'] });
    for (const row of [b, c]) await expect(photo(page, row)).toHaveAttribute('aria-pressed', 'true');
    const dialog = await openExport(page);
    await expect(dialog).toContainText(b.filename); await expect(dialog).toContainText(c.filename);
    await expect(dialog).not.toContainText(a.filename);
    const { job, body } = await prepareExport(page, dialog, jobs);
    expect(body.items.map(item => item.image_id)).toEqual([b.id, c.id]);
    const artifact = await inspectArtifact(await downloadExport(page, 'Download ZIP'));
    expect(Object.keys(artifact.images)).toEqual([outputName(b), outputName(c)]);
    for (const [i, row] of [[1, b], [2, c]]) {
      expect(artifact.images[outputName(row)].size).toEqual(sizes[i]);
      expect(artifact.images[outputName(row)].pixel).toEqual(colors[i]);
    }
    expect((await jobStatus(request, job.id)).items.map(item => item.image_id)).toEqual([b.id, c.id]);
    await exportProgress(page).getByRole('button', { name: 'Hide progress', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill('no-such-export-fixture');
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    // Hidden targets must not resurrect when the query is cleared.
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await photo(page, b).click();
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${b.filename}`);
    await discardViaUI(page, await jobStatus(request, job.id));
    const single = await openExport(page);
    const second = await prepareExport(page, single, jobs);
    expect(second.body.items.map(item => item.image_id)).toEqual([b.id]);
    const download = await downloadExport(page);
    expect(download.suggestedFilename()).toBe(outputName(b));
    const image = await inspectArtifact(download);
    expect(image.size).toEqual(sizes[1]); expect(image.pixel).toEqual(colors[1]);
    expect(await originalHashes([...images])).toEqual(hashes);
    expect(errors).toEqual([]);
  } finally {
    releaseSave();
    await cleanupExportResources(page, request, { images, jobs });
  }
});

// Only autosave fails artificially; both export requests, jobs and downloads are real.
test('failed save exports explicit current versus saved snapshots without clearing persistence failure', async ({ page, request }) => {
  const images = new Set(), jobs = new Set();
  try {
    const { rows: [a, b], colors } = await importPhotographs(page, request, images);
    const hashes = await originalHashes([...images]);
    await page.route('**/api/images/*/adjustments', route => route.fulfill({ status: 503, json: { detail: 'Injected save failure' } }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    expect((await (await request.get(`/api/images/${a.id}`)).json()).adjustments.exposure).toBe(0);
    let retainedJob = null;
    for (const edits of ['saved', 'current']) {
      if (retainedJob) await discardViaUI(page, retainedJob);
      const dialog = await openExport(page, { edits });
      await expect(dialog).toContainText(a.filename);
      // Native dialog makes background inert, without simulated JS clicks.
      await expect(page.getByRole('button', { name: 'Library', exact: true }).click({ timeout: 300 })).rejects.toThrow();
      const { job, body } = await prepareExport(page, dialog, jobs);
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ image_id: a.id, edit_source: edits, adjustments: { exposure: edits === 'current' ? 1 : 0 } });
      const download = await downloadExport(page);
      expect(download.suggestedFilename()).toBe(outputName(a));
      const image = await inspectArtifact(download);
      expect(image.size).toEqual([96, 64]);
      if (edits === 'saved') expect(image.pixel).toEqual(colors[0]);
      else image.pixel.forEach((value, i) => expect(value).toBeGreaterThan(colors[0][i]));
      retainedJob = await jobStatus(request, job.id);
      expect(retainedJob.items[0]).toMatchObject({ image_id: a.id, edit_source: edits, status: 'succeeded' });
      await exportProgress(page).getByRole('button', { name: 'Hide progress', exact: true }).click();
      await expect(page.getByTestId('save-status')).toHaveText('Save failed');
      expect((await (await request.get(`/api/images/${a.id}`)).json()).adjustments.exposure).toBe(0);
    }
    await page.unroute('**/api/images/*/adjustments');
    await page.getByRole('button', { name: 'Retry save' }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await photo(page, b).click();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${a.filename}`);
    expect(await originalHashes([...images])).toEqual(hashes);
  } finally { await cleanupExportResources(page, request, { images, jobs }); }
});

test('empty catalog has no export target in either workspace (mocked empty metadata response)', async ({ page }) => {
  await page.route('**/api/images', route => route.fulfill({ json: [] }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
});
