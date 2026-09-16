import { test, expect } from '@playwright/test';
import { openGroup } from './ui.js';
import { deflateSync } from 'node:zlib';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// A deliberately synthetic PNG fixture; never described as a RAW/camera test.
function chunk(type, bytes) {
  const data = Buffer.concat([Buffer.from(type), bytes]);
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, data, checksum]);
}
function gradientPng(width = 96, height = 64) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const data = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * (1 + width * 3) + 1 + x * 3;
    data[i] = Math.round(x / (width - 1) * 220);
    data[i + 1] = Math.round(y / (height - 1) * 200);
    data[i + 2] = 80;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}
const neutral = { exposure: 0, contrast: 0, temperature: 0, tint: 0, saturation: 0, black_point: 0, white_point: 1, gamma: 1, curve: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };

// These tests create their own records and only delete those records.
test('real HTTP import, histogram, persistent edits, full-size export, and cleanup', async ({ request }) => {
  const health = await request.get('/api/health');
  expect(health.ok()).toBeTruthy();
  expect((await health.json()).raw_supported).toBe(true);
  const uploaded = await request.post('/api/images', { multipart: { file: { name: 'synthetic-api-test.png', mimeType: 'image/png', buffer: gradientPng() } } });
  expect(uploaded.status()).toBe(201);
  const image = await uploaded.json();
  try {
    expect(image.width).toBe(96); expect(image.height).toBe(64); expect(image.is_raw).toBe(false);
    const preview = await request.post(`/api/images/${image.id}/preview`, { data: neutral });
    expect(preview.ok()).toBeTruthy();
    const pixels = await preview.json();
    for (const channel of ['red', 'green', 'blue', 'luminance']) {
      expect(pixels.histogram[channel]).toHaveLength(256);
      expect(pixels.histogram[channel].reduce((a,b) => a+b,0)).toBe(pixels.width * pixels.height);
    }
    expect(pixels.image).toMatch(/^data:image\/jpeg;base64,/);
    const edited = { ...neutral, exposure: 1 };
    const save = await request.put(`/api/images/${image.id}/adjustments`, { data: edited });
    expect(save.ok()).toBeTruthy();
    const list = await (await request.get('/api/images')).json();
    expect(list.find(item => item.id === image.id).adjustments.exposure).toBe(1);
    const changed = await (await request.post(`/api/images/${image.id}/preview`, { data: edited })).json();
    expect(changed.image).not.toBe(pixels.image);
    const exported = await request.post(`/api/images/${image.id}/export`, { data: { adjustments: edited, format: 'png', quality: 95 } });
    expect(exported.ok()).toBeTruthy();
    const bytes = await exported.body();
    expect([...bytes.subarray(0,8)]).toEqual([137,80,78,71,13,10,26,10]);
    expect(bytes.readUInt32BE(16)).toBe(96); expect(bytes.readUInt32BE(20)).toBe(64);
    expect(exported.headers()['content-disposition']).toContain('attachment');
  } finally {
    expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204);
  }
});

test('real browser imports, edits, saves across reload, and downloads', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  const name = `synthetic-browser-${Date.now()}.png`;
  const uploadedPromise = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer: gradientPng() });
  const response = await uploadedPromise;
  expect(response.status()).toBe(201);
  const record = await response.json();
  try {
    const preview = page.getByTestId('photo-preview');
    await expect(preview).toBeVisible();
    await expect(page.getByTestId('histogram')).toBeVisible();
    await openGroup(page, 'Curves');
    await expect(page.getByTestId('curve-editor')).toBeVisible();
    await expect.poll(() => preview.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const oldSource = await preview.getAttribute('src');
    const exposure = page.getByRole('slider', { name: 'Exposure', exact: true });
    await exposure.fill('1');
    await expect.poll(async () => {
      const records = await (await request.get('/api/images')).json();
      return records.find(i => i.id === record.id)?.adjustments.exposure;
    }).toBe(1);
    await expect.poll(() => preview.getAttribute('src')).not.toBe(oldSource);
    await page.reload();
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download image', exact: true }).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const path = await download.path();
    expect((await fs.stat(path)).size).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  } finally {
    await request.delete(`/api/images/${record.id}`);
  }
});

test('real Canon CR2 in Chromium: import, curve edit, save, full-size JPEG download', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const sample = fileURLToPath(new URL('../test-data/cr2/single/1P5A4470.CR2', import.meta.url));
  const available = await fs.stat(sample).then(() => true).catch(() => false);
  test.skip(!available, 'User Canon CR2 fixture not present');
  await page.goto('/');
  const importedPromise = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.locator('input[type=file]').setInputFiles(sample);
  const imported = await importedPromise;
  expect(imported.status()).toBe(201);
  const record = await imported.json();
  try {
    expect(record.is_raw).toBe(true);
    expect([record.width, record.height]).toEqual([5796, 3870]);
    const preview = page.getByTestId('photo-preview');
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const before = await preview.getAttribute('src');
    await openGroup(page, 'Curves');
    await page.getByRole('button', { name: 'Add point', exact: true }).click();
    await page.getByRole('spinbutton', { name: 'Point 2 output', exact: true }).fill('0.65');
    await page.getByRole('spinbutton', { name: 'Point 2 output', exact: true }).press('Enter');
    await expect.poll(async () => {
      const records = await (await request.get('/api/images')).json();
      return records.find(i => i.id === record.id)?.adjustments.curve[1]?.y;
    }).toBe(0.65);
    await expect.poll(() => preview.getAttribute('src')).not.toBe(before);
    await page.screenshot({ path: testInfo.outputPath('real-cr2-editor.png'), fullPage: true });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Download image', exact: true }).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const bytes = await fs.readFile(await download.path());
    expect([...bytes.subarray(0, 2)]).toEqual([255, 216]);
    const dimensions = await page.evaluate(async data => {
      const image = new Image(); image.src = data; await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, `data:image/jpeg;base64,${bytes.toString('base64')}`);
    expect(dimensions).toEqual([record.width, record.height]);
  } finally {
    await request.delete(`/api/images/${record.id}`);
  }
});

test('malformed RAW has honest error; web app never fakes a successful import', async ({ request }) => {
  const result = await request.post('/api/images', { multipart: { file: { name: 'not-a-real.CR2', mimeType: 'application/octet-stream', buffer: Buffer.from('intentionally invalid RAW fixture') } } });
  expect([400,415,422]).toContain(result.status());
  expect((await result.json()).detail).toBeTruthy();
});
