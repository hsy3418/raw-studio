import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
test.use({ actionTimeout: 5000 });

test('two explicit Catalog selections open labeled comparison and return to browsing', async ({ page, request }) => {
  const ids = [], names = [];
  const prefix = `comparison-${randomUUID()}`;
  try {
    for (let n = 0; n < 2; n++) {
      const name = `${prefix}-${n}.png`;
      const response = await request.post('/api/images', { multipart: { file: { name, mimeType: 'image/png', buffer: tiny } } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).id); names.push(name);
    }
    await page.goto('/');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Catalog', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
    await openLibraryFilters(page);
    await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
    const cards = page.locator('.library-card');
    await cards.filter({ hasText: names[0] }).click();
    await cards.filter({ hasText: names[1] }).click({ modifiers: ['Control'] });
    await expect(page.getByRole('button', { name: 'Compare selected', exact: true })).toBeEnabled({ timeout: 1500 });
    await page.getByRole('button', { name: 'Compare selected', exact: true }).click();
    const comparison = page.getByRole('region', { name: 'Photo comparison', exact: true });
    await expect(comparison).toBeVisible();
    await expect(comparison.getByRole('region', { name: 'Left photograph', exact: true })).toContainText(names[0]);
    await expect(comparison.getByRole('region', { name: 'Right photograph', exact: true })).toContainText(names[1]);
    await comparison.getByRole('button', { name: 'Back to Library', exact: true }).click();
    await expect(comparison).toHaveCount(0);
    await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue(prefix);
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
  } finally {
    await page.goto('about:blank');
    for (const id of ids) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
  }
});
