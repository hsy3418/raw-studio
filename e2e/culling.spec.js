import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
test.use({ actionTimeout: 5000 });

async function importPhotos(request, owned, count = 3) {
  const prefix = `culling-${randomUUID()}`;
  const rows = [];
  for (let index = 0; index < count; index++) {
    const response = await request.post('/api/images', { multipart: { file: {
      name: `${prefix}-${String(index).padStart(3, '0')}.png`, mimeType: 'image/png', buffer: tiny,
    } } });
    expect(response.status()).toBe(201);
    const row = await response.json(); owned.push(row.id); rows.push(row);
  }
  return { prefix, rows };
}
async function catalog(page, prefix) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
}
const card = (page, row) => page.locator('.library-card').filter({ hasText: row.filename });
async function saved(request, id) {
  return (await (await request.get('/api/images')).json()).find(row => row.id === id);
}
async function cleanup(page, request, owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}

test('manual flags and optional stars persist independently without deleting photographs', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await importPhotos(request, owned);
    await catalog(page, prefix);
    await card(page, rows[0]).click();
    const thumbnail = card(page, rows[0]).locator('img');
    await expect.poll(() => thumbnail.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const source = await thumbnail.getAttribute('src');
    const traffic = [];
    page.on('request', req => { if (new URL(req.url()).pathname === `/api/images/${rows[0].id}/thumbnail`) traffic.push(req.url()); });
    await expect(page.getByRole('button', { name: 'Pick', exact: true })).toBeVisible({ timeout: 1500 });
    await page.getByRole('button', { name: 'Pick', exact: true }).click();
    await expect.poll(async () => (await saved(request, rows[0].id)).review).toEqual({ rating: 0, flag: 'picked' });
    await expect(card(page, rows[0])).toContainText('Picked');
    await page.getByRole('combobox', { name: 'Set rating', exact: true }).selectOption('4');
    await expect.poll(async () => (await saved(request, rows[0].id)).review).toEqual({ rating: 4, flag: 'picked' });
    await page.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect.poll(async () => (await saved(request, rows[0].id)).review).toEqual({ rating: 4, flag: 'rejected' });
    await expect(thumbnail).toHaveAttribute('src', source);
    expect(traffic).toHaveLength(0);
    await page.reload();
    await expect(card(page, rows[0])).toContainText('Rejected');
    await expect(card(page, rows[0])).toContainText('4 stars');
    await card(page, rows[0]).click();
    await page.getByRole('button', { name: 'Clear flag', exact: true }).click();
    await expect.poll(async () => (await saved(request, rows[0].id)).review).toEqual({ rating: 4, flag: 'unflagged' });
    expect((await saved(request, rows[1].id)).review).toEqual({ rating: 0, flag: 'unflagged' });
    expect((await (await request.get('/api/images')).json()).filter(row => owned.includes(row.id))).toHaveLength(3);
  } finally { await cleanup(page, request, owned); }
});


test('classification batches target only selected query results and filters compose', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await importPhotos(request, owned);
    await catalog(page, prefix);
    await card(page, rows[0]).click();
    await card(page, rows[2]).click({ modifiers: ['Control'] });
    await page.getByRole('button', { name: 'Pick', exact: true }).click();
    await expect.poll(async () => (await saved(request, rows[2].id)).review.flag).toBe('picked');
    expect((await saved(request, rows[0].id)).review.flag).toBe('picked');
    expect((await saved(request, rows[1].id)).review.flag).toBe('unflagged');
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Flag filter', exact: true }).selectOption('picked');
    await expect(page.locator('.library-card')).toHaveCount(2);
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(rows[0].filename);
    await expect(page.locator('.library-card')).toHaveCount(1);
    await card(page, rows[0]).click();
    await page.getByRole('combobox', { name: 'Set rating', exact: true }).selectOption('5');
    await expect.poll(async () => (await saved(request, rows[0].id)).review.rating).toBe(5);
    expect((await saved(request, rows[2].id)).review.rating).toBe(0);
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Rating filter', exact: true }).selectOption('4');
    await expect(page.locator('.library-card')).toHaveCount(1);
    await page.reload();
    await openLibraryFilters(page);
    await expect(page.getByRole('combobox', { name: 'Flag filter', exact: true })).toHaveValue('picked');
    await openLibraryFilters(page);
    await expect(page.getByRole('combobox', { name: 'Rating filter', exact: true })).toHaveValue('4');
    await expect(card(page, rows[0])).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await openLibraryFilters(page);
    await expect(page.getByRole('combobox', { name: 'Flag filter', exact: true })).toHaveValue('all');
    await openLibraryFilters(page);
    await expect(page.getByRole('combobox', { name: 'Rating filter', exact: true })).toHaveValue('all');
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('rating');
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('desc');
    await expect(page.locator('.library-card').first()).toContainText(rows[0].filename);
  } finally { await cleanup(page, request, owned); }
});

for (const width of [1440, 390]) {
  test(`keyboard culling crosses result pages and retains query and focus at ${width}px`, async ({ page, request }) => {
    test.setTimeout(120000);
    const owned = [];
    await page.setViewportSize({ width, height: 844 });
    try {
      const { prefix, rows } = await importPhotos(request, owned, 50);
      await catalog(page, prefix);
      await page.getByRole('checkbox', { name: 'Auto-advance', exact: true }).check();
      await card(page, rows[47]).click();
      await page.keyboard.press('p');
      await expect.poll(async () => (await saved(request, rows[47].id)).review.flag).toBe('picked');
      await expect(card(page, rows[48])).toBeFocused();
      await expect(page.locator('.library-card')).toHaveCount(2);
      await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue(prefix);
      const bounds = await card(page, rows[48]).evaluate(el => {
        const a = el.getBoundingClientRect(), b = el.closest('.library-grid').getBoundingClientRect();
        return { top: a.top, bottom: a.bottom, gridTop: b.top, gridBottom: b.bottom,
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      expect(bounds.top).toBeGreaterThanOrEqual(bounds.gridTop - 1);
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.gridBottom + 1);
      expect(bounds.overflow).toBe(false);
      await page.keyboard.press('x');
      await expect.poll(async () => (await saved(request, rows[48].id)).review.flag).toBe('rejected');
      await expect(card(page, rows[49])).toBeFocused();
      await page.keyboard.press('3');
      await expect.poll(async () => (await saved(request, rows[49].id)).review.rating).toBe(3);
      const writes = [];
      page.on('request', req => { if (req.method() === 'PATCH' && new URL(req.url()).pathname.endsWith('/review')) writes.push(req.url()); });
      await page.getByRole('searchbox', { name: 'Search filenames' }).focus();
      await page.keyboard.type('pxu123');
      await expect(page.locator('.library-card')).toHaveCount(0);
      expect(writes).toHaveLength(0);
    } finally { await cleanup(page, request, owned); }
  });
}

test('failed classification preserves successes and reports the failed update', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await importPhotos(request, owned);
    await catalog(page, prefix);
    await card(page, rows[0]).click();
    await card(page, rows[2]).click({ modifiers: ['Shift'] });
    await page.route(`**/api/images/${rows[1].id}/review`, route => route.fulfill({
      status: 503, json: { detail: 'Intentional culling failure' },
    }));
    await page.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect.poll(async () => (await saved(request, rows[2].id)).review.flag).toBe('rejected');
    expect((await saved(request, rows[0].id)).review.flag).toBe('rejected');
    expect((await saved(request, rows[1].id)).review.flag).toBe('unflagged');
    await expect(page.getByText(/Intentional culling failure/)).toBeVisible();
    expect((await (await request.get('/api/images')).json()).filter(row => owned.includes(row.id))).toHaveLength(3);
  } finally { await page.unrouteAll({ behavior: 'wait' }); await cleanup(page, request, owned); }
});
