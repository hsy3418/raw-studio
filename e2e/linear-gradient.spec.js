import { test, expect } from '@playwright/test';
import { singleExport } from './export-ui.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
test.use({ actionTimeout: 5000 });
const dialog = page => page.getByRole('dialog', { name: 'Local adjustments', exact: true });
const saved = async (request, id) => (await (await request.get(`/api/images/${id}`)).json()).adjustments;
const masks = async (request, id) => (await saved(request, id)).local_masks.items;
async function importPhoto(page, owned, file) {
  await page.goto('/');
  const source = file ?? { name: `gradient-${randomUUID()}.png`, mimeType: 'image/png', buffer: execFileSync(python, ['-c', 'from PIL import Image,PngImagePlugin;import sys;info=PngImagePlugin.PngInfo();info.add_text("identity",sys.argv[1]);Image.new("RGB",(240,160),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=info)', randomUUID()], { timeout: 10000 }) };
  const choose = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const uploaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST', { timeout: 90000 });
  await (await choose).setFiles(source);
  const response = await uploaded;
  expect(response.status()).toBe(201);
  const image = await response.json(); owned.push(image.id);
  await page.getByRole('button', { name: 'Develop', exact: true }).click();
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  return image;
}
async function openMasks(page) {
  await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: 'Add linear gradient', exact: true })).toBeEnabled();
  return dialog(page);
}
async function number(d, name, value) {
  const field = d.getByRole('spinbutton', { name, exact: true });
  await field.fill(String(value)); await field.press('Enter');
}
async function closeMasks(page) { await dialog(page).getByRole('button', { name: 'Done', exact: true }).click(); }
async function cleanup(page, request, owned) {
  await page.unrouteAll({ behavior: 'wait' }); await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}
async function photoBands(locator) {
  await expect.poll(() => locator.evaluate(im => im.complete && im.naturalWidth > 0)).toBe(true);
  return locator.evaluate(im => {
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const context = c.getContext('2d'); context.drawImage(im, 0, 0);
    const average = y => { const p = context.getImageData(0, y, c.width, 1).data; let sum = 0; for (let i = 0; i < p.length; i += 4) sum += p[i]; return sum / c.width; };
    return { top: average(Math.floor(c.height * .1)), bottom: average(Math.floor(c.height * .9)) };
  });
}
function fileBands(path) {
  return JSON.parse(execFileSync(python, ['-c', 'from PIL import Image;import numpy as np,json,sys;a=np.asarray(Image.open(sys.argv[1]).convert("RGB"));print(json.dumps({"top":float(a[int(a.shape[0]*.1),:,0].mean()),"bottom":float(a[int(a.shape[0]*.9),:,0].mean()),"size":[a.shape[1],a.shape[0]]}))', path], { encoding: 'utf8', timeout: 30000 }));
}
async function detailEqualsDownload(page, download) {
  const full = await fs.readFile(await download.path());
  await page.getByRole('button', { name: '100%', exact: true }).click();
  const region = page.getByTestId('detail-region'); await expect(region).toBeVisible({ timeout: 30000 });
  await expect.poll(() => region.evaluate(im => im.complete && im.naturalWidth > 0)).toBe(true);
  const capture = await region.evaluate(im => ({ image: im.src.split(',')[1], x: Number(im.dataset.x), y: Number(im.dataset.y) }));
  const equal = execFileSync(python, ['-c', 'import sys,json,base64,io,numpy as np;from PIL import Image;v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v["full"]))).convert("RGB"));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v["image"]))).convert("RGB"));print(bool(np.array_equal(b,a[v["y"]:v["y"]+b.shape[0],v["x"]:v["x"]+b.shape[1]])))'], { input: JSON.stringify({ ...capture, full: full.toString('base64') }), timeout: 30000 }).toString().trim();
  expect(equal).toBe('True'); await page.getByRole('button', { name: 'Fit image', exact: true }).click();
}

test('linear mask changes decoded preview and PNG pixels while global exposure and reset stay independent', async ({ page, request }) => {
  const owned = [];
  try {
    const image = await importPhoto(page, owned); const d = await openMasks(page);
    await d.getByRole('button', { name: 'Add linear gradient', exact: true }).click();
    await expect.poll(async () => (await masks(request, image.id)).length).toBe(1);
    const preview = page.getByTestId('linear-gradient-preview');
    await expect.poll(async () => { const v = await photoBands(preview); return v.bottom - v.top; }).toBeGreaterThan(20);
    expect((await saved(request, image.id)).exposure).toBe(0);
    await closeMasks(page);
    const artifact = await singleExport(page, { format: 'png' }); const bands = fileBands(await artifact.path());
    expect(bands.size).toEqual([240,160]); expect(bands.bottom - bands.top).toBeGreaterThan(20); expect(bands.bottom).toBe(100);
    await detailEqualsDownload(page, artifact);
    await openMasks(page); await d.getByRole('checkbox', { name: 'Invert mask', exact: true }).check();
    await expect.poll(async () => { const v = await photoBands(preview); return v.top - v.bottom; }).toBeGreaterThan(20);
    await d.getByRole('checkbox', { name: 'Mask enabled', exact: true }).uncheck();
    await expect.poll(async () => { const v = await photoBands(preview); return Math.abs(v.top - v.bottom); }).toBeLessThan(1);
    await closeMasks(page); await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.5');
    await expect.poll(async () => (await saved(request,image.id)).exposure).toBe(.5);
    await openMasks(page); await d.getByRole('button', { name: 'Reset masks', exact: true }).click();
    await expect.poll(async () => (await masks(request,image.id)).length).toBe(0);
    expect((await saved(request,image.id)).exposure).toBe(.5);
    await d.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => (await masks(request,image.id)).length).toBe(1);
  } finally { await cleanup(page,request,owned); }
});

for (const width of [1366,390]) test(`real gradient drag commits once, cancels safely and survives frame changes at ${width}px`, async ({ page, request }) => {
  const owned=[]; await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  try {
    const image = await importPhoto(page,owned); const d = await openMasks(page);
    await d.getByRole('button', { name:'Add linear gradient',exact:true }).click();
    await expect.poll(async()=> (await masks(request,image.id)).length).toBe(1);
    const original=(await masks(request,image.id))[0];
    const handle=page.getByTestId('linear-gradient-start'); await handle.scrollIntoViewIfNeeded();
    const box=await handle.boundingBox(); expect(box).not.toBeNull();
    const hit=await handle.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}); expect(hit).toBe(true);
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+30,y-15,{steps:8});
    expect((await masks(request,image.id))[0].start).toEqual(original.start);
    await page.mouse.up();await expect.poll(async()=> (await masks(request,image.id))[0].start.x).toBeGreaterThan(original.start.x);
    await expect(handle).toBeFocused();
    const beforeKey=(await masks(request,image.id))[0].start.x;
    await page.keyboard.press('ArrowRight');
    await expect.poll(async()=> (await masks(request,image.id))[0].start.x).toBeGreaterThan(beforeKey);
    await d.getByRole('button',{name:'Undo',exact:true}).click();
    await expect.poll(async()=> (await masks(request,image.id))[0].start.x).toBe(beforeKey);
    const dragged=(await masks(request,image.id))[0];
    await d.getByRole('button',{name:'Undo',exact:true}).click();await expect.poll(async()=> (await masks(request,image.id))[0].start).toEqual(original.start);
    await d.getByRole('button',{name:'Redo',exact:true}).click();await expect.poll(async()=> (await masks(request,image.id))[0].start).toEqual(dragged.start);
    await handle.scrollIntoViewIfNeeded(); const b=await handle.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+15,b.y+b.height/2+10,{steps:4});await page.keyboard.press('Escape');await page.mouse.up();
    expect((await masks(request,image.id))[0].start).toEqual(dragged.start);
    if(!await d.isVisible()) await openMasks(page);
    const name=d.getByRole('textbox',{name:'Mask name',exact:true});await name.fill('Sky');await name.press('Enter');
    await d.getByRole('button',{name:'Add linear gradient',exact:true}).click();
    await expect.poll(async()=> (await masks(request,image.id)).length).toBe(2);
    await number(d,'Mask exposure (EV)',.5);await closeMasks(page);
    await expect.poll(async()=> (await masks(request,image.id))[1].exposure).toBe(.5);
    const beforeFrame=await masks(request,image.id);
    await page.getByRole('button',{name:'Frame',exact:true}).click();const frame=page.getByRole('dialog',{name:'Frame photograph',exact:true});
    await frame.getByRole('button',{name:'Rotate clockwise',exact:true}).click();await number(frame,'Crop width (%)',70);await frame.getByRole('button',{name:'Done',exact:true}).click();
    await expect.poll(async()=> (await saved(request,image.id)).frame.crop.width).toBe(.7);
    expect(await masks(request,image.id)).toEqual(beforeFrame);
    await page.reload(); await openMasks(page); await expect(d.getByRole('combobox',{name:'Local adjustment',exact:true}).locator('option')).toHaveCount(2);
    expect(await masks(request,image.id)).toEqual(beforeFrame);await closeMasks(page);
    await detailEqualsDownload(page,await singleExport(page,{format:'png'}));
    await page.getByRole('button',{name:'Before',exact:true}).click();await expect(page.getByRole('button',{name:'Local adjustments',exact:true})).toBeDisabled();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  } finally {await cleanup(page,request,owned);}
});

test('failed mask save exports the current draft without falsely claiming it is saved',async({page,request})=>{
  const owned=[];
  try{
    const image=await importPhoto(page,owned);await page.route(`**/api/images/${image.id}/adjustments`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Injected mask save failure'})}));
    const d=await openMasks(page);await d.getByRole('button',{name:'Add linear gradient',exact:true}).click();await closeMasks(page);
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    const sent=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/export/jobs'&&r.method()==='POST');
    const result=await singleExport(page,{format:'png'});const payload=(await sent).postDataJSON();
    expect(payload.items[0].adjustments.local_masks.items).toHaveLength(1);
    const v=fileBands(await result.path());expect(v.bottom-v.top).toBeGreaterThan(20);
    expect(await masks(request,image.id)).toEqual([]);await expect(page.getByTestId('save-status')).toHaveText('Save failed');
  }finally{await cleanup(page,request,owned);}
});

test('local preview failure is explicit and retry recovers without losing masks',async({page,request})=>{
  const owned=[];
  try{
    const image=await importPhoto(page,owned);await page.route(`**/api/images/${image.id}/preview`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Injected mask preview failure'})}));
    const d=await openMasks(page);await expect(d.getByRole('button',{name:'Retry mask preview',exact:true})).toBeVisible();
    await page.unroute(`**/api/images/${image.id}/preview`);await d.getByRole('button',{name:'Retry mask preview',exact:true}).click();
    await expect(page.getByTestId('linear-gradient-preview')).toBeVisible();await d.getByRole('button',{name:'Add linear gradient',exact:true}).click();
    await expect.poll(async()=> (await masks(request,image.id)).length).toBe(1);
  }finally{await cleanup(page,request,owned);}
});

test('actual Canon CR2 retains masks and source bytes with cropped detail/export equality',async({page,request})=>{
  test.setTimeout(180000);const owned=[];const source=root+'test-data/cr2/single/1P5A4470.CR2';const original=await fs.readFile(source);const hash=createHash('sha256').update(original).digest('hex');
  try{
    const image=await importPhoto(page,owned,source);expect(image.is_raw).toBe(true);const d=await openMasks(page);await d.getByRole('button',{name:'Add linear gradient',exact:true}).click();
    await expect.poll(async()=> (await masks(request,image.id)).length).toBe(1);await closeMasks(page);
    await page.getByRole('button',{name:'Frame',exact:true}).click();const frame=page.getByRole('dialog',{name:'Frame photograph',exact:true});await number(frame,'Crop width (%)',30);await number(frame,'Crop height (%)',30);await frame.getByRole('button',{name:'Done',exact:true}).click();
    await expect.poll(async()=> (await saved(request,image.id)).frame.crop.width).toBe(.3);await page.reload();
    expect(await masks(request,image.id)).toHaveLength(1);await detailEqualsDownload(page,await singleExport(page,{format:'png'}));
    expect(createHash('sha256').update(await fs.readFile(source)).digest('hex')).toBe(hash);
    const storage=process.env.RAW_STUDIO_TEST_DATA_DIR||root+'.local-data/browser-tests';expect(createHash('sha256').update(await fs.readFile(`${storage}/${image.id}/original`)).digest('hex')).toBe(hash);
  }finally{await cleanup(page,request,owned);}
});
