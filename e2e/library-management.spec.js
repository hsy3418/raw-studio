import { test, expect } from '@playwright/test';
import { purgeOwnedRemoved } from './trash-ui.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root = fileURLToPath(new URL('..', import.meta.url));
test.use({ actionTimeout: 5000 });
// These cases model distinct sources, not duplicate imports. Encode an explicit
// fixture identity while preserving the same decoded pixels and geometry.
function bytes(name) { return execFileSync(root + '.venv/bin/python', ['-c', 'from PIL import Image,PngImagePlugin;import sys;info=PngImagePlugin.PngInfo();info.add_text("test-fixture",sys.argv[1]);Image.new("RGB",(96,64),(70,110,90)).save(sys.stdout.buffer,format="PNG",pnginfo=info)', name]); }
async function imported(request, name) {
  const response = await request.post('/api/images', { multipart: { file: { name, mimeType: 'image/png', buffer: bytes(name) } } });
  expect(response.status()).toBe(201); return response.json();
}
const card = (page, name) => page.locator('.library-card').filter({ hasText: name });
async function picker(page, name, button = 'Add photos') {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button, exact: true }).click();
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST');
  await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: bytes(name) });
  const uploaded = await response; expect(uploaded.status()).toBe(201); return uploaded.json();
}

test('Catalog keeps Add photos after import and reveals the first imported selection', async ({ page, request }) => {
  const owned = [];
  try {
    await page.goto('/'); await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    const first = await picker(page, `management-first-${Date.now()}.png`, 'Import'); owned.push(first);
    await expect(card(page, first.filename)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add photos', exact: true })).toBeVisible();
    const second = await picker(page, `management-second-${Date.now()}.png`); owned.push(second);
    await page.getByRole('button', { name: 'Show imported photos', exact: true }).click();
    await expect(card(page, second.filename)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeEnabled();
  } finally { for (const image of owned) await request.delete(`/api/images/${image.id}`); }
});

test('Catalog removal confirms the browsed image, never the other active Develop photo', async ({ page, request }) => {
  const keep = await imported(request, `management-keep-${Date.now()}.png`);
  const remove = await imported(request, `management-remove-${Date.now()}.png`);
  try {
    await page.goto('/'); await page.getByRole('button', { name: 'Library', exact: true }).click();
    await card(page, keep.filename).click(); await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${keep.filename}`);
    await page.getByRole('button', { name: 'Library', exact: true }).click(); await card(page, remove.filename).click();
    await page.getByRole('button', { name: 'Remove selected', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove from library?', exact: true });
    await expect(dialog).toContainText(remove.filename); await expect(dialog).not.toContainText(keep.filename);
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect((await request.get(`/api/images/${remove.id}`)).status()).toBe(200);
    await page.getByRole('button', { name: 'Remove selected', exact: true }).click();
    await dialog.getByRole('button', { name: 'Remove from library', exact: true }).click();
    await expect(card(page, remove.filename)).toHaveCount(0); expect((await request.get(`/api/images/${keep.id}`)).status()).toBe(200);
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${keep.filename}`);
    await page.reload(); expect((await request.get(`/api/images/${remove.id}`)).status()).toBe(404);
  } finally { for (const image of [keep, remove]) await request.delete(`/api/images/${image.id}`); await purgeOwnedRemoved(request, [keep.id, remove.id]); }
});

test('Catalog first filename fits narrow viewport before any photo auto-scroll', async ({ page, request }, testInfo) => {
  const photo = await imported(request, `management-mobile-${Date.now()}.png`);
  try {
    await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(card(page, photo.filename)).toBeVisible();
    const geometry = await page.locator('.library-filename').first().evaluate(e => ({ bottom: e.getBoundingClientRect().bottom, viewport: innerHeight, scroll: scrollY }));
    await testInfo.attach('filename-before-any-card-action', { body: JSON.stringify(geometry), contentType: 'application/json' });
    expect(geometry.scroll).toBe(0); expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport);
  } finally { await request.delete(`/api/images/${photo.id}`); }
});

test('filtered and folder-mode imports give an explicit Catalog reveal without changing the active Develop image', async ({ page, request }) => {
  const keep = await imported(request, `management-filter-keep-${Date.now()}.png`); const owned = [keep];
  try {
    await page.goto('/'); await page.getByRole('button', { name: 'Library', exact: true }).click();
    await card(page, keep.filename).click(); await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${keep.filename}`);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search filenames' }).fill(keep.filename);
    const hidden = await picker(page, `management-hidden-${Date.now()}.png`); owned.push(hidden);
    await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue(keep.filename);
    await expect(card(page, hidden.filename)).toHaveCount(0);
    await page.getByRole('button', { name: 'Show imported photos', exact: true }).click();
    await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue('');
    await expect(card(page, hidden.filename)).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
    const fromFolder = await picker(page, `management-folder-import-${Date.now()}.png`, 'Import'); owned.push(fromFolder);
    await expect(page.getByRole('region', { name: 'Disk folders', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show imported photos', exact: true }).click();
    await expect(card(page, fromFolder.filename)).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Develop', exact: true }).click();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${keep.filename}`);
  } finally { for (const image of owned) await request.delete(`/api/images/${image.id}`); }
});

test('multi-selection removal preserves non-targets and typing Backspace never opens removal', async ({ page, request }) => {
  const images = [];
  try {
    for (let i=0;i<3;i++) images.push(await imported(request, `management-multi-${i}-${Date.now()}.png`));
    await page.goto('/'); await page.getByRole('button', { name: 'Library', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'Search filenames' });
    await search.fill('management'); await search.press('Backspace'); await expect(page.getByRole('dialog')).toHaveCount(0); await search.fill('');
    await card(page, images[1].filename).click(); await card(page, images[2].filename).click({ modifiers: ['Control'] });
    await page.getByRole('button', { name: 'Remove selected', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove from library?', exact: true });
    await expect(dialog).toContainText(images[1].filename); await expect(dialog).toContainText(images[2].filename); await expect(dialog).not.toContainText(images[0].filename);
    await dialog.getByRole('button', { name: 'Remove from library', exact: true }).click();
    await expect(card(page, images[1].filename)).toHaveCount(0); await expect(card(page, images[2].filename)).toHaveCount(0);
    expect((await request.get(`/api/images/${images[0].id}`)).status()).toBe(200);
  } finally { for (const image of images) await request.delete(`/api/images/${image.id}`); await purgeOwnedRemoved(request, images.map(image => image.id)); }
});

test('mixed import retains success and offers file-specific recovery without Reconnect', async ({ page, request }) => {
  const owned=[];
  try {
    await page.goto('/'); await page.getByRole('button', { name: 'Library', exact: true }).click();
    const name=`management-valid-${Date.now()}.png`;
    const chooser=page.waitForEvent('filechooser'); await page.getByRole('button', { name: 'Add photos', exact: true }).click();
    const success=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST'&&r.status()===201);
    await (await chooser).setFiles([{name,mimeType:'image/png',buffer:bytes(name)},{name:'damaged-management.png',mimeType:'image/png',buffer:Buffer.from('deliberately corrupt image')}]);
    owned.push(await (await success).json());
    await expect(page.getByText(/damaged-management.png.*damaged|damaged-management.png.*unsupported/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reconnect', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show imported photos', exact: true }).click(); await expect(card(page,name)).toHaveAttribute('aria-pressed','true');
    await expect(page.getByRole('button', { name: 'Add photos', exact: true })).toBeEnabled();
  } finally { for (const image of owned) await request.delete(`/api/images/${image.id}`); }
});

test('mobile import feedback does not cover the first photo or its filename', async ({ page, request }, testInfo) => {
  let image;
  try {
    await page.setViewportSize({width:390,height:844}); await page.goto('/');
    await page.getByRole('button',{name:'Library',exact:true}).click();
    image=await picker(page,`management-mobile-import-${Date.now()}.png`);
    await expect(page.getByRole('region',{name:'Import results'})).toBeVisible();
    await expect(card(page,image.filename)).toBeVisible();
    const geometry=await card(page,image.filename).evaluate(e=>{
      const r=e.getBoundingClientRect(), f=e.querySelector('.library-filename').getBoundingClientRect();
      const hit=(r)=>e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      return {cardBottom:r.bottom,filenameBottom:f.bottom,viewport:innerHeight,cardHit:hit(r),filenameHit:hit(f),scroll:scrollY};
    });
    await testInfo.attach('import-feedback-hit-test',{body:JSON.stringify(geometry),contentType:'application/json'});
    expect(geometry.scroll).toBe(0); expect(geometry.filenameBottom).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.cardHit).toBe(true); expect(geometry.filenameHit).toBe(true);
  } finally {if(image)await request.delete(`/api/images/${image.id}`);}
});

test('actual Canon RAW can be imported again through Library and its copy removed without modifying the source', async ({ page, request }) => {
  test.setTimeout(120000);
  const source=root+'test-data/cr2/single/1P5A4470.CR2';
  const hash=async()=>createHash('sha256').update(await fs.readFile(source)).digest('hex');
  const before=await hash(); let image;
  try {
    await page.goto('/'); await page.getByRole('button',{name:'Library',exact:true}).click();
    const chooser=page.waitForEvent('filechooser'); await page.getByRole('button',{name:'Add photos',exact:true}).click();
    const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST',{timeout:90000});
    await (await chooser).setFiles(source); const response=await uploaded; expect(response.status()).toBe(201); image=await response.json();
    await page.getByRole('button',{name:'Show imported photos',exact:true}).click();
    const tile=card(page,'1P5A4470.CR2'); await expect(tile).toHaveAttribute('aria-pressed','true');
    await expect.poll(()=>tile.locator('img').evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
    await page.getByRole('button',{name:'Remove selected',exact:true}).click();
    await page.getByRole('dialog',{name:'Remove from library?',exact:true}).getByRole('button',{name:'Remove from library',exact:true}).click();
    await expect(tile).toHaveCount(0); expect(await hash()).toBe(before);
  } finally { if(image) { await request.delete(`/api/images/${image.id}`); await purgeOwnedRemoved(request, [image.id]); } expect(await hash()).toBe(before); }
});
