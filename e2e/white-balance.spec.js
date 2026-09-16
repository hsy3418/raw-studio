import { test, expect } from '@playwright/test';
import { openGroup } from './ui.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
test.use({ actionTimeout: 5000 });
function fixture() {
  // A declared synthetic neutral patch with a color cast, plus a clipped stripe.
  return execFileSync(python, ['-c', 'import sys; from PIL import Image; im=Image.new("RGB",(800,600),(124,160,140)); im.paste((255,255,255),(700,0,800,600)); im.save(sys.stdout.buffer,format="PNG")']);
}
async function load(page, request) {
  const response = await request.post('/api/images', { multipart: { file: { name: `neutral-cast-${Date.now()}.png`, mimeType: 'image/png', buffer: fixture() } } });
  expect(response.status()).toBe(201);
  const image = await response.json();
  await page.goto('/');
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${image.filename}`);
  return image;
}
async function saved(request, id) {
  return (await (await request.get('/api/images')).json()).find(image => image.id === id).adjustments;
}
async function openPicker(page) {
  await openGroup(page, 'Color');
  const button = page.getByRole('button', { name: 'Pick white balance', exact: true });
  await expect(button).toBeVisible({ timeout: 2000 });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Pick white balance', exact: true });
  const image = dialog.getByTestId('white-balance-preview');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
  return { dialog, image };
}
async function clickPatch(image, x, y) {
  const box = await image.boundingBox();
  await image.page().mouse.click(box.x + box.width * x, box.y + box.height * y);
}
async function cleanup(page, request, image) {
  await page.goto('about:blank');
  if (image) expect((await request.delete(`/api/images/${image.id}`)).status()).toBe(204);
}

for (const width of [1440, 390]) {
  test(`neutral pointer picker changes actual export, persists and resets only WB at ${width}px`, async ({ page, request }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 1000 });
    let image;
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    try {
      image = await load(page, request);
      const { dialog, image: preview } = await openPicker(page);
      await clickPatch(preview, 0.4, 0.5);
      await expect(dialog).not.toBeVisible();
      await expect.poll(async () => (await saved(request, image.id)).white_balance_red).toBeGreaterThan(1);
      const balanced = await saved(request, image.id);
      const response = await request.post(`/api/images/${image.id}/export`, { data: { adjustments: balanced, format: 'png', quality: 95 } });
      expect(response.status()).toBe(200);
      const center = JSON.parse(execFileSync(python, ['-c', 'import sys,io,json; from PIL import Image; print(json.dumps(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB").getpixel((320,300))))'], { input: await response.body() }).toString());
      expect(Math.max(...center) - Math.min(...center)).toBeLessThanOrEqual(1);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(async () => (await saved(request, image.id)).white_balance_red).toBe(1);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await expect.poll(async () => (await saved(request, image.id)).white_balance_red).toBe(balanced.white_balance_red);
      await page.getByRole('slider', { name: 'Highlights', exact: true }).fill('-40');
      await page.getByRole('slider', { name: 'Shadows', exact: true }).fill('30');
      await page.getByRole('slider', { name: 'Warmth', exact: true }).fill('15');
      await expect.poll(async () => (await saved(request, image.id)).temperature).toBe(15);
      await page.reload();
      await expect(page.getByRole('slider', { name: 'Highlights', exact: true })).toHaveValue('-40');
      await expect(page.getByRole('slider', { name: 'Shadows', exact: true })).toHaveValue('30');
      expect((await saved(request, image.id)).white_balance_red).toBe(balanced.white_balance_red);
      await openGroup(page, 'Color');
      await page.getByRole('button', { name: 'Reset white balance', exact: true }).click();
      await expect.poll(async () => (await saved(request, image.id)).white_balance_red).toBe(1);
      const reset = await saved(request, image.id);
      expect(reset.white_balance_blue).toBe(1);
      expect(reset.temperature).toBe(15); expect(reset.highlights).toBe(-40); expect(reset.shadows).toBe(30);
      expect(errors).toEqual([]);
    } finally { await cleanup(page, request, image); }
  });
}

test('picker follows a rotated crop: clipped output patch rejects and a neutral output patch succeeds', async ({ page, request }) => {
  test.setTimeout(60000); let image;
  try {
    image = await load(page, request);
    const frame = { ...image.adjustments.frame, rotation: 90, crop: { x: 0, y: 0.5, width: 1, height: 0.5 } };
    expect((await request.put(`/api/images/${image.id}/adjustments`, { data: { ...image.adjustments, frame } })).status()).toBe(200);
    await page.reload();
    const { dialog, image: preview } = await openPicker(page);
    // The right source stripe becomes the bottom stripe after clockwise rotation.
    await clickPatch(preview, 0.5, 0.9);
    await expect(dialog.getByRole('alert')).toBeVisible();
    expect((await saved(request, image.id)).white_balance_red).toBe(1);
    await clickPatch(preview, 0.5, 0.25);
    await expect(dialog).not.toBeVisible();
    await expect.poll(async () => (await saved(request, image.id)).white_balance_red).toBeGreaterThan(1);
    expect((await saved(request, image.id)).frame).toEqual(frame);
  } finally { await cleanup(page, request, image); }
});

test('closing a pending neutral sample cannot apply a late result to the active photograph', async ({ page, request }) => {
  test.setTimeout(60000); let image, release;
  const gate = new Promise(resolve => { release = resolve; });
  let observed;
  const requested = new Promise(resolve => { observed = resolve; });
  try {
    image = await load(page, request);
    await page.route('**/api/images/*/white-balance', async route => {
      const response = await route.fetch(); // A real successful sample, delayed only for UI cancellation.
      observed(); await gate;
      await route.fulfill({ response }).catch(() => {});
    });
    const { dialog, image: preview } = await openPicker(page);
    await clickPatch(preview, 0.4, 0.5);
    await requested;
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    release(); await page.unroute('**/api/images/*/white-balance');
    await page.waitForTimeout(700);
    expect((await saved(request, image.id)).white_balance_red).toBe(1);
    expect((await saved(request, image.id)).white_balance_blue).toBe(1);
    await page.reload();
    expect((await saved(request, image.id)).white_balance_red).toBe(1);
  } finally { release(); await page.unroute('**/api/images/*/white-balance'); await cleanup(page, request, image); }
});

test('clipped neutral patch is rejected; keyboard sampling can retry without accumulating WB', async ({ page, request }) => {
  test.setTimeout(60000); let image;
  try {
    image = await load(page, request);
    let { dialog, image: preview } = await openPicker(page);
    await clickPatch(preview, 0.94, 0.5);
    await expect(dialog.getByRole('alert')).toBeVisible();
    expect((await saved(request, image.id)).white_balance_red).toBe(1);
    await dialog.getByRole('spinbutton', { name: 'Sample X (%)', exact: true }).fill('40');
    await dialog.getByRole('spinbutton', { name: 'Sample Y (%)', exact: true }).fill('50');
    await dialog.getByRole('button', { name: 'Sample neutral patch', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect.poll(async () => (await saved(request, image.id)).white_balance_red).toBeGreaterThan(1);
    const first = await saved(request, image.id);
    ({ dialog } = await openPicker(page));
    await dialog.getByRole('spinbutton', { name: 'Sample X (%)', exact: true }).fill('40');
    await dialog.getByRole('spinbutton', { name: 'Sample Y (%)', exact: true }).fill('50');
    await dialog.getByRole('button', { name: 'Sample neutral patch', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    expect(await saved(request, image.id)).toEqual(first);
  } finally { await cleanup(page, request, image); }
});
