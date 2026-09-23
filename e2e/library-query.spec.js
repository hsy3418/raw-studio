import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Synthetic images and catalog metadata exercise Library behavior, not stack quality.
test.use({ actionTimeout: 8_000 });
const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
const library = page => page.getByRole('region', { name: 'Photo library', exact: true });
const cards = page => library(page).locator('.library-card');
const names = page => cards(page).locator('.library-filename').allTextContents();
function fixture(capture = '') {
  return execFileSync(python, ['-c', `
from PIL import Image
import sys
image=Image.new('RGB',(96,64),(65,95,125))
exif=Image.Exif()
if sys.argv[1]: exif[0x8769]={36867:sys.argv[1],36881:'+00:00'}
image.save(sys.stdout.buffer,format='JPEG',exif=exif)
`, capture]);
}
async function importFixture(request, name, bytes) {
  const response = await request.post('/api/images', { multipart: { file: { name, mimeType: 'image/jpeg', buffer: bytes } } });
  expect(response.status()).toBe(201);
  return response.json();
}
async function cleanup(request, records) {
  for (const record of records) expect((await request.delete(`/api/images/${record.id}`)).status()).toBe(204);
}
async function enterLibrary(page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(library(page)).toBeVisible();
}

test('filename search finds an older photo beyond the first page and resets safely', async ({ page, request }) => {
  test.setTimeout(120_000);
  const records = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const prefix = `query-${Date.now()}`, bytes = fixture();
  try {
    records.push(await importFixture(request, `${prefix}-Needle[1].jpg`, bytes));
    for (let i = 0; i < 50; i++) records.push(await importFixture(request, `${prefix}-other-${String(i).padStart(2, '0')}.jpg`, bytes));
    await enterLibrary(page);
    const search = page.getByRole('searchbox', { name: 'Search filenames', exact: true });
    await search.fill(prefix);
    await expect(cards(page)).toHaveCount(48);
    expect(await names(page)).not.toContain(records[0].filename);
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(cards(page)).toHaveCount(3);
    await search.fill('  ' + records[0].filename.toUpperCase() + '  ');
    await expect(cards(page)).toHaveCount(1);
    expect(await names(page)).toEqual([records[0].filename]);
    await expect(library(page).getByRole('status')).toContainText('Page 1 of 1');
    await expect(library(page).getByRole('status')).toContainText('1 of ');
    await cards(page).first().click();
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeEnabled();
    await search.fill(`${prefix}-absent`);
    await expect(cards(page)).toHaveCount(0);
    await expect(library(page)).toContainText('No photographs match your search and filters.');
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(cards(page)).toHaveCount(48);
    const catalog = await (await request.get('/api/images')).json();
    expect(records.every(record => catalog.some(row => row.id === record.id))).toBe(true);
    expect(errors).toEqual([]);
  } finally { await cleanup(request, records); }
});

test('real EXIF import drives capture sorting, explicit import fallback, and durable query state', async ({ page, request }) => {
  const records = [], prefix = `dates-${Date.now()}`;
  try {
    records.push(await importFixture(request, `${prefix}-z-early.jpg`, fixture('2001:02:03 04:05:06')));
    records.push(await importFixture(request, `${prefix}-a-later.jpg`, fixture('2011:02:03 04:05:06')));
    records.push(await importFixture(request, `${prefix}-m-no-exif.jpg`, fixture()));
    expect(records[0].captured_at).toBe('2001-02-03T04:05:06+00:00');
    expect(records[1].captured_at).toBe('2011-02-03T04:05:06+00:00');
    expect(records[2].captured_at ?? null).toBeNull();
    await enterLibrary(page);
    const search = page.getByRole('searchbox', { name: 'Search filenames', exact: true });
    await openLibraryFilters(page);
    const sort = page.getByRole('combobox', { name: 'Sort by', exact: true });
    await openLibraryFilters(page);
    const direction = page.getByRole('combobox', { name: 'Sort direction', exact: true });
    await search.fill(prefix);
    await sort.selectOption('capture');
    await direction.selectOption('asc');
    await expect.poll(() => names(page)).toEqual(records.map(row => row.filename));
    await direction.selectOption('desc');
    await expect.poll(() => names(page)).toEqual([...records].reverse().map(row => row.filename));
    await sort.selectOption('filename');
    await direction.selectOption('asc');
    const alphabetical = [records[1].filename, records[2].filename, records[0].filename];
    await expect.poll(() => names(page)).toEqual(alphabetical);
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'Originals', exact: true }).check();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(search).toHaveValue(prefix);
    await expect.poll(() => names(page)).toEqual(alphabetical);
    await page.reload();
    await expect(search).toHaveValue(prefix);
    await openLibraryFilters(page);
    await expect(sort).toHaveValue('filename');
    await openLibraryFilters(page);
    await expect(direction).toHaveValue('asc');
    await openLibraryFilters(page);
    await expect(page.getByRole('checkbox', { name: 'Originals', exact: true })).toBeChecked();
    await expect.poll(() => names(page)).toEqual(alphabetical);
    await sort.selectOption('import');
    await expect.poll(() => names(page)).toEqual(records.map(row => row.filename));
    await direction.selectOption('desc');
    await expect.poll(() => names(page)).toEqual([...records].reverse().map(row => row.filename));
    // Editing search text must not invoke Develop's keyboard shortcuts.
    await search.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(library(page)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await cleanup(request, records); }
});

test('combined kind filters use OR and saved-edit filtering uses AND with kind-specific defaults', async ({ page, request }) => {
  test.skip(!!process.env.RAW_STUDIO_URL, 'Synthetic kind metadata is only seeded in runner-owned local test storage');
  const records = [], prefix = `kinds-${Date.now()}`;
  const definitions = [
    ['original-default', 'original', 0], ['original-edited', 'original', 1],
    ['hdr-default', 'hdr', 0], ['hdr-edited', 'hdr', 1],
    ['focus-edited', 'focus', 1], ['noise-edited', 'noise', 1],
  ];
  try {
    const bytes = fixture();
    for (const [name] of definitions) records.push(await importFixture(request, `${prefix}-${name}.jpg`, bytes));
    execFileSync(python, ['-c', `
import json,sys
from pathlib import Path
from uuid import UUID
from raw_studio.storage import load_record, save_record
root=Path(sys.argv[1])/'.local-data/browser-tests'
for entry in json.loads(sys.argv[2]):
    folder=root/str(UUID(entry['id']))
    record=load_record(folder)
    assert record['filename'].startswith(sys.argv[3])
    record['kind']=entry['kind']
    record['adjustments']['tone_mapping']='reinhard' if entry['kind']=='hdr' else 'none'
    record['adjustments']['exposure']=entry['exposure']
    save_record(folder,record)
`, root, JSON.stringify(records.map((row, index) => ({ id: row.id, kind: definitions[index][1], exposure: definitions[index][2] }))), prefix], { cwd: root });
    await enterLibrary(page);
    await page.getByRole('searchbox', { name: 'Search filenames', exact: true }).fill(prefix);
    await expect(cards(page)).toHaveCount(6);
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'HDR', exact: true }).check();
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'Noise', exact: true }).check();
    await expect(cards(page)).toHaveCount(3);
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'Edited only', exact: true }).check();
    await expect.poll(async () => (await names(page)).sort()).toEqual([records[3].filename, records[5].filename].sort());
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'Originals', exact: true }).check();
    await expect(cards(page)).toHaveCount(3);
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'Focus', exact: true }).check();
    await expect(cards(page)).toHaveCount(4);
    await expect(library(page).getByRole('status')).toContainText('4 of ');
    await page.reload();
    await expect(cards(page)).toHaveCount(4);
    await openLibraryFilters(page);
    await expect(page.getByRole('checkbox', { name: 'Edited only', exact: true })).toBeChecked();
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'HDR', exact: true }).uncheck();
    await expect(cards(page)).toHaveCount(3);
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await openLibraryFilters(page);
    await expect(page.getByRole('checkbox', { name: 'Edited only', exact: true })).not.toBeChecked();
    await openLibraryFilters(page);
    for (const label of ['Originals', 'HDR', 'Focus', 'Noise']) await expect(page.getByRole('checkbox', { name: label, exact: true })).not.toBeChecked();
    const catalog = await (await request.get('/api/images')).json();
    expect(records.every(record => catalog.some(row => row.id === record.id))).toBe(true);
  } finally { await cleanup(request, records); }
});

test('saved Develop edits enter and leave Edited only without changing the active photograph', async ({ page, request }) => {
  const records = [], prefix = `saved-query-${Date.now()}`;
  try {
    records.push(await importFixture(request, `${prefix}-target.jpg`, fixture()));
    await enterLibrary(page);
    await page.getByRole('searchbox', { name: 'Search filenames', exact: true }).fill(prefix);
    await cards(page).first().click();
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${records[0].filename}`);
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await openLibraryFilters(page);
    await page.getByRole('checkbox', { name: 'Edited only', exact: true }).check();
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('1');
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(cards(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${records[0].filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('0');
    expect((await (await request.get('/api/images')).json()).some(row => row.id === records[0].id)).toBe(true);
  } finally { await cleanup(request, records); }
});
