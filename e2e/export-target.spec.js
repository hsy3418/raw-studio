import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
// Deliberately different synthetic photographs; not a RAW/color-quality test.
function solidPng(width, height, rgb) {
  return execFileSync(python, ['-c', 'import sys; from PIL import Image; Image.new("RGB", (int(sys.argv[1]), int(sys.argv[2])), tuple(map(int,sys.argv[3:]))).save(sys.stdout.buffer,format="PNG")', String(width), String(height), ...rgb.map(String)], { timeout: 10_000 });
}
async function importPair(page, request, owned) {
  const prefix = `synthetic-export-${randomUUID()}`;
  const names = [`${prefix}-A.png`, `${prefix}-B.png`];
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await page.getByLabel('Import photographs').setInputFiles([
    { name: names[0], mimeType: 'image/png', buffer: solidPng(96, 64, [95, 75, 55]) },
    { name: names[1], mimeType: 'image/png', buffer: solidPng(64, 96, [40, 120, 180]) },
  ]);
  await expect.poll(async () => {
    const rows = (await (await request.get('/api/images')).json()).filter(r => names.includes(r.filename));
    for (const row of rows) owned.add(row.id);
    return rows.length;
  }).toBe(2);
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${names[0]}`);
  return names;
}
async function inspectDownload(download) {
  expect(await download.failure()).toBeNull();
  const bytes = await fs.readFile(await download.path());
  return JSON.parse(execFileSync(python, ['-c', 'import sys,json,io; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB"); print(json.dumps({"size":im.size,"pixel":im.getpixel((0,0))}))'], { input: bytes, timeout: 10_000 }).toString());
}

async function clean(page, request, owned) {
  try {
    await page.unrouteAll({ behavior: 'wait' });
  } finally {
    // Attempt every owned deletion even if another request fails.
    const results = await Promise.all([...owned].map(async id => {
      try { return { id, status: (await request.delete(`/api/images/${id}`)).status() }; }
      catch (error) { return { id, error: String(error) }; }
    }));
    expect(results.filter(result => result.status !== 204)).toEqual([]);
  }
}

test('Library selection cannot export the previous Develop photo; explicit opening downloads the right pixels', async ({ page, request }) => {
  const owned = new Set();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let releaseSave;
  const saving = new Promise(resolve => { releaseSave = resolve; });
  try {
    const [a, b] = await importPair(page, request, owned);
    await page.route('**/api/images/*/adjustments', async route => { await saving; await route.continue(); });
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: b, exact: false }).click();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await expect(page.getByText('To export, open a photograph in Develop.', { exact: true })).toBeVisible();
    // Browsing must not silently replace the active edit or its unsaved adjustments.
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${a}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1');
    await expect(page.getByTestId('save-status')).not.toHaveText('Saved locally');
    releaseSave();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.reload();
    await expect(page.getByRole('button', { name: b, exact: false })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    // A retained but filtered-out browse selection must not become an export target.
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill('no-such-export-fixture');
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    // Query-hidden selections are discarded, not silently resurrected.
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: b, exact: false }).click();
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${b}`);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export photograph' });
    await expect(dialog).toContainText(b);
    await expect(dialog).not.toContainText(a);
    await dialog.getByLabel('File format').selectOption('png');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download image', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(b.replace('.png', '-edited.png'));
    const image = await inspectDownload(download);
    expect(image.size).toEqual([64, 96]);
    image.pixel.forEach((value, i) => expect(Math.abs(value - [40, 120, 180][i])).toBeLessThanOrEqual(1));
    expect(errors).toEqual([]);
  } finally {
    releaseSave();
    await clean(page, request, owned);
  }
});

// Controlled failure/delay injection; exports still render through the real backend.
test('export snapshots live edits after a save failure and locks navigation until its download completes', async ({ page, request }) => {
  const owned = new Set();
  let releaseExport;
  const release = new Promise(resolve => { releaseExport = resolve; });
  let responseReady = false;
  let responseError;
  try {
    const [a, b] = await importPair(page, request, owned);
    await page.route('**/api/images/*/adjustments', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Injected save failure' }) }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    const rows = await (await request.get('/api/images')).json();
    expect(rows.find(r => r.filename === a).adjustments.exposure).toBe(0);
    let exportBody;
    await page.route('**/api/images/*/export', async route => {
      exportBody = route.request().postDataJSON();
      try {
        const response = await route.fetch({ timeout: 10_000 });
        responseReady = true;
        await release;
        await route.fulfill({ response });
      } catch (error) {
        responseError = String(error);
        await route.abort();
      }
    });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export photograph' });
    await expect(dialog).toContainText(a);
    await dialog.getByLabel('File format').selectOption('png');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download image', exact: true }).click();
    await expect.poll(() => responseError ?? responseReady, { timeout: 15_000 }).toBe(true);
    expect(exportBody.adjustments.exposure).toBe(1);
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    // Native modal makes the background inert; no simulated JS click bypass.
    await expect(page.getByRole('button', { name: 'Library', exact: true }).click({ timeout: 300 })).rejects.toThrow();
    await expect(dialog).toContainText(a);
    releaseExport();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(a.replace('.png', '-edited.png'));
    const image = await inspectDownload(download);
    expect(image.size).toEqual([96, 64]);
    image.pixel.forEach((value, i) => expect(value).toBeGreaterThan([95, 75, 55][i]));
    await expect(dialog).not.toBeVisible();
    // Exporting current edits must not falsely mark failed persistence as saved.
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    await page.unroute('**/api/images/*/adjustments');
    await page.getByRole('button', { name: 'Retry save' }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: b, exact: false }).click();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${a}`);
  } finally {
    releaseExport();
    await clean(page, request, owned);
  }
});

test('empty catalog has no export target in either workspace (mocked empty metadata response)', async ({ page }) => {
  await page.route('**/api/images', route => route.fulfill({ json: [] }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await expect(page.getByText('To export, open a photograph in Develop.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
});
