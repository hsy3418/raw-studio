import { test, expect } from '@playwright/test';
import { openMerge, selectMergeSources } from './ui.js';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
const storage = process.env.RAW_STUDIO_TEST_DATA_DIR || root + '.local-data/browser-tests';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// Synthetic repeated exposures with independent linear-light noise, not camera photos.
const scene = `y,x=np.indices((h,w)); base=.3+.08*np.sin(x*.45)*np.cos(y*.39)+.12*(x>w//2)
truth=np.stack([base,base*.9,base*.8],axis=-1).astype(np.float32)`;
function noisePng(index, width = 256, height = 192) {
  return execFileSync(python, ['-c', `import sys,numpy as np
from PIL import Image
index,w,h=map(int,sys.argv[1:])
${scene}
a=np.clip(truth+np.random.default_rng(400+index).normal(0,.025,truth.shape),0,1)
srgb=np.where(a<=.0031308,a*12.92,1.055*a**(1/2.4)-.055)
Image.fromarray(np.round(srgb*255).astype('uint8')).save(sys.stdout.buffer,format='PNG')`, String(index), String(width), String(height)], { maxBuffer: 32 * 1024 * 1024 });
}
async function importBurst(page, request, buffers, owned) {
  const names = buffers.map((_, i) => `synthetic-noise-${Date.now()}-${i}.png`);
  await page.locator('input[type=file]').setInputFiles(names.map((name, i) => ({ name, mimeType: 'image/png', buffer: buffers[i] })));
  await expect.poll(async () => {
    const rows = (await (await request.get('/api/images')).json()).filter(r => names.includes(r.filename));
    rows.forEach(r => owned.add(r.id)); return rows.length;
  }, { timeout: 60_000 }).toBe(buffers.length);
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  const rows = await (await request.get('/api/images')).json();
  return names.map(name => rows.find(r => r.filename === name));
}
async function choose(page, originals, align = false) {
  await openMerge(page, 'Noise stack', originals);
  const dialog = page.getByRole('dialog', { name: 'Noise stack', exact: true });
  for (const row of originals) await dialog.getByRole('checkbox', { name: row.filename, exact: true }).check();
  await dialog.getByLabel('Reference frame', { exact: true }).selectOption(originals[0].id);
  await dialog.getByLabel('Align frames', { exact: true }).setChecked(align);
  return dialog;
}
async function start(page, dialog) {
  const pending = page.waitForResponse(r => r.url().endsWith('/api/noise/jobs') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Stack noise', exact: true }).click();
  const response = await pending; expect(response.status()).toBe(202); return response.json();
}
async function clean(request, owned, jobId) {
  if (jobId) {
    await request.post(`/api/noise/jobs/${jobId}/cancel`);
    await expect.poll(async () => {
      const job = await (await request.get(`/api/noise/jobs/${jobId}`)).json();
      if (job.result_id) owned.add(job.result_id);
      return ['succeeded', 'failed', 'cancelled'].includes(job.status);
    }, { timeout: 60_000 }).toBe(true);
  }
  for (const id of [...owned].reverse()) expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);
}

test('synthetic noise burst: production stack reduces error, edits/reloads/exports, originals unchanged', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const owned = new Set(); let jobId;
  const buffers = Array.from({ length: 6 }, (_, i) => noisePng(i));
  await page.goto('/');
  try {
    const originals = await importBurst(page, request, buffers, owned);
    const beforeHashes = await Promise.all(originals.map(r => fs.readFile(`${storage}/${r.id}/original`).then(hash)));
    expect(beforeHashes).toEqual(buffers.map(hash));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.5');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    const beforeRecords = await (await request.get('/api/images')).json();
    const dialog = await choose(page, originals);
    expect(await dialog.getByRole('spinbutton').count()).toBe(0);
    await expect(dialog.getByText('6 of 12 frames selected')).toBeVisible();
    const job = await start(page, dialog); jobId = job.id;
    await expect(dialog.getByRole('status')).toHaveText('Noise stack complete. Result selected for editing.', { timeout: 60_000 });
    const completed = await (await request.get(`/api/noise/jobs/${job.id}`)).json();
    expect(completed.status).toBe('succeeded'); owned.add(completed.result_id);
    const result = (await (await request.get('/api/images')).json()).find(r => r.id === completed.result_id);
    expect(result.kind).toBe('noise'); expect(result.is_raw).toBe(false);
    expect(result.filename).toMatch(/\.noise\.tif$/);
    expect(result.adjustments.tone_mapping).toBe('none');
    expect([result.width, result.height]).toEqual([256, 192]);
    expect(result.noise.image_ids).toEqual(originals.map(r => r.id));
    expect(result.noise.reference_id).toBe(originals[0].id);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText('NOISE · 256 × 192 px', { exact: true })).toBeVisible();
    await expect(page.getByTestId('image-list')).toBeVisible();
    await expect(page.getByLabel('Tone mapping', { exact: true })).toHaveCount(0);
    const preview = page.getByTestId('photo-preview');
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${result.filename}`);
    const previous = await preview.getAttribute('src');
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await expect.poll(async () => (await (await request.get('/api/images')).json()).find(r => r.id === result.id).adjustments.exposure).toBe(1);
    await expect.poll(() => preview.getAttribute('src')).not.toBe(previous);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(page.getByText('BEFORE · NOISE MASTER', { exact: true })).toBeVisible();
    await page.reload();
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${result.filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1');
    const pendingMaster = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download noise master', exact: true }).click();
    const master = await pendingMaster; expect(await master.failure()).toBeNull();
    const inspection = JSON.parse(execFileSync(python, ['-c', `import sys,json,numpy as np,tifffile
from raw_studio.imaging import decode
a=tifffile.imread(sys.argv[1]); h,w=a.shape[:2]
${scene}
reference=decode(__import__('pathlib').Path(sys.argv[2]),False,hdr=True)
mse=float(np.mean((a-truth)**2)); source_mse=float(np.mean((reference-truth)**2))
print(json.dumps({'shape':list(a.shape),'dtype':str(a.dtype),'finite':bool(np.isfinite(a).all()),'mse':mse,'source_mse':source_mse,'ratio':mse/source_mse}))`, await master.path(), `${storage}/${originals[0].id}/original`], { encoding: 'utf8' }));
    expect(inspection.shape).toEqual([192, 256, 3]); expect(inspection.dtype).toBe('float32');
    expect(inspection.finite).toBe(true); expect(inspection.ratio).toBeLessThan(0.6);
    console.log('Synthetic noise master error measurement:', JSON.stringify(inspection));
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const pendingJpg = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download image', exact: true }).click();
    const jpg = await pendingJpg; expect(await jpg.failure()).toBeNull();
    const bytes = await fs.readFile(await jpg.path()); expect([...bytes.subarray(0, 2)]).toEqual([255, 216]);
    const dims = await page.evaluate(async data => { const img = new Image(); img.src = data; await img.decode(); return [img.naturalWidth, img.naturalHeight]; }, `data:image/jpeg;base64,${bytes.toString('base64')}`);
    expect(dims).toEqual([256, 192]);
    const after = await (await request.get('/api/images')).json();
    for (const original of originals) expect(after.find(r => r.id === original.id)).toEqual(beforeRecords.find(r => r.id === original.id));
    expect(await Promise.all(originals.map(r => fs.readFile(`${storage}/${r.id}/original`).then(hash)))).toEqual(beforeHashes);
    expect(errors).toEqual([]);
  } finally { await clean(request, owned, jobId); }
});


test('real noise cancellation survives reload before library requests and excludes other modes', async ({ page, request }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(8_000);
  const owned = new Set(); let jobId;
  await page.goto('/');
  try {
    const buffers = Array.from({ length: 8 }, (_, i) => noisePng(i, 1536, 1024));
    const originals = await importBurst(page, request, buffers, owned);
    const catalogCount = (await (await request.get('/api/images')).json()).length;
    const dialog = await choose(page, originals);
    const job = await start(page, dialog); jobId = job.id;
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Hide progress', exact: true }).click();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Photo library', exact: true })).toBeVisible();
    await expect(page.getByLabel('Thumbnail size', { exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    const photoLibrary = page.getByRole('region', { name: 'Photo library', exact: true });
    await page.getByRole('searchbox', { name: 'Search filenames', exact: true }).fill(originals[0].filename);
    await expect(photoLibrary.locator('.library-card')).toHaveCount(1);
    await page.getByRole('checkbox', { name: 'Originals', exact: true }).check();
    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
    await page.getByRole('checkbox', { name: 'Edited only', exact: true }).check();
    await expect(photoLibrary.locator('.library-card')).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    // Clearing filters restores the whole catalog, not only this test's burst.
    await expect(photoLibrary.locator('.library-card')).toHaveCount(Math.min(48, catalogCount));
    await expect(photoLibrary.getByRole('status')).toContainText(`${catalogCount} of ${catalogCount} photographs`);
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Stack progress', exact: true }).click();
    await expect(dialog.getByRole('progressbar', { name: 'Noise stack progress' })).toBeVisible();
    const requests = [];
    page.on('request', req => { if (/\/api\/(noise\/jobs|images)/.test(req.url())) requests.push(req.url()); });
    await page.reload();
    const resumed = page.getByRole('dialog', { name: 'Noise stack', exact: true });
    await expect(resumed.getByRole('progressbar', { name: 'Noise stack progress' })).toBeVisible();
    expect(requests[0]).toContain(`/api/noise/jobs/${job.id}`);
    await resumed.getByRole('button', { name: 'Cancel noise stack', exact: true }).click();
    await expect(resumed.getByRole('status')).toHaveText('Noise stack cancelled. Originals are unchanged.', { timeout: 60_000 });
    await resumed.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    expect((await (await request.get(`/api/noise/jobs/${job.id}`)).json()).status).toBe('cancelled');
    expect(await page.evaluate(() => sessionStorage.getItem('raw-studio.noise-job'))).toBeNull();
    expect((await (await request.get('/api/images')).json()).filter(r => owned.has(r.id))).toHaveLength(8);
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    await selectMergeSources(page, originals);
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled();
  } finally { await clean(request, owned, jobId); }
});

test('real noise alignment failure is honest and restores library and editing', async ({ page, request }) => {
  test.setTimeout(120_000);
  const owned = new Set(); let jobId;
  await page.goto('/');
  try {
    const flat = execFileSync(python, ['-c', 'import sys; from PIL import Image; Image.new("RGB",(256,192),(155,150,145)).save(sys.stdout.buffer,format="PNG")']);
    const originals = await importBurst(page, request, [noisePng(0), flat], owned);
    const dialog = await choose(page, originals, true);
    const job = await start(page, dialog); jobId = job.id;
    await expect(dialog.getByRole('status')).toHaveText('Noise stack failed. Originals are unchanged.', { timeout: 60_000 });
    await expect(dialog.getByRole('alert')).toContainText(/align|confidence|texture|overlap/i);
    expect((await (await request.get(`/api/noise/jobs/${job.id}`)).json()).result_id).toBeNull();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('image-list')).toBeVisible();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.5');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
  } finally { await clean(request, owned, jobId); }
});
