import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
test.use({actionTimeout:5000});
test('mobile panorama endpoint movement never silently translates both endpoints',async({page,request})=>{
 let image;
 try{
  await page.setViewportSize({width:390,height:844});await page.goto('/');
  const buffer=execFileSync(root+'.venv/bin/python',['-c','from PIL import Image;import sys;Image.new("RGB",(3600,1200),(90,110,100)).save(sys.stdout.buffer,format="PNG")'],{timeout:10000});
  const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');await(await choose).setFiles({name:`panorama-${randomUUID()}.png`,mimeType:'image/png',buffer});const response=await uploaded;expect(response.status()).toBe(201);image=await response.json();
  await page.getByRole('button',{name:'Develop',exact:true}).click();await page.getByRole('button',{name:'Local adjustments',exact:true}).click();const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});await d.getByRole('button',{name:'Add linear gradient',exact:true}).click();
  const saved=async()=> (await(await request.get(`/api/images/${image.id}`)).json()).adjustments.local_masks.items[0];await expect.poll(saved).toBeTruthy();const before=await saved();
  const start=page.getByTestId('linear-gradient-start');await start.scrollIntoViewIfNeeded();const b=await start.boundingBox();expect(b).not.toBeNull();
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+25,b.y+b.height/2,{steps:5});await page.mouse.up();
  await expect.poll(async()=> (await saved()).start.x).toBeGreaterThan(before.start.x);
  expect((await saved()).end).toEqual(before.end);
  await expect(start).toBeFocused();
 }finally{await page.goto('about:blank');if(image)expect((await request.delete(`/api/images/${image.id}`,{timeout:120000})).status()).toBe(204);}
});
