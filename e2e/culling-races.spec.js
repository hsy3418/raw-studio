import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
test.use({ actionTimeout: 5000 });
async function photos(request, owned) {
  const prefix = `culling-race-${randomUUID()}`;
  const rows = [];
  for (let n = 0; n < 3; n++) {
    const response = await request.post('/api/images', { multipart: { file: {
      name: `${prefix}-${n}.png`, mimeType: 'image/png', buffer: tiny,
    } } });
    expect(response.status()).toBe(201);
    const row = await response.json(); rows.push(row); owned.push(row.id);
  }
  return { prefix, rows };
}
const card = (page, row) => page.locator('.library-card').filter({ hasText: row.filename });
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
async function cleanup(page, request, owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}

test('self-removing classification keeps next, previous and empty-query focus with auto-advance off', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await photos(request, owned);
    await catalog(page, prefix);
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Flag filter', exact: true }).selectOption('unflagged');
    await expect(page.getByRole('checkbox', { name: 'Auto-advance', exact: true })).not.toBeChecked();
    await card(page, rows[1]).click();
    await page.keyboard.press('p');
    await expect(card(page, rows[1])).toHaveCount(0);
    await expect(card(page, rows[2])).toBeFocused();
    await page.keyboard.press('p');
    await expect(card(page, rows[2])).toHaveCount(0);
    await expect(card(page, rows[0])).toBeFocused();
    await page.keyboard.press('p');
    await expect(page.locator('.library-card')).toHaveCount(0);
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('0 selected');
    await expect(page.getByRole('button', { name: 'Pick', exact: true })).toBeDisabled();
    await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue(prefix);
    await openLibraryFilters(page);
    await expect(page.getByRole('combobox', { name: 'Flag filter', exact: true })).toHaveValue('unflagged');
  } finally { await cleanup(page, request, owned); }
});

test('late classification preserves pending Develop edits and never navigates back', async ({ page, request }) => {
  const owned = [];
  let release;
  try {
    const { prefix, rows } = await photos(request, owned);
    await catalog(page, prefix);
    await card(page, rows[0]).dblclick();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
    await page.route(`**/api/images/${rows[0].id}/adjustments`, route => route.fulfill({ status: 503, json: { detail: 'Intentional pending edit' } }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.7');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Auto-advance', exact: true }).check();
    await card(page, rows[1]).click();
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(`**/api/images/${rows[1].id}/review`, async route => {
      const response = await route.fetch();
      entered(); await gate;
      await route.fulfill({ response });
    });
    await page.keyboard.press('p');
    await started;
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    release();
    await expect(page.getByRole('region', { name: 'Classification results', exact: true })).toContainText('Classifications complete');
    await expect(page.getByRole('button', { name: 'Develop', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('0.7');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    const records = await (await request.get('/api/images')).json();
    expect(records.find(row => row.id === rows[1].id).review.flag).toBe('picked');
    expect(records.find(row => row.id === rows[2].id).review.flag).toBe('unflagged');
    await page.unroute(`**/api/images/${rows[0].id}/adjustments`);
    await page.getByRole('button', { name: 'Retry save', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
  } finally {
    release?.(); await page.unrouteAll({ behavior: 'wait' });
    await cleanup(page, request, owned);
  }
});
