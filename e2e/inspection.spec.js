import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';

const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
// Synthetic high-frequency texture, noise, halos and star shapes, not astro/camera quality evidence.
function fixture() {
  // Each navigation fixture is a distinct source file with identical pixels,
  // rather than relying on silent exact-byte duplicate imports.
  return execFileSync(python, ['-c', `import sys,numpy as np
from PIL import Image,PngImagePlugin
w,h=1800,1200
y,x=np.indices((h,w)); rng=np.random.default_rng(7)
a=np.stack([35+(x%2)*100+((x//40)%2)*30,40+(y%2)*100,40+((x+y)%2)*100],axis=-1).astype('float32')
a+=rng.normal(0,5,a.shape)
for cx,cy in [(900,600),(1050,650),(700,450)]:
 r=np.hypot(x-cx,y-cy); halo=70*np.exp(-r/12); star=((abs(x-cx)<2)&(abs(y-cy)<20))|((abs(y-cy)<2)&(abs(x-cx)<20)); a+=halo[:,:,None]; a[star]=240
metadata=PngImagePlugin.PngInfo();metadata.add_text('test-fixture',sys.argv[1])
Image.fromarray(np.clip(a,0,255).astype('uint8')).save(sys.stdout.buffer,format='PNG',pnginfo=metadata)`, randomUUID()], { timeout: 15000, maxBuffer: 15 * 1024 * 1024 });
}
async function upload(page, owned, input) {
  const response = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.getByLabel('Import photographs').setInputFiles(input || { name: `synthetic-detail-${randomUUID()}.png`, mimeType: 'image/png', buffer: fixture() });
  const result = await response; expect(result.status()).toBe(201);
  const record = await result.json(); owned.add(record.id);
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  return record;
}
async function inspect(page) {
  const button = page.getByRole('button', { name: '100%', exact: true });
  await expect(button).toBeVisible({ timeout: 2000 });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  return await region(page);
}
async function region(page) {
  const element = page.getByTestId('detail-region');
  await expect(element).toBeVisible({ timeout: 30000 });
  await expect.poll(() => element.evaluate(im => im.complete && im.naturalWidth > 0)).toBe(true);
  return element.evaluate(im => ({
    src: im.src, x: Number(im.dataset.x), y: Number(im.dataset.y),
    width: im.naturalWidth, height: im.naturalHeight,
    outputWidth: Number(im.dataset.outputWidth), outputHeight: Number(im.dataset.outputHeight),
    cssWidth: im.getBoundingClientRect().width, cssHeight: im.getBoundingClientRect().height,
  }));
}
async function assertExportParity(request, record, detail, adjustments = record.adjustments) {
  const response = await request.post(`/api/images/${record.id}/export`, { data: { format: 'png', quality: 95, adjustments } });
  expect(response.ok()).toBe(true);
  const result = JSON.parse(execFileSync(python, ['-c', `import sys,json,base64,io,numpy as np
from PIL import Image
v=json.load(sys.stdin); full=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['full']))).convert('RGB')); part=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['region']))).convert('RGB')); x,y=v['x'],v['y']; expected=full[y:y+part.shape[0],x:x+part.shape[1]]
print(json.dumps({'equal':np.array_equal(part,expected),'shape':list(full.shape),'colors':len(np.unique(part.reshape(-1,3),axis=0))}))`], { input: JSON.stringify({ full: (await response.body()).toString('base64'), region: detail.src.split(',')[1], x: detail.x, y: detail.y }), timeout: 30000, maxBuffer: 20 * 1024 * 1024 }).toString());
  expect(result.equal).toBe(true);
  expect(result.shape.slice(0,2)).toEqual([detail.outputHeight, detail.outputWidth]);
  expect(result.colors).toBeGreaterThan(100);
}
async function cleanup(page, request, owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);
}

test('detail follows current edits, Before, rotated crop and navigation without saving view state', async ({ page, request }) => {
  test.setTimeout(90000); page.setDefaultTimeout(5000);
  const owned = new Set();
  try {
    await page.goto('/'); const record = await upload(page, owned);
    const initial = await inspect(page);
    const exposure = page.getByRole('spinbutton', { name: 'Exposure value', exact: true });
    await exposure.fill('0.7'); await exposure.press('Enter');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await expect.poll(async () => (await region(page)).src).not.toBe(initial.src);
    const edited = await region(page);
    const rows = await (await request.get('/api/images')).json();
    const saved = rows.find(r => r.id === record.id);
    await assertExportParity(request, record, edited, saved.adjustments);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(page.getByTestId('detail-region')).toHaveAttribute('alt', `Before full-resolution detail of ${record.filename}`);
    const before = await region(page);
    await assertExportParity(request, record, before);
    expect(before.x).toBe(edited.x); expect(before.y).toBe(edited.y);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(page.getByTestId('detail-region')).toHaveAttribute('alt', `Edited full-resolution detail of ${record.filename}`);
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Frame photograph' });
    await dialog.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
    const width = dialog.getByRole('spinbutton', { name: 'Crop width (%)', exact: true });
    await width.fill('70'); await width.press('Enter');
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await inspect(page);
    const framed = await region(page);
    const current = (await (await request.get('/api/images')).json()).find(r => r.id === record.id);
    await assertExportParity(request, record, framed, current.adjustments);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(page.getByTestId('detail-region')).toHaveAttribute('alt', `Before full-resolution detail of ${record.filename}`);
    const uncropped = await region(page);
    expect([uncropped.outputWidth, uncropped.outputHeight]).toEqual([1800,1200]);
    await assertExportParity(request, record, uncropped);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByTestId('detail-region')).toHaveCount(0);
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const second = await upload(page, owned);
    await expect(page.getByRole('button', { name: '100%', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('detail-region')).toHaveCount(0);
    const another = await inspect(page);
    await expect(page.getByTestId('detail-region')).toHaveAttribute('alt', `Edited full-resolution detail of ${second.filename}`);
    await assertExportParity(request, second, another);
    await page.reload();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const retained = (await (await request.get('/api/images')).json()).find(r => r.id === record.id);
    expect(retained.adjustments).toEqual(current.adjustments);
  } finally { await cleanup(page, request, owned); }
});

test('detail failure and bounded busy retries recover, and leaving cancels a delayed response', async ({ page, request }) => {
  test.setTimeout(60000); page.setDefaultTimeout(5000);
  const owned = new Set(); let count = 0;
  try {
    await page.goto('/'); await upload(page, owned);
    await page.route('**/api/images/*/detail', route => { count++; return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'Injected busy response' }) }); });
    await page.getByRole('button', { name: '100%', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry detail', exact: true })).toBeVisible({ timeout: 15000 });
    expect(count).toBeGreaterThan(1); expect(count).toBeLessThanOrEqual(4);
    const settled = count; await page.waitForTimeout(800); expect(count).toBe(settled);
    await expect(page.getByTestId('detail-region')).toHaveCount(0);
    await page.unroute('**/api/images/*/detail');
    await page.getByRole('button', { name: 'Retry detail', exact: true }).click();
    await region(page);
    let release; const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/images/*/detail', async route => { await gate; await route.continue().catch(() => {}); });
    await page.getByTestId('detail-viewport').press('ArrowRight');
    await expect(page.getByTestId('detail-region')).toHaveCount(0);
    await page.getByRole('button', { name: 'Fit image', exact: true }).click();
    release(); await page.unroute('**/api/images/*/detail');
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByTestId('detail-region')).toHaveCount(0);
  } finally { await cleanup(page, request, owned); }
});

test('supplied Canon CR2 has genuine inspected detail equal to export and unchanged original bytes', async ({ page, request }) => {
  test.setTimeout(120000); page.setDefaultTimeout(5000);
  const sample = fileURLToPath(new URL('../test-data/cr2/single/1P5A4470.CR2', import.meta.url));
  const original = await fs.readFile(sample); const owned = new Set();
  try {
    await page.goto('/'); const record = await upload(page, owned, sample);
    const detail = await inspect(page);
    expect([detail.outputWidth, detail.outputHeight]).toEqual([record.width, record.height]);
    expect(record.width).toBeGreaterThan(1280);
    await assertExportParity(request, record, detail);
    await page.getByTestId('detail-viewport').press('ArrowRight');
    await expect.poll(async () => (await region(page)).x).toBeGreaterThan(detail.x);
    await assertExportParity(request, record, await region(page));
    expect((await fs.readFile(sample)).equals(original)).toBe(true);
  } finally { await cleanup(page, request, owned); }
});

test('double-click on a delayed Before preview anchors the subject that is actually displayed', async ({ page, request }) => {
  test.setTimeout(60000); page.setDefaultTimeout(5000);
  const owned = new Set(); let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await page.goto('/'); const record = await upload(page, owned);
    const frame = { ...record.adjustments.frame, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } };
    const saved = await request.put(`/api/images/${record.id}/adjustments`, { data: { ...record.adjustments, frame } });
    expect(saved.status()).toBe(200);
    await page.reload();
    const preview = page.getByTestId('photo-preview');
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${record.filename}`);
    await expect.poll(() => preview.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    let observed;
    const requested = new Promise(resolve => { observed = resolve; });
    await page.route('**/api/images/*/preview', async route => {
      observed();
      await gate;
      await route.continue().catch(() => {});
    });
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await requested;
    // The old cropped Edited photograph is retained while Before is rendering.
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${record.filename}`);
    const box = await preview.boundingBox();
    await page.mouse.dblclick(box.x + box.width * 0.25, box.y + box.height * 0.5);
    const detail = await region(page);
    await expect(page.getByTestId('detail-region')).toHaveAttribute('alt', `Before full-resolution detail of ${record.filename}`);
    const expectedX = record.width * (frame.crop.x + frame.crop.width * 0.25);
    const expectedY = record.height * (frame.crop.y + frame.crop.height * 0.5);
    expect(Math.abs(detail.x + detail.width / 2 - expectedX)).toBeLessThanOrEqual(1);
    expect(Math.abs(detail.y + detail.height / 2 - expectedY)).toBeLessThanOrEqual(1);
    await assertExportParity(request, record, detail);
  } finally { release(); await page.unroute('**/api/images/*/preview'); await cleanup(page, request, owned); }
});

test('rapid edits coalesce while a detail fetch is pending instead of issuing one fetch per edit', async ({ page, request }) => {
  test.setTimeout(60000); page.setDefaultTimeout(5000);
  const owned = new Set(), requested = []; let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await page.goto('/'); await upload(page, owned);
    // Hold responses, not the local processing lock, to isolate browser request scheduling.
    await page.route('**/api/images/*/detail', async route => {
      requested.push(route.request().postDataJSON());
      await gate;
      await route.continue().catch(() => {});
    });
    await page.getByRole('button', { name: '100%', exact: true }).click();
    await expect.poll(() => requested.length).toBe(1);
    const exposure = page.getByRole('slider', { name: 'Exposure', exact: true });
    for (const value of ['0.1', '0.2', '0.3', '0.4', '0.5']) {
      await exposure.fill(value);
      await page.waitForTimeout(20);
    }
    await expect.poll(() => requested.at(-1)?.adjustments.exposure).toBe(0.5);
    expect(requested).toHaveLength(2); // Initial request plus the final coalesced edit.
    release(); await page.unroute('**/api/images/*/detail');
    await region(page);
  } finally { release(); await page.unroute('**/api/images/*/detail'); await cleanup(page, request, owned); }
});

test('clicking the detail surface gives keyboard pan focus without a scripted focus call', async ({ page, request }) => {
  test.setTimeout(60000); page.setDefaultTimeout(5000);
  const owned = new Set();
  try {
    await page.goto('/'); await upload(page, owned);
    const initial = await inspect(page);
    // Put focus on a normal control, then use a real mouse click in the photo.
    await page.getByRole('button', { name: '100%', exact: true }).click();
    const viewport = page.getByTestId('detail-viewport');
    const box = await viewport.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(viewport).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await region(page)).x).toBeGreaterThan(initial.x);
  } finally { await cleanup(page, request, owned); }
});

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`full-resolution DPR ${deviceScaleFactor}`, () => {
    test.use({ deviceScaleFactor });
    test('real detail pixels match export, pointer/keyboard pan and zoom retain the anchor', async ({ page, request }) => {
      test.setTimeout(90000); page.setDefaultTimeout(5000);
      const owned = new Set(); const requests = [];
      page.on('request', r => { if (r.url().endsWith('/detail')) requests.push(r.postDataJSON()); });
      try {
        await page.goto('/'); const record = await upload(page, owned);
        const initial = await inspect(page);
        expect(initial.cssWidth).toBe(initial.width); expect(initial.cssHeight).toBe(initial.height);
        expect(initial.outputWidth).toBe(1800); expect(initial.outputHeight).toBe(1200);
        expect(initial.width).toBeLessThanOrEqual(1024); expect(initial.height).toBeLessThanOrEqual(1024);
        await assertExportParity(request, record, initial);
        const viewport = page.getByTestId('detail-viewport'); await viewport.focus();
        await viewport.press('ArrowRight');
        await expect.poll(async () => (await region(page)).x).toBeGreaterThan(initial.x);
        const keyed = await region(page); const box = await viewport.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2 - 20, { steps: 5 }); await page.mouse.up();
        await expect.poll(async () => (await region(page)).x).toBeGreaterThan(keyed.x);
        const panned = await region(page);
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
        await expect(page.getByLabel('Detail zoom')).toHaveText('200%');
        await expect.poll(async () => (await region(page)).width).toBeLessThan(panned.width);
        const zoomed = await region(page);
        expect(zoomed.cssWidth).toBe(zoomed.width * 2);
        expect(Math.abs(zoomed.x + zoomed.width / 2 - panned.x - panned.width / 2)).toBeLessThanOrEqual(1);
        expect(Math.abs(zoomed.y + zoomed.height / 2 - panned.y - panned.height / 2)).toBeLessThanOrEqual(1);
        await page.getByRole('button', { name: 'Fit image', exact: true }).click();
        await expect(page.getByTestId('photo-preview')).toBeVisible();
        const resumed = await inspect(page);
        expect(Math.abs(resumed.x + resumed.width / 2 - panned.x - panned.width / 2)).toBeLessThanOrEqual(1);
        expect(Math.abs(resumed.y + resumed.height / 2 - panned.y - panned.height / 2)).toBeLessThanOrEqual(1);
        // Idle does not repeatedly request detail; count raw requests, not just unique IDs.
        const count = requests.length; await page.waitForTimeout(500); expect(requests.length).toBe(count);
        expect(requests.length).toBeLessThan(15);
        for (const body of requests) { expect(body.width).toBeLessThanOrEqual(1024); expect(body.height).toBeLessThanOrEqual(1024); }
        await page.setViewportSize({ width: 390, height: 844 });
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect((await region(page)).cssWidth).toBeLessThanOrEqual(390);
      } finally { await cleanup(page, request, owned); }
    });
  });
}
