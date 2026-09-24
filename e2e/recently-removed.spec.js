import { test, expect } from '@playwright/test';
import { purgeOwnedRemoved } from './trash-ui.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
test.use({actionTimeout:5000});
const card=(page,name)=>page.locator('.library-card').filter({hasText:name});
async function importSource(page,testInfo,name){
 const buffer=execFileSync(root+'.venv/bin/python',['-c','from PIL import Image,PngImagePlugin;import sys;info=PngImagePlugin.PngInfo();info.add_text("test-fixture",sys.argv[1]);Image.new("RGB",(96,64),(80,130,90)).save(sys.stdout.buffer,format="PNG",pnginfo=info)',name]);
 const file=testInfo.outputPath(name);await fs.writeFile(file,buffer);
 const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add photos',exact:true}).click();
 const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');await(await choosing).setFiles(file);
 const response=await result;expect(response.status()).toBe(201);
 return {record:await response.json(),file,hash:createHash('sha256').update(buffer).digest('hex')};
}
async function cleanup(request,record){
 if(!record)return;
 await request.delete(`/api/images/${record.id}`);
 await purgeOwnedRemoved(request, [record.id]);
}
async function remove(page,record){
 await card(page,record.filename).click();await page.getByRole('button',{name:'Remove selected',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Remove from library?',exact:true});
 await expect(dialog).toContainText(record.filename);await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
 await dialog.getByRole('button',{name:'Remove from library',exact:true}).click();await expect(card(page,record.filename)).toHaveCount(0);
}
test('remove, cancel restore, restore and reload retain saved edits and original bytes',async({page,request},testInfo)=>{
 let source;
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`recover-edit-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await page.getByRole('button',{name:'Open in Develop',exact:true}).click();
  await page.getByRole('slider',{name:'Exposure',exact:true}).fill('1');await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
  await page.getByRole('button',{name:'Library',exact:true}).click();await remove(page,source.record);
  await page.getByRole('button',{name:'Recently removed',exact:true}).click();
  const region=page.getByRole('region',{name:'Recently removed',exact:true});await expect(region).toContainText(source.record.filename);
  await region.getByRole('checkbox',{name:`Select ${source.record.filename}`,exact:true}).check();await region.getByRole('button',{name:'Restore selected',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Restore photographs?',exact:true});await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();expect((await request.get(`/api/images/${source.record.id}`)).status()).toBe(404);
  await region.getByRole('button',{name:'Restore selected',exact:true}).click();await dialog.getByRole('button',{name:'Restore',exact:true}).click();
  await page.getByRole('button',{name:'Show restored photos',exact:true}).click();await expect(card(page,source.record.filename)).toHaveAttribute('aria-pressed','true');
  await page.reload();await expect(card(page,source.record.filename)).toBeVisible();
  const restored=await(await request.get(`/api/images/${source.record.id}`)).json();expect(restored.adjustments.exposure).toBe(1);
  expect(restored.record_token).toBeTruthy();expect(restored.record_token).not.toBe(source.record.record_token??source.record.source?.generation??source.record.id);
  expect(createHash('sha256').update(await fs.readFile(source.file)).digest('hex')).toBe(source.hash);
 }finally{await cleanup(request,source?.record);}
});

test('a dirty target is saved before removal and stale mutation tokens are rejected after restore',async({page,request},testInfo)=>{
 let source;
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`recover-dirty-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await page.getByRole('button',{name:'Open in Develop',exact:true}).click();
  await page.getByRole('slider',{name:'Exposure',exact:true}).fill('1.5');
  // Deliberately do not await the autosave; removal must persist this draft.
  await page.getByRole('button',{name:'Library',exact:true}).click();await remove(page,source.record);
  const listing=await(await request.get('/api/removed-images')).json();const item=listing.items.find(e=>e.image_id===source.record.id);
  expect(item.image.adjustments.exposure).toBe(1.5);
  await page.getByRole('button',{name:'Recently removed',exact:true}).click();const region=page.getByRole('region',{name:'Recently removed',exact:true});
  await region.getByRole('checkbox',{name:`Select ${source.record.filename}`,exact:true}).check();await region.getByRole('button',{name:'Restore selected',exact:true}).click();
  await page.getByRole('dialog',{name:'Restore photographs?',exact:true}).getByRole('button',{name:'Restore',exact:true}).click();
  await page.getByRole('button',{name:'Show restored photos',exact:true}).click();
  const restored=await(await request.get(`/api/images/${source.record.id}`)).json();const oldToken=source.record.record_token??source.record.source?.generation??source.record.id;
  expect((await request.put(`/api/images/${source.record.id}/adjustments`,{headers:{'X-Record-Token':oldToken},data:{...restored.adjustments,exposure:-2}})).status()).toBe(409);
  expect((await request.patch(`/api/images/${source.record.id}/review`,{headers:{'X-Record-Token':oldToken},data:{rating:5}})).status()).toBe(409);
  const unchanged=await(await request.get(`/api/images/${source.record.id}`)).json();expect(unchanged.adjustments.exposure).toBe(1.5);expect(unchanged.review.rating).toBe(0);
 }finally{await cleanup(request,source?.record);}
});

test('failed target save never moves the photo or claims its edits were retained',async({page,request},testInfo)=>{
 let source;const moves=[];
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`recover-save-failure-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await page.getByRole('button',{name:'Open in Develop',exact:true}).click();
  await page.route(`**/api/images/${source.record.id}/adjustments`,route=>route.fulfill({status:422,contentType:'application/json',body:JSON.stringify({detail:'Injected saved-edit failure'})}));
  page.on('request',r=>{if(new URL(r.url()).pathname===`/api/images/${source.record.id}/remove`)moves.push(r);});
  await page.getByRole('slider',{name:'Exposure',exact:true}).fill('2');await expect(page.getByTestId('save-status')).toHaveText('Save failed');
  await page.getByRole('button',{name:'Library',exact:true}).click();await card(page,source.record.filename).click();await page.getByRole('button',{name:'Remove selected',exact:true}).click();
  await page.getByRole('dialog',{name:'Remove from library?',exact:true}).getByRole('button',{name:'Remove from library',exact:true}).click();
  await expect(card(page,source.record.filename)).toBeVisible();await expect(page.getByRole('region',{name:'Removal results'})).toContainText(/failed|save/i);
  expect(moves).toHaveLength(0);expect((await request.get(`/api/images/${source.record.id}`)).status()).toBe(200);
  expect((await(await request.get('/api/removed-images')).json()).items.some(e=>e.image_id===source.record.id)).toBe(false);
 }finally{await page.unrouteAll();await cleanup(request,source?.record);}
});

test('corrupt local tracking does not hide the durable removed-photo list or prevent restore',async({page,request},testInfo)=>{
 let source;
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`recover-tracking-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await remove(page,source.record);
  await page.evaluate(()=>sessionStorage.setItem('raw-studio.pending-removals','not-json'));
  await page.getByRole('button',{name:'Recently removed',exact:true}).click();const region=page.getByRole('region',{name:'Recently removed',exact:true});
  await expect(region).toContainText(source.record.filename);
  await region.getByRole('checkbox',{name:`Select ${source.record.filename}`,exact:true}).check();await region.getByRole('button',{name:'Restore selected',exact:true}).click();await page.getByRole('dialog',{name:'Restore photographs?',exact:true}).getByRole('button',{name:'Restore',exact:true}).click();
  await expect.poll(async()=> (await request.get(`/api/images/${source.record.id}`)).status()).toBe(200);
 }finally{await page.evaluate(()=>sessionStorage.removeItem('raw-studio.pending-removals'));await cleanup(request,source?.record);}
});

test('definitive receipt-capacity rejection does not become an eternally pending removal',async({page,request},testInfo)=>{
 let source;
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`recover-capacity-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();
  // Inject a typed pre-admission rejection; no backend move is performed.
  await page.route(`**/api/images/${source.record.id}/remove`,route=>route.fulfill({status:507,contentType:'application/json',body:JSON.stringify({detail:{code:'receipt_capacity',message:'Removal history is full; no retained photos or receipts were deleted'}})}));
  await card(page,source.record.filename).click();await page.getByRole('button',{name:'Remove selected',exact:true}).click();await page.getByRole('dialog',{name:'Remove from library?',exact:true}).getByRole('button',{name:'Remove from library',exact:true}).click();
  await expect(page.getByRole('region',{name:'Removal results'})).toContainText('history is full');
  expect(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('raw-studio.pending-removals')??'[]').length)).toBe(0);
  expect((await request.get(`/api/images/${source.record.id}`)).status()).toBe(200);
 }finally{await page.unrouteAll();await cleanup(request,source?.record);}
});

test('actual Canon RAW restores with saved edits and unchanged source bytes',async({page,request})=>{
 test.setTimeout(120000);let record;
 const source=root+'test-data/cr2/single/1P5A4470.CR2',before=createHash('sha256').update(await fs.readFile(source)).digest('hex');
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add photos',exact:true}).click();
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST',{timeout:90000});await(await choose).setFiles(source);const uploaded=await response;expect(uploaded.status()).toBe(201);record=await uploaded.json();
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await page.getByRole('button',{name:'Open in Develop',exact:true}).click();
  await page.getByRole('slider',{name:'Exposure',exact:true}).fill('0.5');await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
  await page.getByRole('button',{name:'Library',exact:true}).click();await remove(page,record);
  const entry=(await(await request.get('/api/removed-images?limit=200')).json()).items.find(e=>e.image_id===record.id);expect(entry.image.adjustments.exposure).toBe(0.5);
  await page.getByRole('button',{name:'Recently removed',exact:true}).click();const region=page.getByRole('region',{name:'Recently removed',exact:true});
  await region.locator(`[data-removal-id="${entry.removal_id}"]`).getByRole('checkbox').check();await region.getByRole('button',{name:'Restore selected',exact:true}).click();await page.getByRole('dialog',{name:'Restore photographs?',exact:true}).getByRole('button',{name:'Restore',exact:true}).click();
  await page.getByRole('button',{name:'Show restored photos',exact:true}).click();await page.getByRole('button',{name:'Open in Develop',exact:true}).click();
  await expect(page.getByTestId('photo-preview')).toBeVisible();await expect(page.getByRole('slider',{name:'Exposure',exact:true})).toHaveValue('0.5');
  expect(createHash('sha256').update(await fs.readFile(source)).digest('hex')).toBe(before);
 }finally{await cleanup(request,record);}
});

test('mobile removal and restore confirmations keep named targets and Cancel reachable',async({page,request},testInfo)=>{
 let source;
 try{
  await page.setViewportSize({width:390,height:844});await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`mobile-restore-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await remove(page,source.record);
  await page.getByRole('button',{name:'Recently removed',exact:true}).click();const region=page.getByRole('region',{name:'Recently removed',exact:true});
  await region.getByRole('checkbox',{name:`Select ${source.record.filename}`,exact:true}).check();await region.getByRole('button',{name:'Restore selected',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Restore photographs?',exact:true}),cancel=dialog.getByRole('button',{name:'Cancel',exact:true});
  await expect(cancel).toBeFocused();const geometry=await dialog.evaluate(d=>{const button=[...d.querySelectorAll('button')].find(b=>b.textContent==='Cancel'),r=button.getBoundingClientRect();return {scroll:d.scrollTop,hit:button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),top:r.top,bottom:r.bottom,height:innerHeight};});
  expect(geometry.scroll).toBe(0);expect(geometry.hit).toBe(true);expect(geometry.top).toBeGreaterThanOrEqual(0);expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);
  await dialog.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('button',{name:'Show restored photos',exact:true}).click();await expect(card(page,source.record.filename)).toHaveAttribute('aria-pressed','true');
 }finally{await cleanup(request,source?.record);}
});

test('permanent deletion is separately confirmed and never deletes the source file',async({page,request},testInfo)=>{
 let source;
 try{
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();source=await importSource(page,testInfo,`recover-purge-${Date.now()}.png`);
  await page.getByRole('button',{name:'Show imported photos',exact:true}).click();await remove(page,source.record);
  await page.getByRole('button',{name:'Recently removed',exact:true}).click();const region=page.getByRole('region',{name:'Recently removed',exact:true});
  const row=region.locator('[data-removal-id]').filter({hasText:source.record.filename});const rid=await row.getAttribute('data-removal-id');
  await row.getByRole('checkbox',{name:`Select ${source.record.filename}`,exact:true}).check();await region.getByRole('button',{name:'Delete permanently',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Delete permanently?',exact:true});await expect(dialog).toContainText(source.record.filename);await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect(row).toBeVisible();
  await region.getByRole('button',{name:'Delete permanently',exact:true}).click();await dialog.getByRole('button',{name:'Delete permanently',exact:true}).click();
  await expect(row).toHaveCount(0);expect((await(await request.get(`/api/removed-images/${rid}`)).json()).state).toBe('deleted');
  expect((await request.get(`/api/images/${source.record.id}`)).status()).toBe(404);
  expect(createHash('sha256').update(await fs.readFile(source.file)).digest('hex')).toBe(source.hash);
 }finally{await cleanup(request,source?.record);}
});
