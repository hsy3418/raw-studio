import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
test.use({actionTimeout:5000});

for (const kind of ['linear', 'radial']) test(`a delayed latest locating preview cannot cancel the next active ${kind} drag`,async({page,request})=>{
 let image,release=()=>{};const held=[];
 try{
  await page.goto('/');const buffer=execFileSync(root+'.venv/bin/python',['-c','from PIL import Image,PngImagePlugin;import sys;i=PngImagePlugin.PngInfo();i.add_text("identity",sys.argv[1]);Image.new("RGB",(400,240),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=i)',randomUUID()],{timeout:10000});
  const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');await(await choose).setFiles({name:'preview-race.png',mimeType:'image/png',buffer});const response=await uploaded;expect(response.status()).toBe(201);image=await response.json();
  await page.getByRole('button',{name:'Develop',exact:true}).click();
  // Differentiate locating requests from the normal cropped Develop preview.
  await page.getByRole('button',{name:'Frame',exact:true}).click();const f=page.getByRole('dialog',{name:'Frame photograph',exact:true});const crop=f.getByRole('spinbutton',{name:'Crop width (%)',exact:true});await crop.fill('70');await crop.press('Enter');await f.getByRole('button',{name:'Done',exact:true}).click();
  await page.getByRole('button',{name:'Local adjustments',exact:true}).click();const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});await d.getByRole('button',{name:kind === 'radial' ? 'Add radial mask' : 'Add linear mask',exact:true}).click();
  const settings=async()=> (await(await request.get(`/api/images/${image.id}`)).json()).adjustments;
  await expect.poll(async()=> (await settings()).local_masks.items.length).toBe(1);
  const surface=page.getByRole('region',{name:kind === 'radial' ? 'Radial mask canvas' : 'Linear mask canvas',exact:true});await expect(surface).toHaveAttribute('aria-disabled','false');const preview=page.getByTestId('linear-gradient-preview');await expect.poll(()=>preview.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
  const old=await preview.getAttribute('src');const original=(await settings()).local_masks.items[0];
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(`**/api/images/${image.id}/preview`,async route=>{
   const body=route.request().postDataJSON();
   if(body.frame.crop.width!==1||body.local_masks.items[0]?.exposure!==-1.5){await route.continue();return;}
   const result=await route.fetch();held.push(true);await gate;await route.fulfill({response:result});
  });
  const ev=d.getByRole('spinbutton',{name:'Mask exposure (EV)',exact:true});await ev.fill('-1.5');await ev.press('Enter');await expect.poll(()=>held.length).toBe(1);
  const handle=page.getByTestId('linear-gradient-start');await handle.scrollIntoViewIfNeeded();const b=await handle.boundingBox();expect(b).not.toBeNull();
  await surface.evaluate(svg=>svg.addEventListener('pointerdown',event=>{window.nativeMaskPointer=event.pointerId;},{capture:true,once:true}));
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+30,b.y+b.height/2,{steps:5});
  expect(await surface.evaluate(svg=>svg.hasPointerCapture(window.nativeMaskPointer))).toBe(true);
  expect(Number.isInteger(await page.evaluate(()=>window.nativeMaskPointer))).toBe(true);
  release();await expect.poll(()=>preview.getAttribute('src')).not.toBe(old);await expect.poll(()=>preview.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
  expect(await surface.evaluate(svg=>svg.hasPointerCapture(window.nativeMaskPointer))).toBe(true);
  await page.mouse.up();await expect.poll(async()=> (await settings()).local_masks.items[0].start.x).toBeGreaterThan(original.start.x);
  expect((await settings()).local_masks.items[0].end).toEqual(original.end);
  expect((await settings()).local_masks.items[0].exposure).toBe(-1.5);
  await d.getByRole('button',{name:'Undo',exact:true}).click();await expect.poll(async()=> (await settings()).local_masks.items[0].start).toEqual(original.start);
  expect((await settings()).local_masks.items[0].exposure).toBe(-1.5);
 }finally{release();await page.unrouteAll({behavior:'wait'});await page.goto('about:blank');if(image)expect((await request.delete(`/api/images/${image.id}`,{timeout:120000})).status()).toBe(204);}
});
