import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

test('zoom is bounded, pan cannot lose the photo, and switching images resets fit', async ({ page, request }) => {
  await page.goto('/');
  const ids = [];
  async function importSynthetic(width, height) {
    const data = await page.evaluate(({ width, height }) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#739661'; ctx.fillRect(0, 0, width, height);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { width, height });
    const uploaded = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
    await page.locator('input[type=file]').setInputFiles({ name: `synthetic-${width}-${height}.png`, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
    const response = await uploaded;
    expect(response.status()).toBe(201);
    ids.push((await response.json()).id);
    await expect(page.getByTestId('photo-preview')).toBeVisible();
  }
  try {
    await importSynthetic(96, 64);
    const image = page.getByTestId('photo-preview');
    const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
    for (let i = 0; i < 6; i++) await zoomIn.click();
    await expect(zoomIn).toBeDisabled();
    await expect(page.getByLabel('Preview zoom')).toHaveText('400% of fit');
    const viewport = await page.getByTestId('photo-viewport').boundingBox();
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
    await page.mouse.down();
    await page.mouse.move(10000, 10000, { steps: 10 });
    await page.mouse.up();
    const panned = await image.boundingBox();
    expect(panned.x).toBeLessThanOrEqual(viewport.x + 1);
    expect(panned.y).toBeLessThanOrEqual(viewport.y + 1);
    expect(panned.x + panned.width).toBeGreaterThanOrEqual(viewport.x + viewport.width - 1);
    expect(panned.y + panned.height).toBeGreaterThanOrEqual(viewport.y + viewport.height - 1);
    // Import another aspect ratio without reloading: the new photo starts fitted.
    await importSynthetic(64, 96);
    await expect(page.getByLabel('Preview zoom')).toHaveText('Fit');
    await expect(page.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled();
    await expect.poll(async () => { const box = await image.boundingBox(); return box.height / box.width; }).toBeCloseTo(1.5, 2);
    const fitted = await image.boundingBox();
    expect(fitted.height).toBeLessThanOrEqual(viewport.height + 1);
    // Fit mode ignores dragging and never activates native browser image dragging.
    await page.mouse.move(fitted.x + fitted.width / 2, fitted.y + fitted.height / 2);
    await page.mouse.down(); await page.mouse.move(fitted.x + fitted.width / 2 + 80, fitted.y + fitted.height / 2 + 30); await page.mouse.up();
    expect(await image.boundingBox()).toEqual(fitted);
  } finally {
    for (const id of ids) await request.delete(`/api/images/${id}`);
  }
});

// Real user-provided RAW fixture; exercises the production UI and backend.
test('laptop preview uses the workspace and supports zoom, pan, and fit', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 800 });
  // Force pagination independently of retained test storage: photo area must
  // remain usable with a multi-page outing, not only a nearly empty catalog.
  const seeded = [];
  try {
  const baseline = await (await request.get('/api/images')).json();
  const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  for (let i = baseline.length; i < 24; i++) {
    const response = await request.post('/api/images', { multipart: { file: { name: `preview-budget-${Date.now()}-${i}.png`, mimeType: 'image/png', buffer: tiny } } });
    expect(response.status()).toBe(201); seeded.push((await response.json()).id);
  }
  await page.goto('/');
  const imported = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.locator('input[type=file]').setInputFiles(fileURLToPath(new URL('../test-data/cr2/single/1P5A4470.CR2', import.meta.url)));
  const record = await (await imported).json();
  seeded.push(record.id);
    const image = page.getByTestId('photo-preview');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    // Measure displayed photo pixels, not just the CSS object-fit container.
    const fittedHeight = await image.evaluate(img => {
      const rect = img.getBoundingClientRect();
      return Math.min(rect.height, rect.width * img.naturalHeight / img.naturalWidth);
    });
    testInfo.annotations.push({ type: 'fitted-photo-height', description: `${fittedHeight}px at 1440×800` });
    // Default-open library trades one bounded row for discoverable imports.
    await expect(page.getByTestId('image-list')).toBeVisible();
    expect((await page.getByTestId('image-list').boundingBox()).height).toBeLessThanOrEqual(120);
    await expect(page.getByRole('button', { name: 'Next photos', exact: true })).toBeVisible();
    expect(fittedHeight).toBeGreaterThan(400);
    await page.screenshot({ path: testInfo.outputPath('laptop-preview.png') });
    const oldSource = await image.getAttribute('src');
    await expect(page.getByRole('button', { name: 'Zoom in', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    const zoomed = await image.boundingBox();
    expect(zoomed.height).toBeGreaterThan(fittedHeight * 1.2);
    await expect(page.getByLabel('Preview zoom')).toContainText('150%');
    await page.mouse.move(zoomed.x + zoomed.width / 2, zoomed.y + zoomed.height / 2);
    await page.mouse.down();
    await page.mouse.move(zoomed.x + zoomed.width / 2 + 80, zoomed.y + zoomed.height / 2 + 40, { steps: 8 });
    await page.mouse.up();
    expect((await image.boundingBox()).y).toBeGreaterThan(zoomed.y + 20);
    await page.getByRole('button', { name: 'Fit image', exact: true }).click();
    expect((await image.boundingBox()).height).toBeCloseTo(fittedHeight, 0);
    expect(await image.getAttribute('src')).toBe(oldSource);
    const saved = (await (await request.get('/api/images')).json()).find(i => i.id === record.id);
    expect(saved.adjustments).toEqual(record.adjustments);
    await page.getByRole('button', { name: 'Hide filmstrip', exact: true }).click();
    await expect(page.getByTestId('image-list')).not.toBeVisible();
    expect((await image.boundingBox()).height).toBeGreaterThan(480);
    expect((await image.boundingBox()).height).toBeGreaterThan(fittedHeight);
    await page.getByRole('button', { name: 'Show filmstrip', exact: true }).click();
    await expect(page.getByTestId('image-list')).toBeVisible();
    expect((await image.boundingBox()).height).toBeCloseTo(fittedHeight, 0);
    // Narrow viewport still fits without horizontal page overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const narrow = await image.boundingBox();
    expect(narrow.width).toBeLessThanOrEqual(390);
    expect(narrow.height).toBeGreaterThan(100);
    // The preview label must stay content-sized rather than stretch top to bottom.
    const viewLabel = page.locator('.stage > .view-label');
    await expect(viewLabel).toBeVisible();
    expect((await viewLabel.boundingBox()).height).toBeLessThan(50);
  } finally {
    await page.goto('about:blank');
    for (const id of seeded) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
  }
});
