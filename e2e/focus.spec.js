import { test, expect } from '@playwright/test';
import { openMerge } from './ui.js';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
// Local production service storage: set this when RAW_STUDIO_URL uses a custom data directory.
const storage = process.env.RAW_STUDIO_TEST_DATA_DIR || root + '.local-data/browser-tests';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// Explicitly synthetic focus bracket, NOT a camera fixture. Same scene/exposure:
// one sharp region per source, Gaussian defocus elsewhere (never an exposure bracket).
function focusPng(index, width = 256, height = 192, count = 2, seed = 83) {
  return execFileSync(python, ['-c', `import sys, numpy as np, cv2
from PIL import Image
index,w,h,count,seed=map(int,sys.argv[1:])
rng=np.random.default_rng(seed)
y,x=np.indices((h,w))
a=(.4+.18*np.sin(x*1.1)*np.cos(y*.9)+.1*rng.random((h,w))).astype(np.float32)
a[:12]=.45; a[-12:]=.45; a[:,:12]=.45; a[:,-12:]=.45
blur=cv2.GaussianBlur(a,(0,0),2.5)
mask=(x>=index*w/count)&(x<(index+1)*w/count)
frame=np.where(mask,a,blur)
rgb=np.stack([frame,frame*.9,frame*.8],axis=-1)
srgb=np.where(rgb<=.0031308,rgb*12.92,1.055*rgb**(1/2.4)-.055)
Image.fromarray(np.round(srgb*255).astype('uint8')).save(sys.stdout.buffer,format='PNG')`, String(index), String(width), String(height), String(count), String(seed)], { maxBuffer: 32 * 1024 * 1024 });
}
async function importBracket(page, request, buffers, owned) {
  const stamp = `synthetic-focus-${Date.now()}`;
  const names = buffers.map((_, i) => `${stamp}-${i}.png`);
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
  await openMerge(page, 'Focus stack', originals);
  const dialog = page.getByRole('dialog', { name: 'Focus stack', exact: true });
  for (const row of originals) await dialog.getByRole('checkbox', { name: row.filename, exact: true }).check();
  await dialog.getByLabel('Reference frame', { exact: true }).selectOption(originals[0].id);
  await dialog.getByLabel('Align frames', { exact: true }).setChecked(align);
  return dialog;
}
async function start(page, dialog) {
  const pending = page.waitForResponse(r => r.url().endsWith('/api/focus/jobs') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Stack focus', exact: true }).click();
  const response = await pending; expect(response.status()).toBe(202); return response.json();
}
async function clean(request, owned, jobId) {
  if (jobId) {
    await request.post(`/api/focus/jobs/${jobId}/cancel`);
    await expect.poll(async () => {
      const job = await (await request.get(`/api/focus/jobs/${jobId}`)).json();
      if (job.result_id) owned.add(job.result_id);
      return ['succeeded', 'failed', 'cancelled'].includes(job.status);
    }, { timeout: 60_000 }).toBe(true);
  }
  for (const id of [...owned].reverse()) expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);
}

test('synthetic focus bracket: production UI merge, edits, reload, TIFF/JPEG downloads, unchanged originals', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const owned = new Set(); let jobId;
  const buffers = [focusPng(0), focusPng(1)];
  await page.goto('/');
  try {
    const originals = await importBracket(page, request, buffers, owned);
    const beforeHashes = await Promise.all(originals.map(r => fs.readFile(`${storage}/${r.id}/original`).then(hash)));
    expect(beforeHashes).toEqual(buffers.map(hash));
    // Pending source edits must be saved, but never baked into the stack.
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.5');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    const beforeRecords = await (await request.get('/api/images')).json();
    const dialog = await choose(page, originals);
    expect(await dialog.getByRole('spinbutton').count()).toBe(0);
    await expect(dialog.getByText('2 of 12 frames selected')).toBeVisible();
    const job = await start(page, dialog); jobId = job.id;
    await expect(dialog.getByRole('status')).toHaveText('Focus stack complete. Result selected for editing.', { timeout: 60_000 });
    const completed = await (await request.get(`/api/focus/jobs/${job.id}`)).json();
    expect(completed.status).toBe('succeeded'); owned.add(completed.result_id);
    const result = (await (await request.get('/api/images')).json()).find(r => r.id === completed.result_id);
    expect(result.kind).toBe('focus'); expect(result.is_raw).toBe(false);
    expect(result.filename).toMatch(/\.focus\.tif$/);
    expect(result.adjustments.tone_mapping).toBe('none');
    expect([result.width, result.height]).toEqual([256, 192]);
    expect(result.focus.image_ids).toEqual(originals.map(r => r.id));
    expect(result.focus.reference_id).toBe(originals[0].id);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText('FOCUS · 256 × 192 px', { exact: true })).toBeVisible();
    await expect(page.getByTestId('image-list')).toBeVisible();
    await expect(page.getByLabel('Tone mapping', { exact: true })).toHaveCount(0);
    const preview = page.getByTestId('photo-preview');
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${result.filename}`);
    const previous = await preview.getAttribute('src');
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await expect.poll(async () => (await (await request.get('/api/images')).json()).find(r => r.id === result.id).adjustments.exposure).toBe(1);
    await expect.poll(() => preview.getAttribute('src')).not.toBe(previous);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(page.getByText('BEFORE · FOCUS MASTER', { exact: true })).toBeVisible();
    await page.reload();
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${result.filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1');
    const pendingMaster = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download focus master', exact: true }).click();
    const master = await pendingMaster; expect(await master.failure()).toBeNull();
    const inspection = JSON.parse(execFileSync(python, ['-c', 'import sys,json,numpy as np,tifffile; a=tifffile.imread(sys.argv[1]); print(json.dumps({"shape":list(a.shape),"dtype":str(a.dtype),"min":float(a.min()),"max":float(a.max()),"finite":bool(np.isfinite(a).all())}))', await master.path()], { encoding: 'utf8' }));
    expect(inspection.shape).toEqual([192, 256, 3]); expect(inspection.dtype).toBe('float32');
    expect(inspection.finite).toBe(true); expect(inspection.min).toBeGreaterThan(0); expect(inspection.max).toBeLessThan(1);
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

test('real focus cancellation remains available after reload before any library request', async ({ page, request }) => {
  test.setTimeout(180_000);
  const owned = new Set(); let jobId;
  await page.goto('/');
  try {
    const buffers = Array.from({ length: 8 }, (_, i) => focusPng(i, 1536, 1024, 8));
    const originals = await importBracket(page, request, buffers, owned);
    const dialog = await choose(page, originals);
    const job = await start(page, dialog); jobId = job.id;
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
    // Assert the actual startup request order; no routes or API responses are mocked.
    const requests = [];
    page.on('request', req => { if (/\/api\/(focus\/jobs|images)/.test(req.url())) requests.push(req.url()); });
    await page.reload();
    const resumed = page.getByRole('dialog', { name: 'Focus stack', exact: true });
    await expect(resumed.getByRole('progressbar', { name: 'Focus stack progress' })).toBeVisible();
    expect(requests[0]).toContain(`/api/focus/jobs/${job.id}`);
    await resumed.getByRole('button', { name: 'Cancel focus stack', exact: true }).click();
    await expect(resumed.getByRole('status')).toHaveText('Focus stack cancelled. Originals are unchanged.', { timeout: 60_000 });
    await resumed.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    expect((await (await request.get(`/api/focus/jobs/${job.id}`)).json()).status).toBe('cancelled');
    expect(await page.evaluate(() => sessionStorage.getItem('raw-studio.focus-job'))).toBeNull();
    expect((await (await request.get('/api/images')).json()).filter(r => owned.has(r.id))).toHaveLength(8);
  } finally { await clean(request, owned, jobId); }
});

test('real focus alignment failure is honest and restores the visible library', async ({ page, request }) => {
  test.setTimeout(120_000);
  const owned = new Set(); let jobId;
  await page.goto('/');
  try {
    // A flat frame cannot establish registration confidence against a textured image.
    const flat = execFileSync(python, ['-c', 'import sys; from PIL import Image; Image.new("RGB",(256,192),(120,120,120)).save(sys.stdout.buffer,format="PNG")']);
    const originals = await importBracket(page, request, [focusPng(0), flat], owned);
    const dialog = await choose(page, originals, true);
    const job = await start(page, dialog); jobId = job.id;
    await expect(dialog.getByRole('status')).toHaveText('Focus stack failed. Originals are unchanged.', { timeout: 60_000 });
    await expect(dialog.getByRole('alert')).toContainText(/align|confidence|texture|overlap/i);
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeEnabled();
    expect((await (await request.get(`/api/focus/jobs/${job.id}`)).json()).result_id).toBeNull();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('image-list')).toBeVisible();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  } finally { await clean(request, owned, jobId); }
});
