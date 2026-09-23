import { test, expect } from '@playwright/test';
import { selectMergeSources } from './ui.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5000 });
function fixture() {
  return execFileSync(root + '.venv/bin/python', ['-c', 'import sys; from PIL import Image; Image.new("RGB",(1200,800),(80,130,95)).save(sys.stdout.buffer,format="PNG")']);
}
async function importPhoto(request, name) {
  const response = await request.post('/api/images', { multipart: { file: { name, mimeType: 'image/png', buffer: fixture() } } });
  expect(response.status()).toBe(201); return response.json();
}
const disclosure = (page, name) => page.locator('summary').filter({ hasText: new RegExp(`^${name}$`) });

test('cached filmstrip is page-bounded, preserves selection visibility and keeps focus through autosave', async ({ page, request }) => {
  test.setTimeout(90000);
  const owned = [], traffic = []; let release;
  try {
    for (let i = 0; i < 30; i++) owned.push(await importPhoto(request, `workspace-film-${Date.now()}-${i}.png`));
    page.on('request', req => { if (new URL(req.url()).pathname.endsWith('/thumbnail')) traffic.push(req.url()); });
    await page.goto('/');
    const list = page.getByTestId('image-list');
    await expect(list.locator('.film-card')).toHaveCount(24);
    await expect.poll(() => list.locator('img').first().evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.waitForTimeout(400);
    expect(traffic.length).toBeLessThanOrEqual(24);
    expect(new Set(traffic.map(url => new URL(url).pathname)).size).toBeLessThanOrEqual(24);
    const first = owned.at(-1);
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${first.filename}`);
    await page.getByRole('button', { name: 'Next photos', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${first.filename}`);
    const boundary = list.getByRole('button', { name: owned[5].filename, exact: true });
    await boundary.click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${owned[5].filename}`);
    await boundary.focus(); await page.keyboard.press('ArrowLeft');
    const selected = list.getByRole('button', { name: owned[6].filename, exact: true });
    await expect(selected).toBeFocused(); await expect(selected).toHaveAttribute('aria-pressed', 'true');
    const geometry = await selected.evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.filmstrip').getBoundingClientRect(); return { left: a.left, right: a.right, containerLeft: b.left, containerRight: b.right }; });
    expect(geometry.left).toBeGreaterThanOrEqual(geometry.containerLeft); expect(geometry.right).toBeLessThanOrEqual(geometry.containerRight);
    let observed; const requested = new Promise(resolve => { observed = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/images/*/adjustments', async route => { const response = await route.fetch(); observed(); await gate; await route.fulfill({ response }).catch(() => {}); });
    const oldURL = await selected.locator('img').getAttribute('src');
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.4');
    await selected.focus(); await selected.evaluate(el => { window.__focusedFilmCard = el; });
    await requested; await expect(selected).toBeFocused();
    release();
    await expect.poll(() => selected.locator('img').getAttribute('src')).not.toBe(oldURL);
    await page.unroute('**/api/images/*/adjustments');
    await expect(selected).toBeFocused();
    expect(await selected.evaluate(el => el === window.__focusedFilmCard)).toBe(true);
    await expect(list.locator('.film-card')).toHaveCount(24);
  } finally {
    release?.(); await page.unroute('**/api/images/*/adjustments'); await page.goto('about:blank');
    for (const image of owned) expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204);
  }
});
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`empty workspace prioritizes real import, not disabled tools at ${viewport.width}px`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    // Explicit empty metadata mock isolates first-use UI from retained test copies.
    await page.route('**/api/images', route => route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue());
    let image;
    try {
      await page.goto('/');
      await expect(page.getByRole('button', { name: 'Open photos', exact: true })).toBeVisible({ timeout: 2000 });
      await expect(page.getByRole('complementary', { name: 'Develop adjustments' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Frame', exact: true })).toHaveCount(0);
      await expect(page.getByText(/working copies/i).first()).toBeVisible();
      const upload = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Open photos', exact: true }).click();
      await (await chooser).setFiles({ name: `workspace-empty-${viewport.width}.png`, mimeType: 'image/png', buffer: fixture() });
      const response = await upload; expect(response.status()).toBe(201); image = await response.json();
      await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${image.filename}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.goto('about:blank'); if (image) expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204); }
  });

  test(`Library offers import and accepts a real file drop without leaving browsing at ${viewport.width}px`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library' })));
    await page.route('**/api/images', route => route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue());
    let image;
    try {
      await page.goto('/');
      const library = page.getByRole('region', { name: 'Photo library', exact: true });
      await expect(library.getByRole('button', { name: 'Open photos', exact: true })).toBeVisible();
      const name = `workspace-drop-${viewport.width}.png`;
      const dataTransfer = await page.evaluateHandle(({ bytes, name }) => { const data = new DataTransfer(); data.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], name, { type: 'image/png' })); return data; }, { bytes: fixture().toString('base64'), name });
      await library.dispatchEvent('dragover', { dataTransfer });
      await expect(library.getByText('Drop photographs to import', { exact: true })).toBeVisible();
      const uploaded = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
      await library.dispatchEvent('drop', { dataTransfer });
      const response = await uploaded; expect(response.status()).toBe(201); image = await response.json();
      await expect(library.getByRole('button').filter({ hasText: name })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await page.unroute('**/api/images'); await page.reload();
      await expect(library.getByRole('button').filter({ hasText: name })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.goto('about:blank'); if (image) expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204); }
  });

  test(`disclosure and Merge keyboard flow retain edits and visible photograph at ${viewport.width}px`, async ({ page, request }, testInfo) => {
    await page.setViewportSize(viewport);
    const peer = await importPhoto(request, `workspace-edit-${viewport.width}-peer.png`);
    const image = await importPhoto(request, `workspace-edit-${viewport.width}.png`);
    try {
      await page.goto('/');
      await expect(page.getByTestId('photo-preview')).toBeVisible();
      await expect(disclosure(page, 'Light')).toBeVisible({ timeout: 2000 });
      await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toBeVisible();
      await expect(page.getByRole('slider', { name: 'Warmth', exact: true })).not.toBeVisible();
      await expect(page.getByRole('button', { name: 'Add point', exact: true })).not.toBeVisible();
      const measurements = () => page.evaluate(() => {
        const image = document.querySelector('[data-testid="photo-preview"]');
        const photo = image.getBoundingClientRect();
        const stage = document.querySelector('.stage').getBoundingClientRect();
        return { enabledVisibleControls: [...document.querySelectorAll('button,input,select')].filter(e => !e.matches(':disabled') && !e.classList.contains('visually-hidden') && e.checkVisibility()).length, photoArea: photo.width * photo.height, photoWidth: photo.width, photoHeight: photo.height, stageArea: stage.width * stage.height, photoCenterUnobscured: document.elementFromPoint(photo.x + photo.width / 2, photo.y + photo.height / 2) === image, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      const collapsed = await measurements();
      expect(collapsed.photoArea).toBeGreaterThan(10000); expect(collapsed.overflow).toBe(false);
      expect(collapsed.photoCenterUnobscured).toBe(true);
      await disclosure(page, 'Color').focus(); await page.keyboard.press('Enter');
      await expect(page.getByRole('slider', { name: 'Warmth', exact: true })).toBeVisible();
      await page.getByRole('slider', { name: 'Warmth', exact: true }).fill('17');
      await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
      await expect.poll(async () => (await (await request.get('/api/images')).json()).find(r => r.id === image.id)?.adjustments.temperature).toBe(17);
      await disclosure(page, 'Levels').click(); await disclosure(page, 'Curves').click();
      const expanded = await measurements(); expect(expanded.enabledVisibleControls).toBeGreaterThan(collapsed.enabledVisibleControls);
      await testInfo.attach('workspace-measurements', { body: JSON.stringify({ viewport, collapsed, expanded, platform: 'Linux Chromium, synthetic photo; not Mac speed evidence' }, null, 2), contentType: 'application/json' });
      await expect(page.getByRole('button', { name: 'Merge', exact: true })).toHaveCount(0);
      await selectMergeSources(page, [image, peer]);
      const merge = page.getByRole('button', { name: 'Merge', exact: true });
      await merge.focus(); await page.keyboard.press('ArrowDown');
      const hdr = page.getByRole('menuitem', { name: 'HDR merge', exact: true });
      await expect(hdr).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('menuitem', { name: 'Focus stack', exact: true })).toBeFocused();
      await page.keyboard.press('Escape'); await expect(merge).toBeFocused();
      await merge.press('ArrowDown'); await page.keyboard.press('Tab');
      await expect(page.getByRole('menuitem')).toHaveCount(0);
      // Catalog removal is now the next real toolbar action; Tab must reach it,
      // then continue to Select all without opening a destructive confirmation.
      await expect(page.getByRole('button', { name: 'Remove selected', exact: true })).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Select all results', exact: true })).toBeFocused();
      await merge.focus(); await merge.press('ArrowDown'); await page.keyboard.press('Shift+Tab');
      await expect(page.getByRole('menuitem')).toHaveCount(0);
      // Compare is the new preceding action; keep exact focus destinations
      // instead of accepting arbitrary focus loss when the menu closes.
      await expect(page.getByRole('button', { name: 'Compare selected', exact: true })).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(page.getByRole('button', { name: 'Edit reuse', exact: true })).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeFocused();
      await merge.focus(); await page.keyboard.press('Space'); await expect(hdr).toBeFocused();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog'); await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
      await expect(merge).toBeFocused();
      await page.getByRole('button', { name: 'Develop', exact: true }).click();
      await page.reload();
      await disclosure(page, 'Color').click();
      await expect(page.getByRole('slider', { name: 'Warmth', exact: true })).toHaveValue('17');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.goto('about:blank'); expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204); expect((await request.delete(`/api/images/${peer.id}`)).status()).toBe(204); }
  });
}
