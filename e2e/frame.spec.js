import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';

const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
// Synthetic rectangular, spatially varying fixture; not camera quality evidence.
function fixture(width = 720, height = 480) {
  return execFileSync(python, ['-c', 'import sys,numpy as np; from PIL import Image; w,h=map(int,sys.argv[1:]); y,x=np.indices((h,w)); a=np.stack([x*200//w+20,y*180//h+30,np.full((h,w),100)],axis=-1).astype("uint8"); Image.fromarray(a).save(sys.stdout.buffer,format="PNG")', String(width), String(height)], { timeout: 10_000 });
}
async function upload(page, request, owned, width = 720, height = 480) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  const name = `synthetic-frame-${randomUUID()}.png`;
  const response = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.getByLabel('Import photographs').setInputFiles({ name, mimeType: 'image/png', buffer: fixture(width, height) });
  const result = await response; expect(result.status()).toBe(201);
  const record = await result.json(); owned.add(record.id);
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${name}`);
  return record;
}
async function number(scope, name, value) {
  const input = scope.getByRole('spinbutton', { name, exact: true });
  await input.fill(String(value)); await input.press('Enter');
}
async function downloadPng(page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export photograph' });
  await dialog.getByLabel('File format').selectOption('png');
  const event = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download image', exact: true }).click();
  const download = await event; expect(await download.failure()).toBeNull();
  const bytes = await fs.readFile(await download.path());
  const info = JSON.parse(execFileSync(python, ['-c', 'import sys,io,json; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB"); print(json.dumps({"size":im.size,"first":im.getpixel((0,0)),"last":im.getpixel((im.width-1,im.height-1))}))'], { input: bytes, timeout: 10_000 }).toString());
  return { ...info, filename: download.suggestedFilename() };
}

test('Frame numeric crop persists, undoes and exports the actual selected source rectangle', async ({ page, request }) => {
  const owned = new Set();
  try {
    const record = await upload(page, request, owned);
    const before = await page.getByTestId('photo-preview').getAttribute('src');
    await expect(page.getByRole('button', { name: 'Frame', exact: true })).toBeVisible({ timeout: 2000 });
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    const tool = page.getByRole('dialog', { name: 'Frame photograph' });
    await number(tool, 'Crop width (%)', 50); await number(tool, 'Crop height (%)', 50);
    await number(tool, 'Crop left (%)', 25); await number(tool, 'Crop top (%)', 25);
    await expect(tool.getByLabel('Framed dimensions')).toContainText('360');
    await tool.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await expect.poll(() => page.getByTestId('photo-preview').getAttribute('src')).not.toBe(before);
    // Decode the displayed JPEG, not just its URL: verify field of view and codec tolerance.
    await expect.poll(async () => {
      const src = await page.getByTestId('photo-preview').getAttribute('src');
      const image = JSON.parse(execFileSync(python, ['-c', 'import sys,io,json; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB"); print(json.dumps({"size":im.size,"first":im.getpixel((0,0)),"last":im.getpixel((im.width-1,im.height-1))}))'], { input: Buffer.from(src.split(',')[1], 'base64'), timeout: 10_000 }).toString());
      return { size: image.size, firstMatches: image.first.every((v,i) => Math.abs(v-[70,75,100][i]) <= 3), lastMatches: image.last.every((v,i) => Math.abs(v-[169,164,100][i]) <= 3) };
    }).toEqual({ size: [360,240], firstMatches: true, lastMatches: true });
    await page.reload();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const result = await downloadPng(page);
    expect(result.size).toEqual([360, 240]);
    expect(result.filename).toBe(record.filename.replace('.png', '-edited.png'));
    expect(result.first).toEqual([70, 75, 100]);
    expect(result.last).toEqual([169, 164, 100]);
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    await tool.getByRole('button', { name: 'Reset frame', exact: true }).click();
    await tool.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await downloadPng(page)).size).toEqual([360, 240]);
    await page.getByRole('button', { name: 'Reset edits', exact: true }).click();
    expect((await downloadPng(page)).size).toEqual([720, 480]);
  } finally {
    for (const id of owned) expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);
  }
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`Frame pointer resize is one undo step and can move without losing the crop at ${viewport.width}px`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    const owned = new Set();
    try {
      const record = await upload(page, request, owned);
      await page.getByRole('button', { name: 'Frame', exact: true }).click();
      const tool = page.getByRole('dialog', { name: 'Frame photograph' });
      const selection = tool.getByTestId('crop-selection');
      await expect(selection).toBeVisible();
      const handle = tool.getByTestId('crop-handle-se');
      await handle.scrollIntoViewIfNeeded();
      const box = await selection.boundingBox(); const corner = await handle.boundingBox();
      const start = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
      // Real mouse path, not an equivalent numeric edit or synthetic DOM event.
      await page.mouse.move(start.x, start.y); await page.mouse.down();
      await page.mouse.move(start.x - box.width * .25, start.y - box.height * .25, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => {
        const rows = await (await request.get('/api/images')).json();
        return rows.find(r => r.id === record.id)?.adjustments.frame?.crop.width;
      }).toBeLessThan(.85);
      const cropped = await tool.getByRole('spinbutton', { name: 'Crop width (%)', exact: true }).inputValue();
      await tool.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(tool.getByRole('spinbutton', { name: 'Crop width (%)', exact: true })).toHaveValue('100');
      await tool.getByRole('button', { name: 'Redo', exact: true }).click();
      await expect(tool.getByRole('spinbutton', { name: 'Crop width (%)', exact: true })).toHaveValue(cropped);
      const moveBox = await selection.boundingBox();
      await page.mouse.move(moveBox.x + moveBox.width * .5, moveBox.y + moveBox.height * .5);
      await page.mouse.down();
      await page.mouse.move(moveBox.x + moveBox.width * .5 + box.width * .1, moveBox.y + moveBox.height * .5 + box.height * .1, { steps: 5 });
      await page.mouse.up();
      await expect.poll(async () => Number(await tool.getByRole('spinbutton', { name: 'Crop left (%)', exact: true }).inputValue())).toBeGreaterThan(5);
      await tool.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
      const output = await downloadPng(page);
      expect(output.size[0]).toBeLessThan(720); expect(output.size[1]).toBeLessThan(480);
      expect(output.first[0]).toBeGreaterThan(20); expect(output.first[1]).toBeGreaterThan(30);
      const rows = await (await request.get('/api/images')).json();
      const crop = rows.find(r => r.id === record.id).adjustments.frame.crop;
      const expected = JSON.parse(execFileSync(python, ['-c', 'import sys,io,json,math; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())); x,y,w,h=map(float,sys.argv[1:]); l=math.floor(x*im.width+1e-9); t=math.floor(y*im.height+1e-9); r=math.ceil((x+w)*im.width-1e-9); b=math.ceil((y+h)*im.height-1e-9); im=im.crop((l,t,r,b)); print(json.dumps({"size":im.size,"first":im.getpixel((0,0)),"last":im.getpixel((im.width-1,im.height-1))}))', ...[crop.x,crop.y,crop.width,crop.height].map(String)], { input: fixture(), timeout: 10_000 }).toString());
      expect({ size: output.size, first: output.first, last: output.last }).toEqual(expected);
      const dimensions = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      expect(dimensions[0]).toBeLessThanOrEqual(dimensions[1]);
    } finally {
      for (const id of owned) expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);
    }
  });
}

test('Frame quarter-turn, flips, locked aspect and straightening have matching output dimensions', async ({ page, request }) => {
  const owned = new Set();
  try {
    await upload(page, request, owned, 480, 720);
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    const tool = page.getByRole('dialog', { name: 'Frame photograph' });
    await tool.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
    await tool.getByRole('button', { name: 'Flip horizontal', exact: true }).click();
    await tool.getByRole('button', { name: 'Done', exact: true }).click();
    const flipped = await downloadPng(page);
    expect(flipped.size).toEqual([720, 480]);
    // Clockwise plus horizontal flip transposes source; compare independent Pillow output.
    const expected = JSON.parse(execFileSync(python, ['-c', 'import sys,io,json; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())).transpose(Image.Transpose.ROTATE_270).transpose(Image.Transpose.FLIP_LEFT_RIGHT); print(json.dumps([im.getpixel((0,0)),im.getpixel((im.width-1,im.height-1))]))'], { input: fixture(480,720), timeout: 10_000 }).toString());
    expect([flipped.first, flipped.last]).toEqual(expected);
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    await tool.getByRole('combobox', { name: 'Crop aspect ratio', exact: true }).selectOption('1:1');
    await tool.getByRole('button', { name: 'Done', exact: true }).click();
    const square = await downloadPng(page);
    expect(Math.abs(square.size[0] - square.size[1])).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    await tool.getByRole('button', { name: 'Reset frame', exact: true }).click();
    await number(tool, 'Straighten angle', 15);
    await tool.getByRole('button', { name: 'Done', exact: true }).click();
    const straight = await downloadPng(page);
    const safe = JSON.parse(execFileSync(python, ['-c', 'import math,json; w,h=480,720; a=math.radians(15); s=min(w/(w*math.cos(a)+h*math.sin(a)),h/(w*math.sin(a)+h*math.cos(a))); print(json.dumps([math.floor(w*s),math.floor(h*s)]))'], { timeout: 10_000 }).toString());
    expect(straight.size).toEqual(safe);
    for (const pixel of [straight.first, straight.last]) expect(Math.min(...pixel)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Frame', exact: true })).toBeDisabled();
  } finally {
    for (const id of owned) expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);
  }
});

test('real Canon CR2 framing saves and exports at the declared dimensions without changing the source', async ({ page, request }) => {
  test.setTimeout(120_000);
  const sample = fileURLToPath(new URL('../test-data/cr2/single/1P5A4470.CR2', import.meta.url));
  test.skip(!await fs.stat(sample).then(() => true).catch(() => false), 'User Canon CR2 fixture not present');
  const original = await fs.readFile(sample);
  let record;
  try {
    await page.goto('/');
    const uploading = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
    await page.getByLabel('Import photographs').setInputFiles(sample);
    const response = await uploading; expect(response.status()).toBe(201); record = await response.json();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Frame', exact: true }).click();
    const tool = page.getByRole('dialog', { name: 'Frame photograph' });
    await number(tool, 'Crop width (%)', 50); await number(tool, 'Crop height (%)', 50);
    await tool.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.reload();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const result = await downloadPng(page);
    const expected = [Math.ceil(record.width / 2), Math.ceil(record.height / 2)];
    expect(result.size).toEqual(expected);
    const rows = await (await request.get('/api/images')).json();
    const saved = rows.find(r => r.id === record.id);
    expect(saved.adjustments.frame.crop).toMatchObject({ width: .5, height: .5 });
    const preview = await request.post(`/api/images/${record.id}/preview`, { data: saved.adjustments });
    expect(preview.ok()).toBeTruthy();
    const rendered = await preview.json();
    expect([rendered.output_width, rendered.output_height]).toEqual(expected);
    expect(Math.max(rendered.width, rendered.height)).toBeLessThanOrEqual(1280);
    const thumb = await request.get(`/api/images/${record.id}/thumbnail`); expect(thumb.ok()).toBeTruthy();
    const thumbSize = JSON.parse(execFileSync(python, ['-c', 'import sys,json,io; from PIL import Image; print(json.dumps(Image.open(io.BytesIO(sys.stdin.buffer.read())).size))'], { input: await thumb.body(), timeout: 10_000 }).toString());
    expect(Math.abs(thumbSize[0] / thumbSize[1] - expected[0] / expected[1])).toBeLessThan(.02);
    expect((await fs.readFile(sample)).equals(original)).toBe(true);
  } finally {
    if (record) expect((await request.delete(`/api/images/${record.id}`)).status()).toBe(204);
  }
});
