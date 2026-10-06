import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5000 });

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  for (const source of [{ width: 1200, height: 100, name: 'panorama' }, { width: 1200, height: 800, name: 'landscape' }]) {
    test(`feedback stays outside ${source.name} and update failure preserves old preview at ${viewport.width}px`, async ({ page, request }, testInfo) => {
      let id, release = () => {}, held = false;
      const evidence = { viewport, source };
      await page.setViewportSize(viewport);
      try {
        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import', exact: true }).click();
        const imported = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST');
        const buffer = execFileSync(root + '.venv/bin/python', ['-c',
          'from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("id",sys.argv[1]);Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),(110,120,130)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',
          randomUUID(), String(source.width), String(source.height)], { timeout: 10000 });
        await (await chooser).setFiles({ name: 'feedback.png', mimeType: 'image/png', buffer });
        const uploaded = await imported;
        expect(uploaded.status()).toBe(201); id = (await uploaded.json()).id;
        await page.getByRole('button', { name: 'Develop', exact: true }).click();
        await page.getByRole('button', { name: 'Frame', exact: true }).click();
        const frame = page.getByRole('dialog', { name: 'Frame photograph', exact: true });
        const crop = frame.getByRole('spinbutton', { name: 'Crop width (%)', exact: true });
        await crop.fill('70'); await crop.press('Enter');
        await frame.getByRole('button', { name: 'Done', exact: true }).click();
        await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Local adjustments', exact: true });
        const canvas = dialog.locator('svg.linear-gradient-canvas');
        await expect(canvas).toHaveAttribute('aria-disabled', 'false');
        const preview = dialog.getByTestId('linear-gradient-preview');
        const previousImage = await preview.getAttribute('src');
        const gate = new Promise(resolve => { release = resolve; });
        await page.route(`**/api/images/${id}/preview`, async route => {
          const body = route.request().postDataJSON();
          if (held || body.frame.crop.width !== 1 || body.local_masks.items.length !== 1) { await route.continue(); return; }
          held = true; await gate;
          await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Preview update failed. '.repeat(60) }) });
        });
        await dialog.getByRole('button', { name: 'Add linear mask', exact: true }).click();
        await expect.poll(() => held).toBe(true);
        const status = dialog.getByRole('status');
        await expect(status).toContainText('Updating');
        const imageRect = await preview.boundingBox(), statusRect = await status.boundingBox();
        const overlap = Math.max(0, Math.min(imageRect.x + imageRect.width, statusRect.x + statusRect.width) - Math.max(imageRect.x, statusRect.x)) *
          Math.max(0, Math.min(imageRect.y + imageRect.height, statusRect.y + statusRect.height) - Math.max(imageRect.y, statusRect.y));
        evidence.status = { imageRect, statusRect, overlap };
        expect.soft(overlap).toBe(0);
        const add = dialog.getByRole('button', { name: 'Add radial mask', exact: true });
        await add.scrollIntoViewIfNeeded();
        const buttonBefore = await add.boundingBox();
        await page.mouse.move(buttonBefore.x + buttonBefore.width / 2, buttonBefore.y + buttonBefore.height / 2);
        await page.mouse.down(); release();
        await expect(dialog.getByRole('alert')).toBeVisible();
        const buttonAfter = await add.boundingBox();
        evidence.button = { before: buttonBefore, after: buttonAfter };
        for (const axis of ['x', 'y', 'width', 'height']) expect.soft(buttonAfter[axis]).toBeCloseTo(buttonBefore[axis], 1);
        expect.soft(await preview.getAttribute('src')).toBe(previousImage);
        // Check actual visible photo area, not just presence of an underlying img.
        const previewVisible = await preview.evaluate(img => {
          const r = img.getBoundingClientRect();
          const viewport = img.closest('.local-mask-scroll').getBoundingClientRect();
          const top = Math.max(r.top, viewport.top), bottom = Math.min(r.bottom, viewport.bottom);
          const hit = document.elementFromPoint(r.x + r.width * .3, (top + bottom) / 2);
          return bottom > top && !!hit && img.closest('.linear-gradient-preview-stage').contains(hit);
        });
        evidence.previousPreviewVisible = previewVisible;
        expect.soft(previewVisible).toBe(true);
        await expect.soft(dialog.getByText('Scroll for details', { exact: true })).toBeVisible();
        await page.mouse.up();
        await expect.poll(async () => (await (await request.get(`/api/images/${id}`)).json()).adjustments.local_masks.items.length).toBe(2);
        const saved = (await (await request.get(`/api/images/${id}`)).json()).adjustments.local_masks.items;
        expect(saved.map(m => m.kind)).toEqual(['linear', 'radial']);
      } finally {
        release(); await page.mouse.up().catch(() => {});
        await page.unrouteAll({ behavior: 'wait' });
        await testInfo.attach('feedback-evidence.json', { body: JSON.stringify(evidence), contentType: 'application/json' });
        await page.goto('about:blank');
        if (id) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
      }
    });
  }
}
