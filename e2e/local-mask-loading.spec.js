import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5000 });

async function geometry(dialog, name) {
  return dialog.evaluate((d, name) => {
    const box = e => {
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height,
        clientHeight: e.clientHeight, offsetHeight: e.offsetHeight, scrollHeight: e.scrollHeight, scrollTop: e.scrollTop };
    };
    const button = [...d.querySelectorAll('button')].find(b => b.textContent === name);
    return { button: box(button), enabled: !button.matches(':disabled'), sameButton: button === window.loadingAddButton,
      dialog: box(d), body: box(d.querySelector('.local-mask-scroll')),
      panel: box(d.querySelector('.linear-gradient-preview-panel')), preview: box(d.querySelector('svg.linear-gradient-canvas')) };
  }, name);
}

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  for (const kind of ['linear', 'radial', 'brush']) {
    for (const arrival of ['initial', 'loaded control', 'retry']) {
      test(`${kind} Add survives ${arrival} preview arrival at ${viewport.width}px`, async ({ page, request, browser, browserName }, testInfo) => {
        let image, release = () => {}, responseHeld = false, intercepted = 0;
        const evidence = { viewport, kind, arrival, runtime: { node: process.version, platform: process.platform,
          browserName, version: browser.version(), executable: browser.browserType().executablePath() } };
        await page.setViewportSize(viewport);
        try {
          await page.goto('/');
          const chooser = page.waitForEvent('filechooser');
          await page.getByRole('button', { name: 'Import', exact: true }).click();
          const uploaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST');
          const buffer = execFileSync(root + '.venv/bin/python', ['-c',
            'from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("identity",sys.argv[1]);Image.new("RGB",(1200,800),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',
            randomUUID()], { timeout: 10000 });
          await (await chooser).setFiles({ name: 'mask-loading.png', mimeType: 'image/png', buffer });
          const imported = await uploaded;
          expect(imported.status()).toBe(201);
          image = await imported.json();
          expect([image.width, image.height]).toEqual([1200, 800]);
          await page.getByRole('button', { name: 'Develop', exact: true }).click();
          // Whole-source locating requests are distinct from cropped Develop requests.
          await page.getByRole('button', { name: 'Frame', exact: true }).click();
          const frame = page.getByRole('dialog', { name: 'Frame photograph', exact: true });
          const crop = frame.getByRole('spinbutton', { name: 'Crop width (%)', exact: true });
          await crop.fill('70'); await crop.press('Enter');
          await frame.getByRole('button', { name: 'Done', exact: true }).click();
          const gate = new Promise(resolve => { release = resolve; });
          await page.route(`**/api/images/${image.id}/preview`, async route => {
            const body = route.request().postDataJSON();
            if (body.frame.crop.width !== 1 || body.local_masks.items.length || responseHeld) {
              await route.continue(); return;
            }
            intercepted++;
            if (arrival === 'retry' && intercepted === 1) {
              await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Loading regression: temporary preview failure' }) });
              return;
            }
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const actual = await response.json();
            expect(actual.image).toMatch(/^data:image\//);
            evidence.response = { status: response.status(), width: actual.width, height: actual.height };
            responseHeld = true;
            await gate;
            await route.fulfill({ response }); // Real backend bytes, never a fabricated successful preview.
          });
          await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Local adjustments', exact: true });
          const name = `Add ${kind} mask`;
          const button = dialog.getByRole('button', { name, exact: true });
          await button.evaluate(b => { window.loadingAddButton = b; });
          if (arrival === 'retry') {
            await expect(dialog.getByRole('alert')).toHaveText('Mask preview unavailable.');
            await expect(dialog.locator('.linear-gradient-preview-error-message')).toContainText('temporary preview failure');
            evidence.error = await geometry(dialog, name);
            await dialog.getByRole('button', { name: 'Retry mask preview', exact: true }).click();
          }
          await expect.poll(() => responseHeld).toBe(true);
          const svg = dialog.locator('svg.linear-gradient-canvas');
          if (arrival === 'loaded control') {
            release();
            await expect(svg).toHaveAttribute('aria-disabled', 'false');
          } else {
            await expect(svg).toHaveCount(0);
          }
          await expect(button).toBeEnabled();
          await button.scrollIntoViewIfNeeded();
          await page.evaluate(() => {
            window.loadingEvents = [];
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
              document.addEventListener(type, e => {
                const t = e.target;
                window.loadingEvents.push({ type, x: e.clientX, y: e.clientY, tag: t.tagName,
                  text: t.textContent?.slice(0, 100), sameButton: t === window.loadingAddButton, trusted: e.isTrusted });
              }, true);
            }
          });
          evidence.beforeDown = await geometry(dialog, name);
          const rect = evidence.beforeDown.button;
          const point = { x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2) };
          evidence.point = point;
          expect(await button.evaluate((b, p) => b === document.elementFromPoint(p.x, p.y), point)).toBe(true);
          await page.mouse.move(point.x, point.y);
          await page.mouse.down();
          evidence.afterDown = await geometry(dialog, name);
          // Do not wait for readiness before pressing Add: arrival occurs during this native click.
          release();
          await expect(svg).toHaveAttribute('aria-disabled', 'false');
          evidence.beforeUp = await geometry(dialog, name);
          await page.mouse.up(); // Original coordinates: no replay, retargeting or scripted click.
          evidence.events = await page.evaluate(() => window.loadingEvents);
          const saved = async () => {
            const result = await request.get(`/api/images/${image.id}`);
            expect(result.status()).toBe(200);
            return (await result.json()).adjustments.local_masks;
          };
          await expect.poll(async () => (await saved()).items.length).toBe(1);
          evidence.persisted = await saved();
          const expected = kind === 'brush' ? { name: 'Brush mask 1', kind, strokes: [], exposure: 1 } : kind === 'linear'
            ? { name: 'Linear mask 1', kind, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, exposure: -1 }
            : { name: 'Radial mask 1', kind, start: { x: .25, y: .25 }, end: { x: .75, y: .75 }, exposure: 1, feather: .5 };
          expect(evidence.persisted).toEqual({ version: 1, items: [{ id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
            enabled: true, inverted: false, ...expected }] });
          expect(evidence.events.filter(e => e.type === 'click' && e.sameButton && e.trusted)).toHaveLength(1);
          for (const type of ['mousedown', 'mouseup']) {
            expect(evidence.events.find(e => e.type === type)).toMatchObject({ sameButton: true, trusted: true, ...point });
          }
          for (const key of ['dialog', 'panel', 'button']) {
            for (const axis of ['x', 'y', 'width', 'height']) {
              expect(evidence.beforeUp[key][axis]).toBeCloseTo(evidence.afterDown[key][axis], 1);
              if (evidence.error) expect(evidence.error[key][axis]).toBeCloseTo(evidence.beforeUp[key][axis], 1);
            }
          }
          expect(evidence.beforeUp.sameButton).toBe(true);
          expect(evidence.beforeUp.enabled).toBe(true);
          // Closing and reopening reads the saved mask without adding a second one.
          await dialog.getByRole('button', { name: 'Done', exact: true }).click();
          await page.reload();
          await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
          await expect(page.getByRole('textbox', { name: 'Mask name', exact: true })).toHaveValue(expected.name);
          expect(await saved()).toEqual(evidence.persisted);
        } finally {
          release();
          await page.mouse.up().catch(() => {});
          await page.unrouteAll({ behavior: 'wait' });
          await testInfo.attach('loading-evidence.json', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
          await page.goto('about:blank');
          if (image) expect((await request.delete(`/api/images/${image.id}`, { timeout: 120000 })).status()).toBe(204);
        }
      });
    }
  }
}
