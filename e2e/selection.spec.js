import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const tiny=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==','base64');
test.use({actionTimeout:5000});
async function importRows(request,owned,count=3) {
  const prefix='selection-'+randomUUID();const rows=[];
  for(let n=0;n<count;n++){
    const response=await request.post('/api/images',{multipart:{file:{name:`${prefix}-${String(n).padStart(3, '0')}.png`,mimeType:'image/png',buffer:tiny}}});
    expect(response.status()).toBe(201);const row=await response.json();owned.push(row.id);rows.push(row);
  }
  return {prefix,rows};
}
async function library(page,prefix){
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search filenames'}).fill(prefix);
  await openLibraryFilters(page);
  await page.getByRole('combobox',{name:'Sort by',exact:true}).selectOption('filename');
  await openLibraryFilters(page);
  await page.getByRole('combobox',{name:'Sort direction',exact:true}).selectOption('asc');
}
function card(page,row){return page.locator('.library-card').filter({hasText:row.filename});}
async function cleanup(page,request,owned){await page.goto('about:blank');for(const id of owned)expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);}

test('Library supports toggle/range selection and removes hidden selections before actions',async({page,request})=>{
  const owned=[];
  try{
    const {prefix,rows}=await importRows(request,owned);await library(page,prefix);
    await card(page,rows[0]).click();await card(page,rows[2]).click({modifiers:['Control']});
    await expect(page.getByLabel('Selected photographs',{exact:true})).toHaveText('2 selected',{timeout:2000});
    await expect(card(page,rows[0])).toHaveAttribute('aria-pressed','true');
    await expect(card(page,rows[1])).toHaveAttribute('aria-pressed','false');
    await card(page,rows[0]).click();await card(page,rows[2]).click({modifiers:['Shift']});
    await expect(page.getByLabel('Selected photographs',{exact:true})).toHaveText('3 selected');
    await page.getByRole('searchbox',{name:'Search filenames'}).fill(rows[0].filename);
    await expect(page.getByLabel('Selected photographs',{exact:true})).toHaveText('1 selected');
    await expect(page.getByRole('button',{name:'Merge',exact:true})).toBeDisabled();
    await page.getByRole('button',{name:'Clear selection',exact:true}).click();
    await expect(page.getByLabel('Selected photographs',{exact:true})).toHaveText('0 selected');
  }finally{await cleanup(page,request,owned);}
});

test('Catalog merge seeds each mode, enforces count limits and stays out of folders', async ({ page, request }) => {
  test.setTimeout(120000);
  const owned = [];
  try {
    const { prefix, rows } = await importRows(request, owned, 13);
    const hidden = await importRows(request, owned, 1);
    await library(page, prefix);
    await card(page, rows[0]).click();
    await card(page, rows[2]).click({ modifiers: ['Meta'] });
    for (const mode of ['HDR merge', 'Focus stack', 'Noise stack']) {
      await page.getByRole('button', { name: 'Merge', exact: true }).click();
      await page.getByRole('menuitem', { name: mode, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: mode, exact: true });
      await expect(dialog.getByRole('checkbox', { name: rows[0].filename, exact: true })).toBeChecked();
      await expect(dialog.getByRole('checkbox', { name: rows[2].filename, exact: true })).toBeChecked();
      await expect(dialog.getByRole('checkbox', { name: rows[1].filename, exact: true })).not.toBeChecked();
      await expect(dialog.getByRole('checkbox', { name: hidden.rows[0].filename, exact: true })).toHaveCount(0);
      await expect(dialog.getByLabel('Reference frame', { exact: true })).toHaveValue(rows[2].id);
      await dialog.getByLabel('Reference frame', { exact: true }).selectOption(rows[0].id);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Catalog', exact: true }).click();
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
    await card(page, rows[0]).click(); await card(page, rows[7]).click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Merge', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'HDR merge', exact: true })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Focus stack', exact: true })).toBeEnabled();
    await expect(page.getByRole('menuitem', { name: 'Noise stack', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Select all results', exact: true }).click();
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('13 selected');
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
  } finally { await cleanup(page, request, owned); }
});

test('Develop follows the outing and preserves failed-save edits and Library position', async ({ page, request }) => {
  test.setTimeout(120000);
  const owned = [];
  try {
    const { prefix, rows } = await importRows(request, owned, 30);
    await library(page, prefix);
    await card(page, rows[2]).click();
    await card(page, rows[10]).click({ modifiers: ['Control'] });
    const scroll = await page.locator('.library-grid').evaluate(el => el.scrollTop);
    await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[10].filename}`);
    const strip = page.getByTestId('image-list');
    await expect(strip.locator('.film-card')).toHaveCount(24);
    expect(await strip.locator('.film-card').evaluateAll(elements => elements.map(el => el.title))).toEqual(rows.slice(0, 24).map(row => row.filename));
    await expect(page.getByRole('button', { name: 'Merge', exact: true })).toHaveCount(0);
    await page.route('**/api/images/*/adjustments', route => route.fulfill({ status: 503, json: { detail: 'Intentional saved-edit failure' } }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.4');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
    await expect.poll(() => page.locator('.library-grid').evaluate(el => el.scrollTop)).toBe(scroll);
    await card(page, rows[11]).dblclick();
    await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[10].filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('0.4');
    await page.unroute('**/api/images/*/adjustments');
    await page.getByRole('button', { name: 'Retry save', exact: true }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    await page.getByRole('button', { name: 'Previous photograph', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[9].filename}`);
    await page.getByRole('button', { name: 'Next photograph', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[10].filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('0.4');
    expect((await (await request.get('/api/images')).json()).find(row => row.id === rows[10].id).adjustments.exposure).toBe(0.4);
    await page.reload();
    await expect(strip.locator('.film-card')).toHaveCount(24);
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[10].filename}`);
  } finally { await page.unroute('**/api/images/*/adjustments'); await cleanup(page, request, owned); }
});

for (const width of [1440, 390]) {
  test(`keyboard selection spans pages with bounded cards and visible focus at ${width}px`, async ({ page, request }) => {
    test.setTimeout(120000);
    const owned = [], traffic = [];
    await page.setViewportSize({ width, height: 844 });
    try {
      const { prefix, rows } = await importRows(request, owned, 55);
      await library(page, prefix);
      await expect(page.locator('.library-card')).toHaveCount(48);
      await card(page, rows[0]).click();
      page.on('request', req => { if (new URL(req.url()).pathname.endsWith('/thumbnail')) traffic.push(req.url()); });
      await page.keyboard.press('Shift+End');
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('55 selected');
      await expect(page.locator('.library-card')).toHaveCount(7);
      await expect(card(page, rows[54])).toBeFocused();
      const geometry = await card(page, rows[54]).evaluate(el => {
        const a = el.getBoundingClientRect(), b = el.closest('.library-grid').getBoundingClientRect();
        return { top: a.top, bottom: a.bottom, gridTop: b.top, gridBottom: b.bottom };
      });
      expect(geometry.top).toBeGreaterThanOrEqual(geometry.gridTop - 1);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.gridBottom + 1);
      await page.waitForTimeout(300);
      expect(traffic.length).toBeLessThanOrEqual(7);
      expect(new Set(traffic.map(url => new URL(url).pathname)).size).toBeLessThanOrEqual(7);
      await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
      await page.keyboard.press('Control+Home');
      await expect(card(page, rows[0])).toBeFocused();
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('55 selected');
      await page.keyboard.press('Space');
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('54 selected');
      await page.keyboard.press('Meta+a');
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('55 selected');
      await page.keyboard.press('Escape');
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('0 selected');
      await card(page, rows[0]).click();
      const search = page.getByRole('searchbox', { name: 'Search filenames' });
      await search.focus(); await page.keyboard.press('Control+a');
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('1 selected');
      await page.getByRole('button', { name: 'Select all results', exact: true }).click();
      await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('55 selected');
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await cleanup(page, request, owned); }
  });
}
