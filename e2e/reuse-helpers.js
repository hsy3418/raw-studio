import { openLibraryFilters } from './ui.js';
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = path.join(root, '.venv/bin/python');
const storage = process.env.RAW_STUDIO_TEST_DATA_DIR || path.join(root, '.local-data/browser-tests');
export function syntheticPng(width = 96, height = 64, rgb = [65, 90, 110]) {
  return execFileSync(python, ['-c', 'import sys; from PIL import Image; Image.new("RGB",tuple(map(int,sys.argv[1:3])),tuple(map(int,sys.argv[3:]))).save(sys.stdout.buffer,format="PNG")', String(width), String(height), ...rgb.map(String)], { timeout: 10000 });
}
export async function reuseRows(request, owned, count = 3) {
  const prefix = `reuse-${randomUUID()}`;
  const rows = [];
  for (let i = 0; i < count; i++) {
    const content = syntheticPng(i === 1 ? 64 : 96, i === 1 ? 96 : 64);
    const response = await request.post('/api/images', { multipart: { file: { name: `${prefix}-${i}.png`, mimeType: 'image/png', buffer: content } } });
    expect(response.status()).toBe(201);
    const row = await response.json();
    owned.push(row.id);
    rows.push(row);
    if (!process.env.RAW_STUDIO_URL || process.env.RAW_STUDIO_TEST_DATA_DIR) {
      expect(createHash('sha256').update(await fs.readFile(path.join(storage, row.id, 'original'))).digest('hex')).toBe(createHash('sha256').update(content).digest('hex'));
    }
  }
  return { prefix, rows };
}
export async function saved(request, row, patch) {
  const result = await request.put(`/api/images/${row.id}/adjustments`, { data: { ...row.adjustments, ...patch } });
  expect(result.status()).toBe(200);
  return result.json();
}
export async function current(request, id) {
  const response = await request.get(`/api/images/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}
export async function browse(page, prefix, navigate = true) {
  if (navigate) await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
}
export function card(page, row) { return page.locator('.library-card').filter({ hasText: row.filename }); }
export async function develop(page, row) {
  await card(page, row).click();
  await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${row.filename}`);
  await expect.poll(() => page.getByTestId('photo-preview').evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
}
export async function reuseMenu(page, action) {
  await page.getByRole('button', { name: 'Edit reuse', exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
  return page.getByRole('dialog', { name: action, exact: true });
}
export async function onlyCategories(container, categories) {
  for (const checkbox of await container.getByRole('checkbox').all()) await checkbox.uncheck();
  for (const name of categories) await container.getByRole('checkbox', { name, exact: true }).check();
}
export async function copyCategories(page, categories) {
  const dialog = await reuseMenu(page, 'Copy edits');
  await onlyCategories(dialog, categories);
  await dialog.getByRole('button', { name: 'Copy selected categories', exact: true }).click();
  await expect(dialog).not.toBeVisible();
}
export async function pasteCategories(page, categories) {
  const dialog = await reuseMenu(page, 'Paste edits');
  await onlyCategories(dialog, categories);
  await dialog.getByRole('button', { name: 'Apply edits', exact: true }).click();
  return page.getByRole('region', { name: 'Edit reuse results', exact: true });
}
export async function decodedExport(request, row) {
  const response = await request.post(`/api/images/${row.id}/export`, { data: { adjustments: row.adjustments, format: 'png', quality: 95 } });
  expect(response.status()).toBe(200);
  return JSON.parse(execFileSync(python, ['-c', 'import sys,io,json; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB"); print(json.dumps({"size":im.size,"pixel":im.getpixel((0,0))}))'], { input: await response.body(), timeout: 10000 }).toString());
}
export async function originalHashes(ids) {
  if (process.env.RAW_STUDIO_URL && !process.env.RAW_STUDIO_TEST_DATA_DIR) return null;
  return Promise.all(ids.map(async id => [id, createHash('sha256').update(await fs.readFile(path.join(storage, id, 'original'))).digest('hex')]));
}
export async function cleanReuse(page, request, owned) {
  await page.unrouteAll({ behavior: 'wait' });
  await page.goto('about:blank');
  const results = [];
  for (const id of owned) results.push({ id, status: (await request.delete(`/api/images/${id}`, { timeout: 120000 })).status() });
  expect(results.filter(result => result.status !== 204)).toEqual([]);
}
