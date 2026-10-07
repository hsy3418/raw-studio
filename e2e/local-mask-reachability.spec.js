import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5000 });
const scenarios = [
  { name: 'landscape phone', viewport: { width: 844, height: 390 }, source: [1200, 800] },
  { name: 'portrait photo on phone', viewport: { width: 390, height: 844 }, source: [800, 1200] },
  { name: 'portrait photo on narrow phone', viewport: { width: 320, height: 844 }, source: [800, 1200] },
];
for (const scenario of scenarios) for (const state of ['pending', 'loaded', 'failure', 'long failure']) {
  test(`Add and recovery actions are visible without scrolling: ${scenario.name}, ${state}`, async ({ page, request }, testInfo) => {
    let id, release = () => {}, held = false;
    let finishHeldRoute;
    const heldRouteFinished = new Promise(resolve => { finishHeldRoute = resolve; });
    await page.setViewportSize(scenario.viewport);
    try {
      await page.goto('/');
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Import', exact: true }).click();
      const imported = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST');
      const buffer = execFileSync(root + '.venv/bin/python', ['-c',
        'from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("id",sys.argv[1]);Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),(110,120,130)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',
        randomUUID(), ...scenario.source.map(String)], { timeout: 10000 });
      await (await chooser).setFiles({ name: 'reachable-actions.png', mimeType: 'image/png', buffer });
      const response = await imported;
      expect(response.status()).toBe(201); id = (await response.json()).id;
      await page.getByRole('button', { name: 'Develop', exact: true }).click();
      await page.getByRole('button', { name: 'Frame', exact: true }).click();
      const frame = page.getByRole('dialog', { name: 'Frame photograph', exact: true });
      const crop = frame.getByRole('spinbutton', { name: 'Crop width (%)', exact: true });
      await crop.fill('70'); await crop.press('Enter');
      await frame.getByRole('button', { name: 'Done', exact: true }).click();
      const gate = new Promise(resolve => { release = resolve; });
      await page.route(`**/api/images/${id}/preview`, async route => {
        const data = route.request().postDataJSON();
        if (held || data.frame.crop.width !== 1) { await route.continue(); return; }
        held = true;
        try {
          if (state.includes('failure')) {
            const message = 'Temporary preview failure.';
            await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: state === 'long failure' ? message.repeat(100) : message }) });
          } else {
            const actual = await route.fetch();
            expect(actual.status()).toBe(200);
            if (state === 'pending') await gate;
            await route.fulfill({ response: actual });
          }
        } finally {
          finishHeldRoute();
        }
      });
      await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Local adjustments', exact: true });
      await expect.poll(() => held).toBe(true);
      if (state === 'loaded') await expect(dialog.locator('svg.linear-gradient-canvas')).toHaveAttribute('aria-disabled', 'false');
      if (state.includes('failure')) {
        await expect(dialog.getByRole('alert')).toBeVisible();
        await expect.soft(dialog.getByRole('alert')).toHaveText('Mask preview unavailable.');
      }
      const measurements = [];
      for (const name of ['Add linear mask', 'Add radial mask', 'Add brush mask', ...(state.includes('failure') ? ['Retry mask preview'] : []), 'Close dialog', 'Done']) {
        const button = dialog.getByRole('button', { name, exact: true });
        const m = await button.evaluate(b => {
          const r = b.getBoundingClientRect(), body = b.closest('dialog').querySelector('.local-mask-scroll');
          const inBody = body.contains(b), br = body.getBoundingClientRect();
          const top = inBody ? Math.max(0, br.top) : 0, bottom = inBody ? Math.min(innerHeight, br.bottom) : innerHeight;
          return { top: r.top, bottom: r.bottom, height: r.height, clipTop: top, clipBottom: bottom,
            fullyVisible: r.top >= top - .5 && r.bottom <= bottom + .5,
            hit: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), scrollTop: body.scrollTop };
        });
        measurements.push({ name, ...m });
        expect.soft(m.scrollTop).toBe(0);
        expect.soft(m.fullyVisible, `${name} full target within its viewport`).toBe(true);
        expect.soft(m.hit, `${name} directly hit-testable`).toBe(true);
      }
      await testInfo.attach('reachability.json', { body: JSON.stringify({ scenario, state, measurements }), contentType: 'application/json' });
      if (state === 'long failure') {
        const hint = dialog.getByText('Scroll for details', { exact: true });
        await expect(hint).toBeVisible();
        expect(await hint.evaluate(p => {
          const r = p.getBoundingClientRect(), body = p.closest('.local-mask-scroll').getBoundingClientRect();
          return r.top >= body.top - .5 && r.bottom <= body.bottom + .5;
        })).toBe(true);
        // Begin at the persistent header; Tab naturally reaches the scrollable message.
        await dialog.getByRole('button', { name: 'Close dialog', exact: true }).focus();
        const message = dialog.locator('.linear-gradient-preview-error-message');
        for (let i = 0; i < 8 && !(await message.evaluate(p => p === document.activeElement)); i++) await page.keyboard.press('Tab');
        await expect(message).toBeFocused();
        await page.keyboard.press('PageDown');
        await expect.poll(() => message.evaluate(p => p.scrollTop)).toBeGreaterThan(0);
        await page.keyboard.press('Shift+Tab');
        await expect(dialog.getByRole('button', { name: 'Retry mask preview', exact: true })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(dialog.locator('svg.linear-gradient-canvas')).toHaveAttribute('aria-disabled', 'false');
        await expect(dialog.getByRole('button', { name: 'Add linear mask', exact: true })).toBeFocused();
      } else if (state === 'failure') {
        await expect(dialog.getByText('Scroll for details', { exact: true })).toBeHidden();
      }
      release();
    } finally {
      release();
      // Drain our paused callback before unroute removes interception patterns:
      // a concurrent bypass callback can otherwise auto-continue this request.
      if (held) await heldRouteFinished;
      await page.unrouteAll({ behavior: 'wait' });
      await page.goto('about:blank');
      if (id) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
    }
  });
}
