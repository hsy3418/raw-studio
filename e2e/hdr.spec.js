import { test, expect } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
function chunk(type, bytes) {
  const data = Buffer.concat([Buffer.from(type), bytes]);
  let crc = 0xffffffff;
  for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, data, checksum]);
}
// Explicitly synthetic scene-linear radiance chart, encoded as bracketed sRGB PNGs.
// This checks pipeline behavior, not real CR2 capture/merge quality.
function bracketPng(ev) {
  const width = 128, height = 96, ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const radiance = 0.015 + 3.5 * x / (width - 1) * (0.7 + 0.3 * y / (height - 1));
    for (let c = 0; c < 3; c++) {
      const linear = Math.min(1, radiance * (1 - 0.12 * c) * 2 ** ev);
      const srgb = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
      rows[y * (1 + width * 3) + 1 + x * 3 + c] = Math.round(srgb * 255);
    }
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test('synthetic brackets merge through the UI into a persistent editable float32 HDR master', async ({ page, request }) => {
  test.setTimeout(120_000);
  const stamp = `synthetic-hdr-${Date.now()}`;
  const evs = [-2, 0, 2];
  const names = evs.map((ev, i) => `${stamp}-${i}.png`);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const owned = new Set();
  let result;
  await page.goto('/');
  try {
    await page.locator('input[type=file]').setInputFiles(names.map((name, i) => ({ name, mimeType: 'image/png', buffer: bracketPng(evs[i]) })));
    await expect.poll(async () => {
      const records = await (await request.get('/api/images')).json();
      const originals = records.filter(r => names.includes(r.filename));
      originals.forEach(r => owned.add(r.id));
      return originals.length;
    }).toBe(3);
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const originals = (await (await request.get('/api/images')).json()).filter(r => owned.has(r.id));
    await expect(page.getByRole('button', { name: 'HDR merge', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'HDR merge', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (const name of names) await dialog.getByRole('checkbox', { name, exact: true }).check();
    const merge = dialog.getByRole('button', { name: 'Merge HDR', exact: true });
    await expect(merge).toBeDisabled(); // PNGs lack exposure metadata; no guessed brackets.
    for (let i = 0; i < names.length; i++) await dialog.getByLabel(`Exposure EV for ${names[i]}`, { exact: true }).fill(String(evs[i]));
    const reference = originals.find(r => r.filename === names[1]);
    await dialog.getByLabel('Reference frame', { exact: true }).selectOption(reference.id);
    await dialog.getByLabel('Align frames', { exact: true }).uncheck();
    await dialog.getByLabel('Deghost', { exact: true }).selectOption('off');
    const jobResponse = page.waitForResponse(r => r.url().endsWith('/api/hdr/jobs') && r.request().method() === 'POST');
    await merge.click();
    const response = await jobResponse; expect(response.status()).toBe(202);
    const job = await response.json();
    await expect.poll(async () => {
      const status = await (await request.get(`/api/hdr/jobs/${job.id}`)).json();
      if (status.status === 'failed') throw new Error(status.error);
      if (status.result_id) owned.add(status.result_id);
      return status.status;
    }, { timeout: 60_000 }).toBe('succeeded');
    const completed = await (await request.get(`/api/hdr/jobs/${job.id}`)).json();
    result = (await (await request.get('/api/images')).json()).find(r => r.id === completed.result_id);
    expect(result.kind).toBe('hdr');
    expect(result.adjustments.tone_mapping).toBe('reinhard');
    expect([result.width, result.height]).toEqual([128, 96]);
    await expect(dialog.getByRole('status')).toHaveText('HDR merge complete. Result selected for editing.');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const whitePoint = page.getByRole('spinbutton', { name: 'HDR white point', exact: true });
    await expect(whitePoint).toBeVisible({ timeout: 10_000 });
    const preview = page.getByTestId('photo-preview');
    const oldPreview = await preview.getAttribute('src');
    await whitePoint.fill('2');
    await whitePoint.press('Enter');
    await expect.poll(async () => (await (await request.get('/api/images')).json()).find(r => r.id === result.id).adjustments.hdr_white_point).toBe(2);
    await expect.poll(() => preview.getAttribute('src')).not.toBe(oldPreview);
    await page.reload();
    await expect(page.getByRole('spinbutton', { name: 'HDR white point', exact: true })).toHaveValue('2');
    const masterDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download HDR master', exact: true }).click();
    const master = await masterDownload;
    expect(await master.failure()).toBeNull();
    const masterPath = await master.path();
    const inspection = JSON.parse(execFileSync(root + '.venv/bin/python', ['-c', 'import sys,json,numpy as np,tifffile; a=tifffile.imread(sys.argv[1]); print(json.dumps({"shape":list(a.shape),"dtype":str(a.dtype),"max":float(a.max()),"finite":bool(np.isfinite(a).all())}))', masterPath], { encoding: 'utf8' }));
    expect(inspection.shape).toEqual([96, 128, 3]);
    expect(inspection.dtype).toBe('float32'); expect(inspection.finite).toBe(true);
    expect(inspection.max).toBeGreaterThan(2); // Not an 8-bit fused image disguised as HDR.
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const jpgDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download image', exact: true }).click();
    const jpg = await jpgDownload; expect(await jpg.failure()).toBeNull();
    const bytes = await fs.readFile(await jpg.path());
    const dimensions = await page.evaluate(async data => { const img = new Image(); img.src = data; await img.decode(); return [img.naturalWidth, img.naturalHeight]; }, `data:image/jpeg;base64,${bytes.toString('base64')}`);
    expect(dimensions).toEqual([128, 96]);
    const after = await (await request.get('/api/images')).json();
    for (const original of originals) expect(after.find(r => r.id === original.id).adjustments).toEqual(original.adjustments);
    expect(errors).toEqual([]);
  } finally {
    for (const id of [...owned].reverse()) await request.delete(`/api/images/${id}`);
  }
});
