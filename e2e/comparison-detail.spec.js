import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
test.use({ actionTimeout: 5000 });
function texture(width, height) {
  return execFileSync(python, ['-c', `import sys,numpy as np
from PIL import Image
w,h=map(int,sys.argv[1:]); y,x=np.indices((h,w))
a=np.stack([(x*13+y*3)%256,(y*11+x//3)%256,((x//7+y//9)%2)*180+30],axis=-1).astype('uint8')
Image.fromarray(a).save(sys.stdout.buffer,format='PNG')`, String(width), String(height)], { timeout: 15000, maxBuffer: 20*1024*1024 });
}
async function importPair(request, owned) {
  const prefix = `comparison-detail-${randomUUID()}`, rows = [];
  for (const [index, [width, height]] of [[1800, 1200], [1200, 1800]].entries()) {
    const response = await request.post('/api/images', { multipart: { file: {
      name: `${prefix}-${index}.png`, mimeType: 'image/png', buffer: texture(width, height),
    } } });
    expect(response.status()).toBe(201);
    const row = await response.json(); owned.push(row.id); rows.push(row);
  }
  const adjustments = structuredClone(rows[1].adjustments);
  adjustments.frame.crop = { x: .1, y: .1, width: .8, height: .8 };
  adjustments.exposure = .25;
  const saved = await request.put(`/api/images/${rows[1].id}/adjustments`, { data: adjustments });
  expect(saved.status()).toBe(200); rows[1] = await saved.json();
  return { prefix, rows };
}
async function openComparison(page, prefix, rows, sort = 'filename', direction = 'asc') {
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption(sort);
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption(direction);
  const cards = page.locator('.library-card');
  await cards.filter({ hasText: rows[0].filename }).click();
  await cards.filter({ hasText: rows[1].filename }).click({ modifiers: ['Control'] });
  await page.getByRole('button', { name: 'Compare selected', exact: true }).click();
  return page.getByRole('region', { name: 'Photo comparison', exact: true });
}
async function detail(pane) {
  const img = pane.getByTestId('comparison-detail');
  await expect(img).toBeVisible({ timeout: 30000 });
  await expect.poll(() => img.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
  return img.evaluate(el => ({ src: el.src, x: Number(el.dataset.x), y: Number(el.dataset.y),
    width: el.naturalWidth, height: el.naturalHeight,
    outputWidth: Number(el.dataset.outputWidth), outputHeight: Number(el.dataset.outputHeight),
    cssWidth: el.getBoundingClientRect().width, cssHeight: el.getBoundingClientRect().height }));
}
async function parity(request, row, region, adjustments = row.adjustments) {
  const response = await request.post(`/api/images/${row.id}/export`, { data: { format: 'png', quality: 95, adjustments } });
  expect(response.status()).toBe(200);
  const value = JSON.parse(execFileSync(python, ['-c', `import sys,json,base64,io,numpy as np
from PIL import Image
v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['full']))).convert('RGB'));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['part']))).convert('RGB'));x,y=v['x'],v['y'];print(json.dumps({'equal':np.array_equal(a[y:y+b.shape[0],x:x+b.shape[1]],b),'shape':list(a.shape)}))`], {
    input: JSON.stringify({ full: (await response.body()).toString('base64'), part: region.src.split(',')[1], x: region.x, y: region.y }), timeout: 30000, maxBuffer: 20*1024*1024,
  }).toString());
  expect(value.equal).toBe(true);
  expect(value.shape.slice(0, 2)).toEqual([region.outputHeight, region.outputWidth]);
}
async function cleanup(page, request, owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}

for (const dpr of [1, 2]) {
  test(`linked portrait/landscape comparison uses real output pixels and bounded paired requests at DPR ${dpr}`, async ({ browser, request }) => {
    test.setTimeout(120000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
    const page = await context.newPage(), owned = [];
    const active = new Set(), detailRequests = []; let maximum = 0;
    page.on('request', req => { if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/detail')) { active.add(req); detailRequests.push(new URL(req.url()).pathname); maximum = Math.max(maximum, active.size); } });
    page.on('requestfinished', req => active.delete(req)); page.on('requestfailed', req => active.delete(req));
    try {
      const { prefix, rows } = await importPair(request, owned);
      const comparison = await openComparison(page, prefix, rows);
      const left = comparison.getByRole('region', { name: 'Left photograph', exact: true });
      const right = comparison.getByRole('region', { name: 'Right photograph', exact: true });
      await expect(comparison.getByRole('checkbox', { name: 'Link pan and zoom', exact: true })).toBeChecked();
      await left.getByRole('button', { name: '100%', exact: true }).click();
      const a = await detail(left), b = await detail(right);
      expect(a.cssWidth).toBeCloseTo(a.width, 0); expect(b.cssWidth).toBeCloseTo(b.width, 0);
      expect(a.width).toBeLessThanOrEqual(1024); expect(b.height).toBeLessThanOrEqual(1024);
      await parity(request, rows[0], a); await parity(request, rows[1], b);
      await left.getByTestId('comparison-viewport').press('ArrowRight');
      await expect.poll(async () => (await detail(left)).x).toBeGreaterThan(a.x);
      await expect.poll(async () => (await detail(right)).x).toBeGreaterThan(b.x);
      const beforeDrag = await detail(left), rightBeforeDrag = await detail(right);
      const viewport = await left.getByTestId('comparison-viewport').boundingBox();
      await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
      await page.mouse.down();
      await page.mouse.move(viewport.x + viewport.width / 2 - 48, viewport.y + viewport.height / 2, { steps: 5 });
      await page.mouse.up();
      await expect.poll(async () => (await detail(left)).x).toBeGreaterThan(beforeDrag.x);
      await expect.poll(async () => (await detail(right)).x).toBeGreaterThan(rightBeforeDrag.x);
      const linkedRight = await detail(right);
      const rightRequests = detailRequests.filter(path => path === `/api/images/${rows[1].id}/detail`).length;
      await comparison.getByRole('checkbox', { name: 'Link pan and zoom', exact: true }).uncheck();
      const previousLeft = await detail(left);
      await left.getByTestId('comparison-viewport').press('ArrowRight');
      await expect.poll(async () => (await detail(left)).x).toBeGreaterThan(previousLeft.x);
      expect((await detail(right)).src).toBe(linkedRight.src);
      const unlinkedStart = await detail(left);
      await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
      await page.mouse.down();
      await page.mouse.move(viewport.x + viewport.width / 2 - 32, viewport.y + viewport.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect.poll(async () => (await detail(left)).x).toBeGreaterThan(unlinkedStart.x);
      const unlinkedRight = await detail(right);
      expect([unlinkedRight.x, unlinkedRight.y, unlinkedRight.width, unlinkedRight.height, unlinkedRight.src])
        .toEqual([linkedRight.x, linkedRight.y, linkedRight.width, linkedRight.height, linkedRight.src]);
      expect(detailRequests.filter(path => path === `/api/images/${rows[1].id}/detail`)).toHaveLength(rightRequests);
      await parity(request, rows[0], await detail(left));
      await comparison.getByRole('button', { name: 'Swap sides', exact: true }).click();
      await expect(left).toContainText(rows[1].filename); await expect(right).toContainText(rows[0].filename);
      await parity(request, rows[1], await detail(left));
      await left.getByRole('button', { name: 'Before', exact: true }).click();
      await expect(left.getByTestId('comparison-detail')).toHaveAttribute('alt', `Before full-resolution detail of ${rows[1].filename}`);
      const before = await detail(left);
      expect([before.outputWidth, before.outputHeight]).toEqual([rows[1].width, rows[1].height]);
      await parity(request, rows[1], before, rows[0].adjustments);
      expect(maximum).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      const after = await (await request.get('/api/images')).json();
      for (const row of rows) expect(after.find(value => value.id === row.id).adjustments).toEqual(row.adjustments);
    } finally { await cleanup(page, request, owned); await context.close(); }
  });
}


test('mobile original/result comparison is explicit, usable, and matches the real derived export', async ({ page, request }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 390, height: 844 });
  const owned = []; let jobId;
  try {
    const prefix = `comparison-result-${randomUUID()}`, originals = [];
    for (let n = 0; n < 2; n++) {
      const response = await request.post('/api/images', { multipart: { file: {
        name: `${prefix}-${n}.png`, mimeType: 'image/png', buffer: texture(960, 640),
      } } });
      expect(response.status()).toBe(201); const row = await response.json(); originals.push(row); owned.push(row.id);
    }
    const started = await request.post('/api/focus/jobs', { data: { image_ids: owned, reference_id: originals[0].id, align: false } });
    expect(started.status()).toBe(202); jobId = (await started.json()).id;
    let job;
    await expect.poll(async () => {
      job = await (await request.get(`/api/focus/jobs/${jobId}`)).json();
      return job.status;
    }, { timeout: 60000 }).toBe('succeeded');
    owned.push(job.result_id);
    const derived = (await (await request.get('/api/images')).json()).find(row => row.id === job.result_id);
    expect(derived.kind).toBe('focus');
    // Derived filenames are UUID-based; newest-first keeps our three records
    // on page one without assuming the pre-existing test catalog is empty.
    const pair = [derived, originals[0]];
    const comparison = await openComparison(page, '', pair, 'import', 'desc');
    const left = comparison.getByRole('region', { name: 'Left photograph', exact: true });
    const right = comparison.getByRole('region', { name: 'Right photograph', exact: true });
    await expect(left).toContainText(pair[0].filename); await expect(right).toContainText(pair[1].filename);
    await left.getByRole('button', { name: '100%', exact: true }).click();
    await parity(request, pair[0], await detail(left));
    await parity(request, pair[1], await detail(right));
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await expect(comparison.getByRole('button', { name: 'Back to Library', exact: true })).toBeEnabled();
    await comparison.getByRole('button', { name: 'Back to Library', exact: true }).click();
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
  } finally {
    if (jobId) {
      await request.post(`/api/focus/jobs/${jobId}/cancel`);
      await expect.poll(async () => {
        const job = await (await request.get(`/api/focus/jobs/${jobId}`)).json();
        if (job.result_id && !owned.includes(job.result_id)) owned.push(job.result_id);
        return ['succeeded', 'failed', 'cancelled'].includes(job.status);
      }, { timeout: 60000 }).toBe(true);
    }
    await cleanup(page, request, owned.reverse());
  }
});
