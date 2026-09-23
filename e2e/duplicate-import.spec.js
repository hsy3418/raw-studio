import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
test.use({actionTimeout:5000});
function imageBytes(red=69){return execFileSync(root+'.venv/bin/python',['-c',`from PIL import Image;import sys;Image.new("RGB",(96,64),(${red},114,157)).save(sys.stdout.buffer,format="PNG")`]);}
const card=(page,name)=>page.locator('.library-card').filter({hasText:name});
async function upload(page,file){
 const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add photos',exact:true}).click();
 const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');
 await (await choose).setFiles(file);return await result;
}
test('renamed identical import is skipped and explicit another copy preserves existing edits',async({page,request})=>{
 const baseline=await(await request.get('/api/images')).json();const owned=[];
 page.on('response',r=>{if(new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST'&&r.status()===201)owned.push(r.json());});
 const suffix=Date.now(),firstName=`duplicate-original-${suffix}.png`,secondName=`duplicate-renamed-${suffix}.png`,buffer=imageBytes();
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  const first=await upload(page,{name:firstName,mimeType:'image/png',buffer});expect(first.status()).toBe(201);const original=await first.json();
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();
  await page.getByRole('button',{name:'Open in Develop',exact:true}).click();
  await page.getByRole('slider',{name:'Exposure',exact:true}).fill('1');
  await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
  await page.getByRole('button',{name:'Library',exact:true}).click();
  const repeat=await upload(page,{name:secondName,mimeType:'image/png',buffer});
  expect(repeat.status(),'same bytes should be an existing-file outcome, not a new record').toBe(200);
  await expect(page.getByRole('region',{name:'Import results'})).toContainText('duplicate');
  expect((await(await request.get('/api/images')).json()).length).toBe(baseline.length+1);
  const results=page.getByRole('region',{name:'Import results'});
  await results.getByText('Review duplicates',{exact:true}).click();
  await results.getByRole('button',{name:'Import another copy',exact:true}).click();
  await expect.poll(async()=> (await(await request.get('/api/images')).json()).length).toBe(baseline.length+2);
  const all=await(await request.get('/api/images')).json();
  expect(all.find(x=>x.id===original.id).adjustments.exposure).toBe(1);
  const copy=all.find(x=>x.filename===secondName);expect(copy.id).not.toBe(original.id);expect(copy.adjustments.exposure).toBe(0);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await expect(card(page,secondName)).toHaveAttribute('aria-pressed','true');
 }finally{for(const promise of owned){const image=await promise;await request.delete(`/api/images/${image.id}`);}}
});

test('mobile duplicate feedback keeps the first filename and existing-photo action reachable',async({page,request})=>{
 let original;
 try{
  await page.setViewportSize({width:390,height:844});await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  const file={name:`mobile-duplicate-${Date.now()}.png`,mimeType:'image/png',buffer:imageBytes(79)};
  const first=await upload(page,file);expect(first.status()).toBe(201);original=await first.json();
  const duplicate=await upload(page,{...file,name:'renamed-'+file.name});expect(duplicate.status()).toBe(200);
  await expect(page.getByRole('region',{name:'Import results'})).toContainText('duplicate');
  const geometry=await page.evaluate(()=>{
   const label=document.querySelector('.library-filename'),r=label.getBoundingClientRect();
   return {bottom:r.bottom,height:innerHeight,scroll:scrollY,hit:label.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
  });
  expect(geometry.scroll).toBe(0);expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);expect(geometry.hit).toBe(true);
  const show=page.getByRole('button',{name:'Show existing photos',exact:true});
  expect(await show.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
  await show.click();await expect(card(page,file.name)).toHaveAttribute('aria-pressed','true');
 }finally{if(original)await request.delete(`/api/images/${original.id}`);}
});

test('same filename with different source bytes remains two independent imports',async({page,request})=>{
 const owned=[];const name=`same-name-${Date.now()}.png`;
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  for(const color of [71,72]){const r=await upload(page,{name,mimeType:'image/png',buffer:imageBytes(color)});expect(r.status()).toBe(201);owned.push(await r.json());}
  expect(owned[0].id).not.toBe(owned[1].id);
  const all=await(await request.get('/api/images')).json();expect(all.filter(x=>x.filename===name)).toHaveLength(2);
 }finally{for(const image of owned)await request.delete(`/api/images/${image.id}`);}
});

test('copying one skipped file retains other duplicate choices and successful batch additions',async({page,request})=>{
 const prefix=`mixed-duplicate-${Date.now()}`,owned=[];
 const files=[{name:prefix+'-a.png',mimeType:'image/png',buffer:imageBytes(73)},{name:prefix+'-b.png',mimeType:'image/png',buffer:imageBytes(74)}];
 page.on('response',r=>{if(new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST'&&r.status()===201)owned.push(r.json());});
 try{
  for(const file of files){const r=await request.post('/api/images',{multipart:{file}});expect(r.status()).toBe(201);owned.push(r.json());}
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add photos',exact:true}).click();
  await(await choosing).setFiles([{...files[0],name:prefix+'-renamed-a.png'},{name:prefix+'-new.png',mimeType:'image/png',buffer:imageBytes(75)},{...files[1],name:prefix+'-renamed-b.png'}]);
  const results=page.getByRole('region',{name:'Import results'});
  await results.getByText('Review duplicates',{exact:true}).click();
  await expect(results.getByRole('button',{name:'Import another copy',exact:true})).toHaveCount(2);
  await results.getByRole('listitem').filter({hasText:prefix+'-renamed-a.png'}).getByRole('button',{name:'Import another copy',exact:true}).click();
  await expect(results.getByRole('button',{name:'Import another copy',exact:true})).toHaveCount(1);
  await expect(results).toContainText(prefix+'-renamed-b.png');
  const all=await(await request.get('/api/images')).json();expect(all.some(x=>x.filename===prefix+'-new.png')).toBe(true);expect(all.some(x=>x.filename===prefix+'-renamed-a.png')).toBe(true);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();
  await expect(card(page,prefix+'-new.png')).toHaveAttribute('aria-pressed','true');
  await expect(card(page,prefix+'-renamed-a.png')).toHaveAttribute('aria-pressed','true');
 }finally{for(const promise of owned){const image=await promise;await request.delete(`/api/images/${image.id}`);}}
});

test('actual Canon bytes are recognized through the file chooser without modifying the original',async({page,request})=>{
 test.setTimeout(120000);const source=root+'test-data/cr2/single/1P5A4470.CR2',buffer=await fs.readFile(source),before=createHash('sha256').update(buffer).digest('hex');let image;
 try{
  const imported=await request.post('/api/images',{multipart:{file:{name:'existing-canon.CR2',mimeType:'application/octet-stream',buffer}}});expect(imported.status()).toBe(201);image=await imported.json();
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add photos',exact:true}).click();
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST',{timeout:90000});await(await choose).setFiles(source);
  expect((await response).status()).toBe(200);
  await page.getByRole('button',{name:'Show existing photos',exact:true}).click();await expect(card(page,'existing-canon.CR2')).toHaveAttribute('aria-pressed','true');
  expect(createHash('sha256').update(await fs.readFile(source)).digest('hex')).toBe(before);
 }finally{if(image)await request.delete(`/api/images/${image.id}`);}
});

test('recognized check-incomplete response permits explicit copy but generic server failure does not',async({page,request})=>{
 const owned=[];page.on('response',r=>{if(new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST'&&r.status()===201)owned.push(r.json());});
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();let copyRequests=0;
  // The check rejection is injected; the explicit copy uses the real backend.
  await page.route('**/api/images',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   if(route.request().headers()['x-import-duplicate-policy']==='copy'){copyRequests++;return route.continue();}
   return route.fulfill({status:503,headers:{'X-Import-Outcome':'check-incomplete'},contentType:'application/json',body:JSON.stringify({detail:'Duplicate check could not safely finish; explicitly import another copy'})});
  });
  const name=`incomplete-${Date.now()}.png`;expect((await upload(page,{name,mimeType:'image/png',buffer:imageBytes(81)})).status()).toBe(503);
  await page.getByRole('region',{name:'Import results'}).getByText('Review incomplete checks',{exact:true}).click();
  await page.getByRole('region',{name:'Import results'}).getByRole('button',{name:'Import another copy',exact:true}).click();
  await expect.poll(()=>copyRequests).toBe(1);await expect(card(page,name)).toBeVisible();
  await page.unroute('**/api/images');
  await page.route('**/api/images',route=>route.request().method()==='POST'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Storage unavailable'})}):route.continue());
  expect((await upload(page,{name:'unknown-result.png',mimeType:'image/png',buffer:imageBytes(82)})).status()).toBe(503);
  await expect(page.getByRole('region',{name:'Import results'})).toContainText(/unknown|could not be confirmed/i);
  await expect(page.getByRole('region',{name:'Import results'}).getByRole('button',{name:'Import another copy',exact:true})).toHaveCount(0);
 }finally{await page.unroute('**/api/images');for(const p of owned){const image=await p;await request.delete(`/api/images/${image.id}`);}}
});
