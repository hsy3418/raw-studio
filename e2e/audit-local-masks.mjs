// Real synthetic-browser timings and geometry; no fabricated API responses.
import { chromium, request, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const poll = fn => expect.poll(fn, { intervals: [10, 20, 30] });
const root=fileURLToPath(new URL('..',import.meta.url));
const out=path.resolve(process.argv[2]); await fs.mkdir(out,{recursive:true});
const kind = process.argv[3] === 'radial' ? 'radial' : 'linear';
const baseURL=process.env.RAW_STUDIO_URL||'http://127.0.0.1:8000';
const api=await request.newContext({baseURL});const baseline=await(await api.get('/api/images')).json();
const browser=await chromium.launch({headless:true});const owned=[],samples=[],errors=[];
const persist=()=>fs.writeFile(path.join(out,'measurements.json'),JSON.stringify({kind,platform:'Linux headless Chromium, synthetic 1200x800 PNG; not Mac/RAW timing',baselineIds:baseline.map(x=>x.id),samples,errors},null,2));
try{
 for(const viewport of [{width:1366,height:900},{width:1280,height:800},{width:390,height:844}]){
  const context=await browser.newContext({baseURL,viewport});const page=await context.newPage();page.setDefaultTimeout(10000);
  const events=[];page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))events.push({method:r.method(),path:new URL(r.url()).pathname});});page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/');const buffer=execFileSync(root+'.venv/bin/python',['-c','from PIL import Image,PngImagePlugin;import sys;info=PngImagePlugin.PngInfo();info.add_text("identity",sys.argv[1]);Image.new("RGB",(1200,800),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=info)',randomUUID()],{timeout:10000});
  const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();const importing=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');await(await choose).setFiles({name:`mask-audit-${randomUUID()}.png`,mimeType:'image/png',buffer});const imported=await importing;expect(imported.status()).toBe(201);const image=await imported.json();owned.push(image.id);
  await page.getByRole('button',{name:'Develop',exact:true}).click();await expect(page.getByTestId('photo-preview')).toBeVisible();
  const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});const preview=page.getByTestId('linear-gradient-preview');
  const opening=performance.now();await page.getByRole('button',{name:'Local adjustments',exact:true}).click();await expect(preview).toBeVisible();await poll(()=>preview.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);const openMs=performance.now()-opening;
  const before=await preview.getAttribute('src');events.length=0;const started=performance.now();await d.getByRole('button',{name:kind === 'radial' ? 'Add radial mask' : 'Add linear mask',exact:true}).click();await poll(()=>preview.getAttribute('src')).not.toBe(before);await poll(()=>preview.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);const addPreviewMs=performance.now()-started;
  await poll(async()=> (await(await api.get(`/api/images/${image.id}`)).json()).adjustments.local_masks.items.length).toBe(1);const addSavedMs=performance.now()-started;
  const addRequests=[...events];
  const geometry=await d.evaluate(dialog=>{const box=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width,height:r.height,hit:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};};return{dialogScroll:dialog.scrollTop,documentScroll:scrollY,overflow:document.documentElement.scrollWidth>innerWidth,preview:box(dialog.querySelector('[data-testid="linear-gradient-preview"]')),start:box(dialog.querySelector('[data-testid="linear-gradient-start"]')),exposure:box(dialog.querySelector('[aria-label="Mask exposure (EV)"]')),close:box(dialog.querySelector('[aria-label="Close dialog"]'))};});
  await page.screenshot({path:path.join(out,`mask-${viewport.width}.png`),fullPage:true});
  // Repeated edits are committed via the visible numeric input, including debounce.
  const edits=[];for(const ev of [-1.5,-.5]){events.length=0;const old=await preview.getAttribute('src');const start=performance.now();const input=d.getByRole('spinbutton',{name:'Mask exposure (EV)',exact:true});await input.fill(String(ev));await input.press('Enter');await poll(()=>preview.getAttribute('src')).not.toBe(old);await poll(()=>preview.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);edits.push({ev,previewMs:performance.now()-start,requests:[...events]});await poll(async()=> (await(await api.get(`/api/images/${image.id}`)).json()).adjustments.local_masks.items[0].exposure).toBe(ev);}
  const session=await context.newCDPSession(page);await session.send('Performance.enable');const metrics=await session.send('Performance.getMetrics');const heap=metrics.metrics.find(x=>x.name==='JSHeapUsedSize')?.value;
  samples.push({viewport,openMs,addPreviewMs,addSavedMs,addRequests,edits,geometry,jsHeapUsedBytes:heap});await persist();await context.close();
 }
}finally{
 await browser.close();for(const id of owned)expect((await api.delete(`/api/images/${id}`)).status()).toBe(204);
 const after=await(await api.get('/api/images')).json();expect(after.map(x=>x.id).sort()).toEqual(baseline.map(x=>x.id).sort());await persist();await api.dispose();
}
expect(samples).toHaveLength(3);expect(errors).toEqual([]);console.log(`Verified three real mask-workflow samples and original Catalog membership: ${out}`);
