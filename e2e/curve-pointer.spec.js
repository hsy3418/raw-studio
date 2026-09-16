import { test, expect } from '@playwright/test';
import { openGroup } from './ui.js';
import { deflateSync } from 'node:zlib';

// Synthetic RGB gradient: exercises real import/render/save, not RAW decoding.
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
function gradientPng() {
  const width = 96, height = 64, ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const data = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * (1 + width * 3) + 1 + x * 3;
    data[i] = Math.round(x / (width - 1) * 220); data[i + 1] = Math.round(y / (height - 1) * 200); data[i + 2] = 80;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}
async function importImage(page) {
  await page.goto('/');
  const response = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.locator('input[type=file]').setInputFiles({ name: `synthetic-pointer-${Date.now()}.png`, mimeType: 'image/png', buffer: gradientPng() });
  const uploaded = await response;
  expect(uploaded.status()).toBe(201);
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  await openGroup(page, 'Curves');
  await expect(page.getByRole('button', { name: 'Add point', exact: true })).toBeEnabled();
  return uploaded.json();
}
const graph = page => page.getByRole('img', { name: 'Master tone curve graph' });
async function screenPoint(page, x, y) {
  await graph(page).scrollIntoViewIfNeeded();
  // Mobile's sticky photograph occupies the top portion of the viewport.
  // Align the graph at the bottom so its handles are actually hit-testable.
  if (page.viewportSize().width <= 760) await graph(page).evaluate(svg => svg.scrollIntoView({ block: 'end' }));
  return graph(page).evaluate((svg, point) => {
    const p = new DOMPoint(point.x * 256, (1 - point.y) * 256).matrixTransform(svg.getScreenCTM());
    return { x: p.x, y: p.y };
  }, { x, y });
}
async function savedCurve(request, id) {
  const images = await (await request.get('/api/images')).json();
  return images.find(image => image.id === id)?.adjustments.curve;
}

test('mobile letterboxed graph captures new-point drags outside bounds and blocks Before edits', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const record = await importImage(page);
  try {
    // A deliberately non-square SVG exercises preserveAspectRatio letterboxing.
    await graph(page).evaluate(svg => { svg.style.height = '190px'; svg.style.maxHeight = 'none'; });
    const start = await screenPoint(page, 0.25, 0.6), end = await screenPoint(page, 0.4, 0.8);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await expect(graph(page).locator('circle')).toHaveCount(3);
    expect(await savedCurve(request, record.id)).toHaveLength(2);
    await page.mouse.up();
    await expect.poll(async () => (await savedCurve(request, record.id))[1].x).toBeCloseTo(0.4, 2);
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBeCloseTo(0.8, 2);
    const inside = await screenPoint(page, 0.4, 0.8), outside = await screenPoint(page, 1.3, 1.3);
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-point-index'), inside)).toBe('1');
    await page.mouse.move(inside.x, inside.y); await page.mouse.down();
    expect(await graph(page).evaluate(svg => svg.hasPointerCapture(1))).toBe(true);
    await page.mouse.move(outside.x, outside.y, { steps: 10 }); await page.mouse.up();
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBe(1);
    const bounded = await savedCurve(request, record.id);
    expect(bounded[1].x).toBeLessThan(1); expect(bounded[1].x).toBeGreaterThan(0.99);
    expect(bounded[0].x).toBe(0); expect(bounded[2].x).toBe(1);
    const blank = await screenPoint(page, 0.3, 0.3);
    await page.mouse.click(blank.x, blank.y, { button: 'right' });
    await expect(graph(page).locator('circle')).toHaveCount(3);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(graph(page)).toHaveAttribute('aria-disabled', 'true');
    const disabledPoint = await screenPoint(page, 0.5, 0.5);
    await page.mouse.click(disabledPoint.x, disabledPoint.y);
    await expect(graph(page).locator('circle')).toHaveCount(3);
    expect(await savedCurve(request, record.id)).toEqual(bounded);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    // Pointer editing must not replace the precise numeric alternative.
    await page.getByLabel('Point 2 output', { exact: true }).fill('0.65');
    await page.getByLabel('Point 2 output', { exact: true }).press('Enter');
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBe(0.65);
  } finally { await request.delete(`/api/images/${record.id}`); }
});

test('mouse adds and drags tone points, saves changed preview and restores after reload', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const record = await importImage(page);
  try {
    const preview = page.getByTestId('photo-preview');
    const before = await preview.getAttribute('src');
    const added = await screenPoint(page, 0.5, 0.7);
    await page.mouse.click(added.x, added.y);
    await expect(graph(page).locator('circle')).toHaveCount(3);
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBeCloseTo(0.7, 2);
    await expect.poll(() => preview.getAttribute('src')).not.toBe(before);
    const start = await screenPoint(page, 0.5, 0.7), end = await screenPoint(page, 0.6, 0.85);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    // Graph follows the gesture locally; save/history are committed on release only.
    expect((await savedCurve(request, record.id))[1].y).toBeCloseTo(0.7, 2);
    await page.mouse.up();
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBeCloseTo(0.85, 2);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBeCloseTo(0.7, 2);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(async () => (await savedCurve(request, record.id))[1].y).toBeCloseTo(0.85, 2);
    await page.reload();
    await openGroup(page, 'Curves');
    await expect(graph(page).locator('circle')).toHaveCount(3);
    await expect.poll(async () => Number(await page.getByLabel('Point 2 output', { exact: true }).inputValue())).toBeCloseTo(0.85, 2);
    expect(errors).toEqual([]);
  } finally { await request.delete(`/api/images/${record.id}`); }
});
