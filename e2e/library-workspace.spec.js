import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test.use({ actionTimeout: 10_000 });
const root = fileURLToPath(new URL('..', import.meta.url));
// Real HTTP imports of synthetic PNGs: not real-camera or Mac performance evidence.
function fixture() {
  return execFileSync(root + '.venv/bin/python', ['-c', 'from PIL import Image; import sys; im=Image.new("RGB",(96,64),(65,95,125)); im.save(sys.stdout.buffer,format="PNG")']);
}
async function importFixture(request, name, bytes) {
  const response = await request.post('/api/images', { multipart: { file: { name, mimeType: 'image/png', buffer: bytes } } });
  expect(response.status()).toBe(201);
  return response.json();
}
const library = page => page.getByRole('region', { name: 'Photo library', exact: true });
const card = (page, name) => library(page).getByRole('button').filter({ hasText: name });
async function imageLoaded(locator) {
  await expect.poll(() => locator.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
}

test('library auto-thumbnails, bounded pages, saved edits and navigation survive reload', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const records = [], errors = [], thumbnailIds = new Set();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { const match = new URL(req.url()).pathname.match(/\/images\/([^/]+)\/thumbnail$/); if (match) thumbnailIds.add(match[1]); });
  const bytes = fixture(), prefix = `library-${Date.now()}`;
  try {
    for (let i = 0; i < 55; i++) records.push(await importFixture(request, `${prefix}-${String(i).padStart(3,'0')}.png`, bytes));
    await page.goto('/');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(library(page)).toBeVisible();
    const first = card(page, records.at(-1).filename);
    await imageLoaded(first.locator('img'));
    const firstPageImages = await library(page).locator('img').count();
    expect(firstPageImages).toBeLessThanOrEqual(48);
    await page.getByLabel('Thumbnail size', { exact: true }).selectOption({ label: 'Large' });
    const grid = library(page).locator('.library-grid');
    await grid.evaluate(element => { element.scrollTop = 400; });
    await expect.poll(() => grid.evaluate(element => element.scrollTop)).toBe(400);
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect.poll(() => grid.evaluate(element => element.scrollTop)).toBe(400);
    await page.reload();
    await expect.poll(() => grid.evaluate(element => element.scrollTop)).toBe(400);
    await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    const target = records[0];
    const targetCard = card(page, target.filename);
    await expect(targetCard).toBeVisible();
    await imageLoaded(targetCard.locator('img'));
    const oldThumbnail = await (await request.get(`/api/images/${target.id}/thumbnail`)).body();
    await page.getByLabel('Thumbnail size', { exact: true }).selectOption({ label: 'Large' });
    await targetCard.click();
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const exposure = page.getByRole('slider', { name: 'Exposure', exact: true });
    await exposure.fill('1');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await expect.poll(async () => {
      const data = await (await request.get('/api/images')).json();
      return data.find(r => r.id === target.id).adjustments.exposure;
    }).toBe(1);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(targetCard).toBeVisible();
    await imageLoaded(targetCard.locator('img'));
    const editedThumbnail = await (await request.get(`/api/images/${target.id}/thumbnail`)).body();
    expect(editedThumbnail.equals(oldThumbnail)).toBe(false);
    const sizeValue = await page.getByLabel('Thumbnail size', { exact: true }).inputValue();
    await page.reload();
    await expect(library(page)).toBeVisible();
    await expect(targetCard).toBeVisible();
    await expect(page.getByLabel('Thumbnail size', { exact: true })).toHaveValue(sizeValue);
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(exposure).toHaveValue('1');
    expect(errors).toEqual([]);
    await testInfo.attach('library-fixture-observations', { body: JSON.stringify({ importedSyntheticImages: records.length, firstPageImageElements: firstPageImages, uniqueThumbnailRequests: thumbnailIds.size }), contentType: 'application/json' });
  } finally {
    for (const record of records) expect((await request.delete(`/api/images/${record.id}`)).status()).toBe(204);
  }
});

test('large synthetic catalog keeps grid DOM and thumbnail traffic bounded', async ({ page, request }, testInfo) => {
  test.skip(!!process.env.RAW_STUDIO_URL, 'Local isolated fixture-directory benchmark only');
  test.setTimeout(120_000);
  const source = await importFixture(request, `benchmark-library-source-${Date.now()}.png`, fixture());
  let ids = [];
  const python = root + '.venv/bin/python';
  try {
    ids = JSON.parse(execFileSync(python, ['-c', `
import json, os, sys
from pathlib import Path
from uuid import uuid4
from raw_studio.storage import save_record
root=Path(sys.argv[1])/'.local-data/browser-tests'
source=root/sys.argv[2]
base=json.loads((source/'metadata.json').read_text())
ids=[]
for i in range(2000):
    identity=str(uuid4()); folder=root/identity; folder.mkdir()
    record=dict(base,id=identity,filename=f'benchmark-library-{i:04d}.png')
    for name in ('original','preview.npy'): os.link(source/name,folder/name)
    save_record(folder,record); ids.append(identity)
print(json.dumps(ids))
`, root, source.id], { cwd: root, maxBuffer: 1024 * 1024 }).toString());
    expect(ids).toHaveLength(2000);
    const thumbnailRequests = new Set(); let rawThumbnailRequests = 0;
    page.on('request', req => { const match = new URL(req.url()).pathname.match(/\/images\/([^/]+)\/thumbnail$/); if (match) { thumbnailRequests.add(match[1]); rawThumbnailRequests++; } });
    await page.addInitScript(() => localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library' })));
    const started = performance.now();
    await page.goto('/');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(library(page)).toBeVisible();
    await imageLoaded(library(page).locator('img').first());
    const usableMs = performance.now() - started;
    const images = await library(page).locator('img').count();
    expect(images).toBeLessThanOrEqual(48);
    // Give unintended eager requests time to surface; no timing-based pass criterion.
    await page.waitForTimeout(500);
    expect(thumbnailRequests.size).toBeLessThanOrEqual(48);
    expect(rawThumbnailRequests).toBeLessThanOrEqual(48);
    const observed = { syntheticClones: ids.length, gridImageElements: images, uniqueThumbnailRequests: thumbnailRequests.size, rawThumbnailRequests, navigationToFirstThumbnailMs: Math.round(usableMs), platform: 'Linux headless Chromium; not a Mac/RAW benchmark' };
    console.log('LIBRARY_BENCHMARK', JSON.stringify(observed));
    await testInfo.attach('large-library-benchmark', { body: JSON.stringify(observed, null, 2), contentType: 'application/json' });
  } finally {
    execFileSync(python, ['-c', `
import json, shutil, sys
from pathlib import Path
from uuid import UUID
root=Path(sys.argv[1])/'.local-data/browser-tests'
for identity in json.loads(sys.argv[2]):
    folder=root/str(UUID(identity))
    record=json.loads((folder/'metadata.json').read_text())
    assert record['filename'].startswith('benchmark-library-')
    shutil.rmtree(folder)
`, root, JSON.stringify(ids)], { cwd: root });
    expect((await request.delete(`/api/images/${source.id}`)).status()).toBe(204);
  }
});

test('library is keyboard usable at a narrow viewport', async ({ page, request }) => {
  const image = await importFixture(request, `library-keyboard-${Date.now()}.png`, fixture());
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    const tile = card(page, image.filename);
    await expect(tile).toBeVisible();
    await imageLoaded(tile.locator('img'));
    await tile.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204); }
});
