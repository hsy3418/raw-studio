import { test, expect } from '@playwright/test';
import { purgeOwnedRemoved } from './trash-ui.js';
import { randomUUID } from 'node:crypto';

// Synthetic PNGs and an injected HTTP failure, not camera-quality evidence.
const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
test.use({ actionTimeout: 5000 });
test('failed startup reconnects the outing and deletion never opens a hidden catalog photo', async ({ page, request }) => {
  const owned = new Set(), rows = [], previews = [];
  const prefix = `recovery-${randomUUID()}`;
  try {
    for (const filename of [`${prefix}-a.png`, `${prefix}-b.png`, `outside-${randomUUID()}.png`]) {
      const response = await request.post('/api/images', { multipart: { file: { name: filename, mimeType: 'image/png', buffer: tiny } } });
      expect(response.status()).toBe(201);
      const row = await response.json(); rows.push(row); owned.add(row.id);
    }
    await page.addInitScript(({ prefix, id }) => localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'develop', query: prefix, sort: 'filename', direction: 'asc', developId: id })), { prefix, id: rows[0].id });
    let fail = true;
    await page.route('**/api/images', route => fail && route.request().method() === 'GET' ? route.fulfill({ status: 503, json: { detail: 'Intentional startup failure' } }) : route.continue());
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('Intentional startup failure');
    fail = false;
    await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
    const preview = page.getByTestId('photo-preview'), strip = page.getByTestId('image-list');
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
    await expect(strip.locator('.film-card')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Next photograph', exact: true })).toBeEnabled();
    page.on('request', req => { if (/\/api\/images\/[^/]+\/preview/.test(req.url())) previews.push(new URL(req.url()).pathname); });
    for (const [index, row] of rows.slice(0, 2).entries()) {
      await page.getByRole('button', { name: 'Delete selected', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Remove from library?', exact: true });
      await expect(dialog).toContainText(row.filename);
      await dialog.getByRole('button', { name: 'Remove from library', exact: true }).click();
      await expect(dialog).toHaveCount(0); owned.delete(row.id);
      if (index === 0) await expect(preview).toHaveAttribute('alt', `Edited preview of ${rows[1].filename}`);
    }
    await expect(preview).toHaveCount(0);
    await expect(strip.locator('.film-card')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Refresh library', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Refresh library', exact: true })).toBeEnabled();
    await expect(preview).toHaveCount(0);
    await expect(strip.locator('.film-card')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    expect(previews.some(path => path.includes(rows[2].id))).toBe(false);
    expect((await (await request.get('/api/images')).json()).some(row => row.id === rows[2].id)).toBe(true);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await expect(page.locator('.library-card').filter({ hasText: rows[2].filename })).toBeVisible();
  } finally {
    await page.goto('about:blank');
    for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
    await purgeOwnedRemoved(request, rows.map(row => row.id));
  }
});
