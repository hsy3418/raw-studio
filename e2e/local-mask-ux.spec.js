import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
test.use({actionTimeout:5000});
for (const width of [1280,1366,390]) for (const kind of ['linear','radial']) test(`local ${kind} controls retain header/Done, readable coordinates and return focus at ${width}px`, async ({page,request,browser,browserName},testInfo)=>{
 await testInfo.attach('runtime.json',{body:JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,browserName,version:browser.version(),registeredExecutable:browser.browserType().executablePath(),launchOptions:testInfo.project.use.launchOptions??{}}),contentType:'application/json'});
 const owned=[]; const height=width===390?844:width===1366?768:800; await page.setViewportSize({width,height});
 try {
  await page.goto('/');const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');
  const buffer=execFileSync(root+'.venv/bin/python',['-c','from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("identity",sys.argv[1]);Image.new("RGB",(1200,800),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',randomUUID()],{timeout:10000});await(await choose).setFiles({name:'mask-ux.png',mimeType:'image/png',buffer});const response=await uploaded;expect(response.status()).toBe(201);const image=await response.json();owned.push(image.id);
  await page.getByRole('button',{name:'Develop',exact:true}).click();const trigger=page.getByRole('button',{name:'Local adjustments',exact:true});await trigger.click();const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});
  // Measure the rendered dialog, not a click during initial preview recentering.
  const svg=d.locator('svg.linear-gradient-canvas');await expect(svg).toHaveAttribute('aria-disabled','false');
  await d.getByRole('button',{name:kind==='radial'?'Add radial mask':'Add linear mask',exact:true}).click();await expect(d.getByRole('textbox',{name:'Mask name',exact:true})).toHaveValue(kind==='radial'?'Radial mask 1':'Linear mask 1');await expect(svg).toHaveAttribute('aria-disabled','false');
  const done=d.getByRole('button',{name:'Done',exact:true}),heading=d.getByRole('heading',{name:'Local adjustments',exact:true});
  const geometry=async()=>d.evaluate(dialog=>{const box=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width,height:r.height,hit:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};};return {dialogScroll:dialog.scrollTop,bodyScroll:dialog.querySelector('.local-mask-scroll').scrollTop,header:box(dialog.querySelector('.dialog-header')),done:box([...dialog.querySelectorAll('button')].find(b=>b.textContent==='Done')),body:box(dialog.querySelector('.local-mask-scroll')),overflow:document.documentElement.scrollWidth>innerWidth};});
  const body=d.locator('.local-mask-scroll');
  // Adding on mobile can auto-scroll the form: explicitly measure the top position.
  await body.evaluate(e=>{e.scrollTop=0;});expect(await body.evaluate(e=>e.scrollTop)).toBe(0);
  const before=await geometry();await testInfo.attach('before-scroll.json',{body:JSON.stringify(before,null,2),contentType:'application/json'});
  expect.soft(before.dialogScroll).toBe(0);expect.soft(before.header.hit).toBe(true);expect.soft(before.done.top).toBeGreaterThanOrEqual(0);expect.soft(before.overflow).toBe(false);expect.soft(before.done.bottom).toBeLessThanOrEqual(height-8);expect.soft(before.done.hit).toBe(true);await expect.soft(heading).toBeInViewport();
  const help=d.locator('details.local-mask-help');await expect.soft(help).toHaveCount(1);if(await help.count())expect.soft(await help.getAttribute('open')).toBeNull();
  const handle=page.getByTestId('linear-gradient-start');await handle.scrollIntoViewIfNeeded();const knob=await handle.locator('.gradient-handle-dot').boundingBox();const hit=await handle.locator('circle').first().boundingBox();
  expect.soft(knob.width).toBeGreaterThanOrEqual(15.9);expect.soft(hit.width).toBeGreaterThanOrEqual(43.9);
  const b=await handle.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+13,b.y+b.height/2+7,{steps:4});await page.mouse.up();
  const field=d.getByRole('spinbutton',{name:`${kind==='radial'?'Radial mask':'Linear mask'} start X (%)`,exact:true});await expect.poll(()=>field.inputValue()).not.toBe(kind==='radial'?'25':'50');const text=await field.inputValue();expect.soft(text.split('.')[1]?.length??0).toBeLessThanOrEqual(3);
  await testInfo.attach('coordinate.json',{body:JSON.stringify({text,knob,hit}),contentType:'application/json'});
  const invertText=kind==='radial'?'Applies the effect outside the ellipse instead of inside.':'Swaps the full-effect and zero-effect ends.';
  await expect(d.getByRole('checkbox',{name:'Invert mask',exact:true})).toHaveAccessibleDescription(invertText);
  await expect(d.getByText(invertText,{exact:true})).toBeVisible();
  if(kind==='radial'){
   const featherText='Softens the edge inward: 0% is hard; 100% fades from the center.';
   await expect(d.getByRole('spinbutton',{name:'Radial mask feather (%)',exact:true})).toHaveAccessibleDescription(featherText);
   await expect(d.getByText(featherText,{exact:true})).toBeVisible();
  }
  {
   await help.locator('summary').focus();await page.keyboard.press('Enter'); await expect(help).toHaveAttribute('open','');
   await body.evaluate(e=>{e.scrollTop=e.scrollHeight;});expect(await body.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
   const after=await geometry();await testInfo.attach('after-scroll.json',{body:JSON.stringify(after,null,2),contentType:'application/json'});expect(after.dialogScroll).toBe(0);expect(after.done.top).toBeGreaterThanOrEqual(0);expect(after.done.bottom).toBeLessThanOrEqual(height-8);expect(after.done.top).toBeCloseTo(before.done.top,1);expect(after.header.top).toBeCloseTo(before.header.top,1);expect(after.done.hit).toBe(true);expect(after.header.hit).toBe(true);await expect(heading).toBeInViewport();
  }
  await done.click();await expect.soft(trigger).toBeFocused();
  // Keyboard-open and both non-Done close paths must restore the actual trigger.
  await trigger.press('Enter'); await expect(d).toBeVisible(); await page.keyboard.press('Escape'); await expect(d).not.toBeVisible(); await expect.soft(trigger).toBeFocused();
  await trigger.click(); await expect(d).toBeVisible();
  const canonical=await field.inputValue(); await field.fill('12.345'); await field.press('Escape'); await expect(d).toBeVisible(); await expect(field).toHaveValue(canonical);
  await expect(svg).toHaveAttribute('aria-disabled','false'); await handle.scrollIntoViewIfNeeded(); const cancelBox=await handle.boundingBox();
  await page.mouse.move(cancelBox.x+cancelBox.width/2,cancelBox.y+cancelBox.height/2);await page.mouse.down();await page.mouse.move(cancelBox.x+cancelBox.width/2+11,cancelBox.y+cancelBox.height/2+6,{steps:4});await page.keyboard.press('Escape');await page.mouse.up();
  await expect(d).toBeVisible();await expect(field).toHaveValue(canonical);
  await d.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(d).not.toBeVisible();await expect.soft(trigger).toBeFocused();
 }finally{await page.goto('about:blank');for(const id of owned)expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);}
});
