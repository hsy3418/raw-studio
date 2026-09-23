import { test, expect } from '@playwright/test';
import { singleExport } from './export-ui.js';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
test.use({ actionTimeout: 5000 });
function fixture() {
  // Generated noise/edge texture, not a camera photograph or quality benchmark.
  return execFileSync(python, ['-c', `import sys,numpy as np
from PIL import Image
h,w=480,720;y,x=np.indices((h,w));rng=np.random.default_rng(17)
a=np.stack([70+x*70/w,70+y*70/h,80+((x//20)%2)*40],axis=-1)
a+=rng.normal(0,9,a.shape);Image.fromarray(np.clip(a,0,255).astype('uint8')).save(sys.stdout.buffer,format='PNG')`], {timeout:10000,maxBuffer:5*1024*1024});
}
async function upload(page, owned) {
  await page.goto('/');
  await expect(page.getByRole('button', {name:'Import',exact:true})).toBeEnabled();
  const pending = page.waitForResponse(r=>r.url().endsWith('/api/images')&&r.request().method()==='POST');
  const name = `synthetic-detail-tools-${randomUUID()}.png`;
  await page.getByLabel('Import photographs').setInputFiles({name,mimeType:'image/png',buffer:fixture()});
  const response=await pending;expect(response.status()).toBe(201);
  const record=await response.json();owned.push(record.id);
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt',`Edited preview of ${name}`);
  return record;
}
async function saved(request,id) {
  return (await (await request.get('/api/images')).json()).find(r=>r.id===id).adjustments;
}
async function openTools(page) {
  const summary=page.locator('summary').filter({hasText:/^Noise & sharpening$/});
  await expect(summary).toBeVisible({timeout:2000});
  if (!await summary.evaluate(s=>s.parentElement.open)) await summary.click();
}
async function download(page) {
  const result = await singleExport(page, { format: 'png' });
  return {bytes:await fs.readFile(await result.path()),filename:result.suggestedFilename()};
}
async function cleanup(page,request,owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);
}

test('single-frame luminance noise control changes real export and persists without changing other edits',async({page,request})=>{
  const owned=[];
  try {
    const record=await upload(page,owned);
    await openTools(page);
    const before=await download(page);
    await page.getByRole('slider',{name:'Luminance noise reduction',exact:true}).fill('60');
    await expect.poll(async()=>(await saved(request,record.id)).detail.luminance).toBe(60);
    const after=await download(page);
    expect(after.filename).toBe(record.filename.replace('.png','-edited.png'));
    expect(pixelDifference(after.bytes,before.bytes)).toBeGreaterThan(.001);
    await page.reload();await openTools(page);
    await expect(page.getByRole('slider',{name:'Luminance noise reduction',exact:true})).toHaveValue('60');
    await page.getByRole('slider',{name:'Exposure',exact:true}).fill('0.5');
    await expect.poll(async()=>(await saved(request,record.id)).exposure).toBe(.5);
    await page.getByRole('button',{name:'Reset detail',exact:true}).click();
    await expect.poll(async()=>(await saved(request,record.id)).detail.luminance).toBe(0);
    expect((await saved(request,record.id)).exposure).toBe(.5);
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await expect.poll(async()=>(await saved(request,record.id)).detail.luminance).toBe(60);
  } finally {await cleanup(page,request,owned);}
});


function pixelDifference(a,b) {
  return Number(execFileSync(python,['-c',`import sys,json,base64,io,numpy as np
from PIL import Image
v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v[0]))).convert('RGB'));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v[1]))).convert('RGB'));print(float(np.mean(a!=b)))`],{input:JSON.stringify([a.toString('base64'),b.toString('base64')]),timeout:15000}).toString());
}
async function exactDetail(page,bytes) {
  await page.getByRole('button',{name:'100%',exact:true}).click();
  const region=page.getByTestId('detail-region');await expect(region).toBeVisible({timeout:30000});
  await expect.poll(()=>region.evaluate(im=>im.complete&&im.naturalWidth>0)).toBe(true);
  const data=await region.evaluate(im=>({image:im.src.split(',')[1],x:Number(im.dataset.x),y:Number(im.dataset.y)}));
  const equal=execFileSync(python,['-c',`import sys,json,base64,io,numpy as np
from PIL import Image
v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['full']))).convert('RGB'));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['image']))).convert('RGB'));print(bool(np.array_equal(b,a[v['y']:v['y']+b.shape[0],v['x']:v['x']+b.shape[1]])))`],{input:JSON.stringify({...data,full:bytes.toString('base64')}),timeout:30000}).toString().trim();
  expect(equal).toBe('True');
  await page.getByRole('button',{name:'Fit image',exact:true}).click();
}
for(const width of [1440,390]) {
  test(`independent single-frame controls and framed 100% pixels agree with download at ${width}px`,async({page,request})=>{
    test.setTimeout(90000);await page.setViewportSize({width,height:1000});const owned=[];
    try {
      const record=await upload(page,owned);await openTools(page);
      const baseline=(await download(page)).bytes;
      for(const [key,label] of [['luminance','Luminance noise reduction'],['color','Color noise reduction'],['sharpening','Sharpening']]) {
        const value=page.getByRole('spinbutton',{name:label+' value',exact:true});
        await value.fill('75');await value.press('Enter');
        await expect.poll(async()=>(await saved(request,record.id)).detail[key]).toBe(75);
        expect(pixelDifference((await download(page)).bytes,baseline)).toBeGreaterThan(.001);
        await page.getByRole('button',{name:'Reset detail',exact:true}).click();
        await expect.poll(async()=>(await saved(request,record.id)).detail[key]).toBe(0);
      }
      for(const label of ['Luminance noise reduction','Color noise reduction','Sharpening']) {
        const slider=page.getByRole('slider',{name:label,exact:true});await slider.focus();await slider.press('End');
        await expect(slider).toHaveValue('100');
      }
      await page.getByRole('button',{name:'Frame',exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'Frame photograph'});
      await dialog.getByRole('button',{name:'Rotate clockwise',exact:true}).click();
      const crop=dialog.getByRole('spinbutton',{name:'Crop width (%)',exact:true});await crop.fill('70');await crop.press('Enter');
      await dialog.getByRole('button',{name:'Done',exact:true}).click();
      await expect.poll(async()=>(await saved(request,record.id)).frame.crop.width).toBe(.7);
      await exactDetail(page,(await download(page)).bytes);
      await page.getByRole('button',{name:'Before',exact:true}).click();
      for(const label of ['Luminance noise reduction','Color noise reduction','Sharpening']) await expect(page.getByRole('slider',{name:label,exact:true})).toBeDisabled();
      const dims=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);expect(dims[0]).toBeLessThanOrEqual(dims[1]);
    } finally {await cleanup(page,request,owned);}
  });
}

test('single-frame export uses current filters even when saving fails',async({page,request})=>{
  const owned=[];
  try {
    const record=await upload(page,owned);await openTools(page);const baseline=(await download(page)).bytes;
    await page.route('**/api/images/*/adjustments',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Injected save failure'})}));
    await page.getByRole('slider',{name:'Color noise reduction',exact:true}).fill('80');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    const submitted = page.waitForRequest(req => new URL(req.url()).pathname === '/api/export/jobs' && req.method() === 'POST');
    const output=await download(page);expect(pixelDifference(output.bytes,baseline)).toBeGreaterThan(.001);
    const snapshot = (await submitted).postDataJSON();
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]).toMatchObject({ image_id: record.id, edit_source: 'current', adjustments: { detail: { color: 80 } } });
    expect((await saved(request,record.id)).detail.color).toBe(0);
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
  } finally {await cleanup(page,request,owned);}
});

test('actual Canon single-frame filters preserve originals and match cropped lossless detail',async({page,request})=>{
  test.setTimeout(180000);const owned=[];
  const sample=root+'test-data/cr2/single/1P5A4470.CR2';
  test.skip(!await fs.stat(sample).then(()=>true).catch(()=>false),'Supplied Canon fixture missing');
  const original=await fs.readFile(sample);
  try {
    await page.goto('/');
    const pending=page.waitForResponse(r=>r.url().endsWith('/api/images')&&r.request().method()==='POST');
    await page.getByLabel('Import photographs').setInputFiles(sample);
    const response=await pending;expect(response.status()).toBe(201);const record=await response.json();owned.push(record.id);
    await expect(page.getByTestId('photo-preview')).toBeVisible();await openTools(page);
    for(const label of ['Luminance noise reduction','Color noise reduction','Sharpening']) await page.getByRole('slider',{name:label,exact:true}).fill('60');
    await expect.poll(async()=>(await saved(request,record.id)).detail).toEqual({luminance:60,color:60,sharpening:60});
    await page.getByRole('button',{name:'Frame',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Frame photograph'});
    for(const label of ['Crop width (%)','Crop height (%)']) {const v=dialog.getByRole('spinbutton',{name:label,exact:true});await v.fill('30');await v.press('Enter');}
    await dialog.getByRole('button',{name:'Done',exact:true}).click();
    await expect.poll(async()=>(await saved(request,record.id)).frame.crop.width).toBe(.3);
    await page.reload();await openTools(page);await expect(page.getByRole('slider',{name:'Sharpening',exact:true})).toHaveValue('60');
    const output=await download(page);expect(output.filename).toBe('1P5A4470-edited.png');await exactDetail(page,output.bytes);
    expect((await fs.readFile(sample)).equals(original)).toBe(true);
    const storage=process.env.RAW_STUDIO_TEST_DATA_DIR||root+'.local-data/browser-tests';
    expect((await fs.readFile(`${storage}/${record.id}/original`)).equals(original)).toBe(true);
  } finally {await cleanup(page,request,owned);}
});
