import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { reuseRows, saved, current, browse, card, develop, reuseMenu, onlyCategories, cleanReuse } from './reuse-helpers.js';

test.use({ actionTimeout: 5000 });

async function cleanupPresets(request, ids) {
  const response = await request.get('/api/presets');
  expect(response.status()).toBe(200);
  const { presets } = await response.json();
  for (const item of presets.filter(preset => ids.includes(preset.id))) expect((await request.delete(`/api/presets/${item.id}?expected_revision=${item.revision}`)).status()).toBe(204);
}
async function newPreset(page, dialog, name, owned) {
  await dialog.getByRole('textbox', { name: 'Preset name', exact: true }).fill(name);
  await onlyCategories(dialog, ['Exposure']);
  const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/presets');
  await dialog.getByRole('button', { name: 'Save preset', exact: true }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const record = await response.json(); owned.push(record.id);
  await expect(dialog.getByRole('combobox', { name: 'Preset', exact: true })).toHaveValue(record.id);
  return record;
}

test('presets save chosen categories, survive reload, rename, export/import, apply and delete safely', async ({ page, request }) => {
  test.setTimeout(120000);
  const images = [], presets = [];
  try {
    const { prefix, rows } = await reuseRows(request, images, 2);
    rows[0] = await saved(request, rows[0], { exposure: 1.2, white_balance_red: 1.6, frame: { ...rows[0].adjustments.frame, rotation: 90 } });
    await browse(page, prefix); await develop(page, rows[0]);
    let dialog = await reuseMenu(page, 'Presets');
    const name = `Landscape ${randomUUID()}`;
    for (const category of ['Exposure', 'White balance', 'Frame']) await expect(dialog.getByRole('checkbox', { name: category, exact: true })).not.toBeChecked();
    const record = await newPreset(page, dialog, name, presets);
    expect(record.transfer.categories).toEqual({ exposure: { exposure: 1.2 } });
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Edit reuse', exact: true })).toBeEnabled();
    dialog = await reuseMenu(page, 'Presets');
    await dialog.getByRole('combobox', { name: 'Preset', exact: true }).selectOption(record.id);
    const renamed = `${name} renamed`;
    await dialog.getByRole('textbox', { name: 'Preset name', exact: true }).fill(renamed);
    await dialog.getByRole('button', { name: 'Rename preset', exact: true }).click();
    await expect.poll(async () => (await (await request.get('/api/presets')).json()).presets.find(item => item.id === record.id)?.name).toBe(renamed);
    const downloadEvent = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export preset', exact: true }).click();
    const download = await downloadEvent;
    expect(await download.failure()).toBeNull();
    const bytes = await fs.readFile(await download.path());
    const portable = JSON.parse(bytes.toString());
    expect(portable).toEqual({ format: 'raw-studio-preset', version: 1, name: renamed, transfer: { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 1.2 } } } });
    const importedResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/presets');
    await dialog.getByLabel('Import preset', { exact: true }).setInputFiles({ name: 'landscape.json', mimeType: 'application/json', buffer: bytes });
    const importedResult = await importedResponse;
    expect(importedResult.ok()).toBe(true);
    const imported = await importedResult.json(); presets.push(imported.id);
    expect(imported.id).not.toBe(record.id);
    expect(imported.transfer).toEqual(portable.transfer);
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await browse(page, prefix, false); await card(page, rows[1]).click();
    dialog = await reuseMenu(page, 'Presets');
    await dialog.getByRole('combobox', { name: 'Preset', exact: true }).selectOption(imported.id);
    await dialog.getByRole('button', { name: 'Apply preset', exact: true }).click();
    const paste = page.getByRole('dialog', { name: 'Paste edits', exact: true });
    await expect(paste).toContainText(renamed);
    await expect(paste).toContainText(rows[1].filename);
    await expect(paste.getByRole('checkbox', { name: 'Exposure', exact: true })).not.toBeChecked();
    await expect(paste.getByRole('button', { name: 'Apply edits', exact: true })).toBeDisabled();
    await paste.getByRole('checkbox', { name: 'Exposure', exact: true }).check();
    await paste.getByRole('button', { name: 'Apply edits', exact: true }).click();
    await expect.poll(async () => (await current(request, rows[1].id)).adjustments.exposure).toBe(1.2);
    expect((await current(request, rows[1].id)).adjustments.white_balance_red).toBe(1);
    expect((await current(request, rows[1].id)).adjustments.frame.rotation).toBe(0);
    dialog = await reuseMenu(page, 'Presets');
    await dialog.getByRole('combobox', { name: 'Preset', exact: true }).selectOption(imported.id);
    await dialog.getByRole('button', { name: 'Delete preset', exact: true }).click();
    let confirmation = page.getByRole('dialog', { name: 'Delete preset?', exact: true });
    await expect(confirmation).toContainText(renamed);
    await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect((await (await request.get('/api/presets')).json()).presets.some(item => item.id === imported.id)).toBe(true);
    await dialog.getByRole('button', { name: 'Delete preset', exact: true }).click();
    confirmation = page.getByRole('dialog', { name: 'Delete preset?', exact: true });
    await confirmation.getByRole('button', { name: 'Delete preset', exact: true }).click();
    await expect.poll(async () => (await (await request.get('/api/presets')).json()).presets.some(item => item.id === imported.id)).toBe(false);
    expect((await (await request.get('/api/presets')).json()).presets.some(item => item.id === record.id)).toBe(true);
  } finally { await cleanupPresets(request, presets); await cleanReuse(page, request, images); }
});

test('invalid, unsupported and oversized preset files show feedback without creating or overwriting presets', async ({ page, request }) => {
  const images = [], presets = [];
  try {
    const { prefix, rows } = await reuseRows(request, images, 1);
    await browse(page, prefix); await develop(page, rows[0]);
    const dialog = await reuseMenu(page, 'Presets');
    const record = await newPreset(page, dialog, `Preserved ${randomUUID()}`, presets);
    const baseline = (await (await request.get('/api/presets')).json()).presets;
    const document = { format: 'raw-studio-preset', version: 1, name: record.name, transfer: record.transfer };
    const invalid = [
      Buffer.from('{invalid json'),
      Buffer.from(JSON.stringify({ ...document, version: 99 })),
      Buffer.from(JSON.stringify({ ...document, transfer: { ...document.transfer, categories: { unknown: { exposure: 1 } } } })),
      Buffer.alloc(65537, 32),
    ];
    for (const [index, buffer] of invalid.entries()) {
      await dialog.getByLabel('Import preset', { exact: true }).setInputFiles({ name: `invalid-${index}.json`, mimeType: 'application/json', buffer });
      await expect(dialog.getByRole('alert')).toBeVisible();
      await expect(dialog.getByRole('alert')).not.toHaveText('');
      expect((await (await request.get('/api/presets')).json()).presets).toEqual(baseline);
    }
  } finally { await cleanupPresets(request, presets); await cleanReuse(page, request, images); }
});
