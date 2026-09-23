import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

// Synthetic 2x2 PNG: a UI tracer, not RAW or photographic-quality evidence.
const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
test.use({ actionTimeout: 2000 });

test('Edit reuse opens the Copy edits dialog for the active photograph', async ({ page, request }, testInfo) => {
  const ids = [];
  const name = `edit-reuse-${randomUUID()}.png`;
  let failed = false;
  try {
    const response = await request.post('/api/images', {
      multipart: { file: { name, mimeType: 'image/png', buffer: tiny } },
      timeout: 30000,
    });
    expect(response.status()).toBe(201);
    ids.push((await response.json()).id);
    await page.goto('/');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Catalog', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(name);
    await page.locator('.library-card').filter({ hasText: name }).click();
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    const preview = page.getByTestId('photo-preview');
    await expect(preview).toHaveAttribute('alt', `Edited preview of ${name}`);
    await expect.poll(() => preview.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);

    const reuse = page.getByRole('button', { name: 'Edit reuse', exact: true });
    await expect(reuse).toBeVisible({ timeout: 2000 });
    await reuse.click();
    await page.getByRole('menuitem', { name: 'Copy edits', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Copy edits', exact: true })).toBeVisible({ timeout: 2000 });
  } catch (error) {
    failed = true;
    await testInfo.attach('edit-reuse-failure-before-cleanup', {
      body: await page.screenshot({ fullPage: true }), contentType: 'image/png',
    });
    throw error;
  } finally {
    await page.goto('about:blank');
    const cleanup = await Promise.allSettled(ids.map(async id => {
      const response = await request.delete(`/api/images/${id}`, { timeout: 10000 });
      expect(response.status()).toBe(204);
      return { id, status: response.status() };
    }));
    await testInfo.attach('import-cleanup', {
      body: JSON.stringify(cleanup), contentType: 'application/json',
    });
    if (!failed) expect(cleanup.every(result => result.status === 'fulfilled')).toBe(true);
  }
});
