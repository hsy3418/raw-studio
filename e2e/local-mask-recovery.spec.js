import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5000 });
for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  for (const source of [{ width: 1200, height: 100, name: 'panorama' }, { width: 800, height: 1200, name: 'portrait' }]) {
    for (const failure of ['http', 'long http', 'decode']) {
      test(`${source.name} Retry remains directly reachable after ${failure} failure at ${viewport.width}px`, async ({ page, request }, testInfo) => {
        let id;
        let locatingRequests = 0;
        await page.setViewportSize(viewport);
        try {
          await page.goto('/');
          const chooser = page.waitForEvent('filechooser');
          await page.getByRole('button', { name: 'Import', exact: true }).click();
          const uploaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST');
          const buffer = execFileSync(root + '.venv/bin/python', ['-c',
            'from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("identity",sys.argv[1]);Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',
            randomUUID(), String(source.width), String(source.height)], { timeout: 10000 });
          await (await chooser).setFiles({ name: `${source.name}-recovery.png`, mimeType: 'image/png', buffer });
          const response = await uploaded;
          expect(response.status()).toBe(201);
          id = (await response.json()).id;
          await page.getByRole('button', { name: 'Develop', exact: true }).click();
          await page.getByRole('button', { name: 'Frame', exact: true }).click();
          const frame = page.getByRole('dialog', { name: 'Frame photograph', exact: true });
          const width = frame.getByRole('spinbutton', { name: 'Crop width (%)', exact: true });
          await width.fill('70'); await width.press('Enter');
          await frame.getByRole('button', { name: 'Done', exact: true }).click();
          await page.route(`**/api/images/${id}/preview`, async route => {
            const body = route.request().postDataJSON();
            if (body.frame.crop.width !== 1 || body.local_masks.items.length) { await route.continue(); return; }
            locatingRequests++;
            if (locatingRequests !== 1) { await route.continue(); return; }
            if (failure !== 'decode') {
              const message = 'Mask preview temporarily unavailable. Please retry.';
              await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: failure === 'long http' ? message.repeat(100) : message }) });
            } else {
              const actual = await route.fetch();
              expect(actual.status()).toBe(200);
              // Explicit fault injection: corrupt only the image transport, not a successful fixture.
              await route.fulfill({ response: actual, json: { ...await actual.json(), image: 'data:image/png;base64,broken' } });
            }
          });
          await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Local adjustments', exact: true });
          await expect(dialog.getByRole('alert')).toBeVisible();
          const retry = dialog.getByRole('button', { name: 'Retry mask preview', exact: true });
          // Check BEFORE locator.click/scrollIntoView can conceal a clipped recovery action.
          const geometry = await retry.evaluate(button => {
            const r = button.getBoundingClientRect();
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            const panel = button.closest('dialog').querySelector('.linear-gradient-preview-panel').getBoundingClientRect();
            return { x, y, width: r.width, height: r.height, hit: button.contains(document.elementFromPoint(x, y)),
              scroll: button.closest('dialog').querySelector('.local-mask-scroll').scrollTop,
              panel: { x: panel.x, y: panel.y, width: panel.width, height: panel.height } };
          });
          await testInfo.attach('recovery-geometry.json', { body: JSON.stringify({ viewport, source, failure, geometry }), contentType: 'application/json' });
          expect(geometry.hit).toBe(true);
          if (viewport.width === 390) expect(geometry.height).toBeGreaterThanOrEqual(44);
          if (failure === 'long http') {
            expect(await dialog.locator('.linear-gradient-preview-error-message').evaluate(p => p.scrollHeight > p.clientHeight)).toBe(true);
          }
          await page.mouse.click(geometry.x, geometry.y);
          await expect(dialog.locator('svg.linear-gradient-canvas')).toHaveAttribute('aria-disabled', 'false');
          await expect(dialog.getByRole('alert')).toHaveCount(0);
          expect(locatingRequests).toBe(2);
          const panel = await dialog.locator('.linear-gradient-preview-panel').boundingBox();
          for (const axis of ['x', 'y', 'width', 'height']) expect(panel[axis]).toBeCloseTo(geometry.panel[axis], 1);
          await dialog.getByRole('button', { name: 'Add radial mask', exact: true }).click();
          await expect.poll(async () => (await (await request.get(`/api/images/${id}`)).json()).adjustments.local_masks.items.length).toBe(1);
          await dialog.getByRole('button', { name: 'Done', exact: true }).click();
        } finally {
          await page.unrouteAll({ behavior: 'wait' });
          await page.goto('about:blank');
          if (id) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
        }
      });
    }
  }
}
