import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5_000 });
// Real imports and production CSS. Synthetic images, not RAW-quality fixtures.
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`Library exposes complete clickable thumbnails without auto-scrolling at ${viewport.width}px`, async ({ page, request }, testInfo) => {
    await page.setViewportSize(viewport);
    const bytes = execFileSync(root + '.venv/bin/python', ['-c', 'from PIL import Image; import sys; Image.new("RGB",(96,64),(65,95,125)).save(sys.stdout.buffer,format="PNG")']);
    const records = [], errors = [];
    const prefix = `layout-${Date.now()}-${viewport.width}`;
    page.on('pageerror', error => errors.push(error.message));
    try {
      for (let i = 0; i < 12; i++) {
        const response = await request.post('/api/images', { multipart: { file: { name: `${prefix}-${i}.png`, mimeType: 'image/png', buffer: bytes } } });
        expect(response.status()).toBe(201);
        records.push(await response.json());
      }
      await page.goto('/');
      await page.getByRole('button', { name: 'Library', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
      const grid = page.locator('.library-grid');
      await expect(grid.locator('.library-card')).toHaveCount(records.length);
      await expect.poll(() => grid.locator('img').first().evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
      // No card click/focus/scrollIntoView before this probe: Playwright can mask clipping.
      const measure = () => page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const grid = box('.library-grid'), card = box('.library-card'), hint = box('#library-export-help');
        const x = card.x + card.width / 2, y = card.y + card.height / 2;
        return { gridHeight: grid.height, cardHeight: card.height, cardBottom: card.bottom, gridBottom: grid.bottom, cardTop: card.top, gridTop: grid.top, hintHeight: hint.height, hit: !!document.elementFromPoint(x, y)?.closest('.library-card'), x, y, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      let bounds = await measure();
      console.log('LIBRARY_LAYOUT', JSON.stringify({ viewport, ...bounds }));
      await testInfo.attach('initial-layout', { body: JSON.stringify(bounds, null, 2), contentType: 'application/json' });
      expect(bounds.hintHeight, 'Help text must not consume the photo browsing area').toBeLessThan(65);
      expect(bounds.cardBottom, 'First card must fit inside its scroll container').toBeLessThanOrEqual(bounds.gridBottom);
      expect(bounds.hit, 'First card must be hit-testable without automation scrolling it').toBe(true);
      expect(bounds.overflow).toBe(false);
      const first = grid.locator('.library-card').first();
      // Physical coordinates verify this is a usable surface, not merely an existing DOM node.
      await page.mouse.click(bounds.x, bounds.y);
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await page.reload();
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      bounds = await measure();
      expect(bounds.cardBottom).toBeLessThanOrEqual(bounds.gridBottom);
      expect(bounds.hit).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('library-layout.png'), fullPage: true });
      await testInfo.attach('library-layout', { path: testInfo.outputPath('library-layout.png'), contentType: 'image/png' });
      await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
      await expect(page.getByTestId('photo-preview')).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      for (const record of records) expect((await request.delete(`/api/images/${record.id}`)).status()).toBe(204);
    }
  });
}
