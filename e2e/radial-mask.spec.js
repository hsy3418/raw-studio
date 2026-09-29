import { test, expect } from '@playwright/test';
import { singleExport } from './export-ui.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
test.use({ actionTimeout: 5000 });
const masks = async (request, id) => (await (await request.get(`/api/images/${id}`)).json()).adjustments.local_masks.items;
async function open(page, owned, file) {
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const uploaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/images' && r.request().method() === 'POST', { timeout: 90000 });
  await (await chooser).setFiles(file ?? { name: `radial-${randomUUID()}.png`, mimeType: 'image/png', buffer: execFileSync(python, ['-c', 'from PIL import Image,PngImagePlugin;import sys;info=PngImagePlugin.PngInfo();info.add_text("identity",sys.argv[1]);Image.new("RGB",(240,160),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=info)', randomUUID()]) });
  const response = await uploaded; expect(response.status()).toBe(201); const image = await response.json(); owned.push(image.id);
  await page.getByRole('button', { name: 'Develop', exact: true }).click();
  await page.getByRole('button', { name: 'Local adjustments', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Local adjustments', exact: true });
  await expect(d.getByRole('button', { name: 'Add radial mask', exact: true })).toBeVisible({ timeout: 3000 });
  await d.getByRole('button', { name: 'Add radial mask', exact: true }).click();
  return { image, d };
}
async function cleanup(page, request, owned) {
  await page.unrouteAll({ behavior: 'wait' }); await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}
async function number(d, name, value) { const input = d.getByRole('spinbutton', { name, exact: true }); await input.fill(String(value)); await input.press('Enter'); }
async function parity(page, artifact) {
  const full = await fs.readFile(await artifact.path());
  await page.getByRole('button', { name: '100%', exact: true }).click();
  const region = page.getByTestId('detail-region'); await expect(region).toBeVisible({ timeout: 30000 });
  await expect.poll(() => region.evaluate(i => i.complete && i.naturalWidth > 0)).toBe(true);
  const part = await region.evaluate(i => ({ image: i.src.split(',')[1], x: Number(i.dataset.x), y: Number(i.dataset.y) }));
  expect(execFileSync(python, ['-c', 'import sys,json,base64,io,numpy as np;from PIL import Image;v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v["full"]))).convert("RGB"));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v["image"]))).convert("RGB"));print(bool(np.array_equal(b,a[v["y"]:v["y"]+b.shape[0],v["x"]:v["x"]+b.shape[1]])))'], { input: JSON.stringify({ ...part, full: full.toString('base64') }), timeout: 30000 }).toString().trim()).toBe('True');
}

for (const width of [1366, 390]) test(`radial visible workflow, pointer/keyboard history, cancel, reload and export at ${width}px`, async ({ page, request }) => {
  const owned = []; await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  try {
    const { image, d } = await open(page, owned);
    await expect.poll(() => masks(request, image.id)).toMatchObject([{ kind: 'radial', feather: .5 }]);
    const preview = page.getByTestId('linear-gradient-preview');
    await expect.poll(() => preview.evaluate(i => {
      if (!i.complete || !i.naturalWidth) return 0;
      const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const ctx = c.getContext('2d'); ctx.drawImage(i, 0, 0);
      return ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data[0] - ctx.getImageData(1, 1, 1, 1).data[0];
    })).toBeGreaterThan(20);
    const original = (await masks(request, image.id))[0];
    const handle = d.getByRole('button', { name: 'Resize radial mask top-left', exact: true }); await handle.scrollIntoViewIfNeeded();
    const b = await handle.boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 12, y + 8, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => (await masks(request, image.id))[0].start.x).toBeGreaterThan(original.start.x);
    await expect(handle).toBeFocused(); const dragged = (await masks(request, image.id))[0];
    await page.keyboard.press('ArrowRight'); await expect.poll(async () => (await masks(request, image.id))[0].start.x).toBeGreaterThan(dragged.start.x);
    await d.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(async () => (await masks(request, image.id))[0]).toEqual(dragged);
    await d.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(async () => (await masks(request, image.id))[0]).toEqual(original);
    await handle.scrollIntoViewIfNeeded(); const c = await handle.boundingBox(); await page.mouse.move(c.x+c.width/2,c.y+c.height/2); await page.mouse.down(); await page.mouse.move(c.x+c.width/2+15,c.y+c.height/2+10); await page.keyboard.press('Escape'); await page.mouse.up();
    expect((await masks(request,image.id))[0]).toEqual(original);
    await number(d, 'Radial mask feather (%)', 80); await d.getByRole('checkbox', { name: 'Invert mask', exact: true }).check();
    await expect.poll(async () => (await masks(request,image.id))[0]).toMatchObject({ feather: .8, inverted: true });
    await d.getByRole('button', { name: 'Done', exact: true }).click(); await page.reload();
    expect((await masks(request,image.id))[0]).toMatchObject({ feather: .8, inverted: true });
    const artifact = await singleExport(page, { format: 'png' });
    const values = JSON.parse(execFileSync(python, ['-c', 'from PIL import Image;import json,sys;a=Image.open(sys.argv[1]);print(json.dumps([a.getpixel((120,80))[0],a.getpixel((1,1))[0]]))', await artifact.path()]));
    expect(values[1]-values[0]).toBeGreaterThan(20); await parity(page, artifact);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await cleanup(page, request, owned); }
});

test('radial current export survives a failed autosave without claiming persistence', async ({ page, request }) => {
  const owned=[];
  try {
    const {image,d}=await open(page,owned); await expect.poll(async()=>(await masks(request,image.id)).length).toBe(1);
    await page.route(`**/api/images/${image.id}/adjustments`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Injected radial save failure'})}));
    await number(d,'Radial mask feather (%)',80); await number(d,'Mask exposure (EV)',2); await d.getByRole('button',{name:'Done',exact:true}).click();
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    const sent=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/export/jobs'&&r.method()==='POST');
    const artifact=await singleExport(page,{format:'png'}); const payload=(await sent).postDataJSON();
    expect(payload.items[0].adjustments.local_masks.items[0]).toMatchObject({kind:'radial',feather:.8,exposure:2});
    const values=JSON.parse(execFileSync(python,['-c','from PIL import Image;import json,sys;a=Image.open(sys.argv[1]);print(json.dumps([a.getpixel((120,80))[0],a.getpixel((1,1))[0]]))',await artifact.path()]));
    expect(values[0]-values[1]).toBeGreaterThan(70);
    expect((await masks(request,image.id))[0]).toMatchObject({feather:.5,exposure:1}); await expect(page.getByTestId('save-status')).toHaveText('Save failed');
  } finally { await cleanup(page,request,owned); }
});

test('radial enable, overlay, mixed types, deletion and reset give reversible feedback', async ({ page, request }) => {
  const owned=[];
  try {
    const {image,d}=await open(page,owned); await expect.poll(async()=>(await masks(request,image.id)).length).toBe(1);
    await expect(page.getByTestId('linear-gradient-overlay')).toBeVisible();
    await d.getByRole('checkbox',{name:'Mask enabled',exact:true}).uncheck(); await expect(page.getByTestId('linear-gradient-overlay')).toHaveCount(0);
    await expect.poll(async()=>(await masks(request,image.id))[0].enabled).toBe(false);
    await d.getByRole('checkbox',{name:'Mask enabled',exact:true}).check();
    await d.getByRole('checkbox',{name:'Show mask overlay',exact:true}).uncheck(); await expect(page.getByTestId('linear-gradient-overlay')).toHaveCount(0);
    const name=d.getByRole('textbox',{name:'Mask name',exact:true}); await name.fill('Subject'); await name.press('Enter');
    await d.getByRole('button',{name:'Add linear mask',exact:true}).click(); await expect.poll(async()=>(await masks(request,image.id)).map(m=>m.kind)).toEqual(['radial','linear']);
    await d.getByRole('button',{name:'Delete mask',exact:true}).click(); await expect.poll(async()=>(await masks(request,image.id)).map(m=>m.name)).toEqual(['Subject']);
    await d.getByRole('button',{name:'Reset masks',exact:true}).click(); await expect.poll(()=>masks(request,image.id)).toEqual([]);
    await d.getByRole('button',{name:'Undo',exact:true}).click(); await expect.poll(async()=>(await masks(request,image.id))[0]?.name).toBe('Subject');
  } finally { await cleanup(page,request,owned); }
});

test('actual Canon radial mask survives Frame/reload with exact PNG detail and unchanged originals', async ({ page, request }) => {
  test.setTimeout(180000); const owned = []; const source = root+'test-data/cr2/single/1P5A4470.CR2'; const hash = createHash('sha256').update(await fs.readFile(source)).digest('hex');
  try {
    const { image, d } = await open(page, owned, source); expect(image.is_raw).toBe(true);
    await expect.poll(async () => (await masks(request,image.id)).length).toBe(1); const before = await masks(request,image.id);
    await d.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Frame', exact: true }).click(); const frame=page.getByRole('dialog',{name:'Frame photograph',exact:true});
    await frame.getByRole('button',{name:'Rotate clockwise',exact:true}).click(); await number(frame,'Crop width (%)',30); await number(frame,'Crop height (%)',30); await frame.getByRole('button',{name:'Done',exact:true}).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally'); await page.reload(); expect(await masks(request,image.id)).toEqual(before);
    await parity(page, await singleExport(page,{format:'png'}));
    expect(createHash('sha256').update(await fs.readFile(source)).digest('hex')).toBe(hash);
    const storage=process.env.RAW_STUDIO_TEST_DATA_DIR||root+'.local-data/browser-tests'; expect(createHash('sha256').update(await fs.readFile(`${storage}/${image.id}/original`)).digest('hex')).toBe(hash);
  } finally { await cleanup(page,request,owned); }
});
