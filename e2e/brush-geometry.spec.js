import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const masks=async(request,id)=>(await(await request.get(`/api/images/${id}`)).json()).adjustments.local_masks.items;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function setup(page,request,owned,height){
 await page.goto('/');const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();
 const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');
 await(await chooser).setFiles({name:`geometry-${randomUUID()}.png`,mimeType:'image/png',buffer:execFileSync(root+'.venv/bin/python',['-c','from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("id",sys.argv[1]);Image.new("RGB",(600,int(sys.argv[2])),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',randomUUID(),String(height)])});
 const image=await(await uploaded).json();owned.push(image.id);await page.getByRole('button',{name:'Develop',exact:true}).click();await page.getByRole('button',{name:'Local adjustments',exact:true}).click();
 const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});await expect(d.getByTestId('linear-gradient-preview')).toBeVisible();await expect.poll(()=>d.getByTestId('linear-gradient-preview').evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
 await d.getByRole('button',{name:'Add brush mask',exact:true}).click();await expect.poll(async()=>(await masks(request,image.id)).length).toBe(1);
 await d.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');await page.goto('about:blank');
 const record=await(await request.get(`/api/images/${image.id}`)).json();
 const existing=[{operation:'add',radius:.025,feather:.5,points:[{x:100000,y:100000},{x:200000,y:100000},{x:300000,y:100000}]},{operation:'erase',radius:.025,feather:.5,points:[{x:100000,y:150000},{x:200000,y:150000},{x:300000,y:150000}]}];
 record.adjustments.local_masks.items[0].strokes=existing;expect((await request.put(`/api/images/${image.id}/adjustments`,{data:record.adjustments})).status()).toBe(200);
 await page.goto('/');await page.getByRole('button',{name:'Local adjustments',exact:true}).click();const canvas=d.getByRole('region',{name:'Brush mask canvas'});await expect(canvas).toHaveAttribute('aria-disabled','false');await expect(d.getByRole('status')).toHaveCount(0);
 await canvas.evaluate(svg=>{
  window.probe={running:false,moves:0,coalesced:0,received:0,gaps:[],frames:[],tasks:[],budgets:[],last:0};
  if(PerformanceObserver.supportedEntryTypes.includes('longtask'))new PerformanceObserver(list=>{if(window.probe.running)window.probe.tasks.push(...list.getEntries().map(x=>x.duration));}).observe({type:'longtask'});
  for(const type of ['pointerdown','pointermove','pointerup'])svg.addEventListener(type,e=>{const s=window.probe;if(!s.running)return;if(type==='pointerdown')s.drawing=true;if(!s.drawing)return;if(type==='pointerup')s.drawing=false;if(type==='pointermove')s.moves++;const n=e.getCoalescedEvents?.().length??0;s.coalesced+=n;s.received+=n+1;const at=performance.now();requestAnimationFrame(()=>{s.frames.push(performance.now()-at);s.budgets.push(document.querySelector('[data-testid="brush-budget"]')?.textContent);});},true);
  const tick=t=>{const s=window.probe;if(s.running&&s.last)s.gaps.push(t-s.last);s.last=t;requestAnimationFrame(tick);};requestAnimationFrame(tick);
 });
 return {image,d,canvas,existing};
}
async function draw(page,canvas,cdp,hz,from,to){
 await page.locator('.local-mask-scroll').evaluate(e=>{e.scrollTop=0;});
 // SVG boxes include letterboxing; drive the actual source footprint.
 const b=await canvas.evaluate(svg=>{const m=svg.getScreenCTM(),v=svg.viewBox.baseVal;return {x:m.e,y:m.f,width:v.width*m.a,height:v.height*m.d};});
 const at=t=>({x:b.x+b.width*(from[0]+(to[0]-from[0])*t),y:b.y+b.height*(from[1]+(to[1]-from[1])*t)});
 await page.evaluate(()=>Object.assign(window.probe,{running:true,drawing:false,moves:0,coalesced:0,received:0,gaps:[],frames:[],tasks:[],budgets:[],last:0}));
 const start=at(0),end=at(1),pending=[];const duration=500,dt=1000/hz,steps=Math.ceil(hz*duration/1000);const driverStart=performance.now();
 if(cdp){
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...start});await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',...start,button:'left',buttons:1,clickCount:1});
  const clock=performance.now();
  for(let i=1;i<=steps;i++){
   const target=clock+i*dt;while(performance.now()<target)await new Promise(r=>setImmediate(r));
   pending.push(cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...at(Math.min(1,i*dt/duration)),button:'left',buttons:1}));
  }
  await Promise.all(pending);await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',...end,button:'left',buttons:0,clickCount:1});
 }else{
  // Firefox has no CDP. Real press/move/release, explicitly CONTROLLED coalesced
  // adapter on the one native move: this is NOT native 1000Hz input evidence.
  await page.mouse.move(start.x,start.y);await page.mouse.down();
  await canvas.evaluate((svg,{start,end,steps,dt,duration})=>{svg.ownerDocument.addEventListener('pointermove',e=>Object.defineProperty(e,'getCoalescedEvents',{value:()=>Array.from({length:steps},(_,i)=>({clientX:start.x+(end.x-start.x)*Math.min(1,(i+1)*dt/duration),clientY:start.y+(end.y-start.y)*Math.min(1,(i+1)*dt/duration)}))}),{capture:true,once:true});},{start,end,steps,dt,duration});
  await page.mouse.move(end.x,end.y);await page.mouse.up();
 }
 const elapsedDriverMs=performance.now()-driverStart;await wait(80);return page.evaluate(({b,hz,duration,steps,elapsedDriverMs})=>{window.probe.running=false;return {...window.probe,b,hz,duration,elapsedDriverMs,dispatched:steps,budget:document.querySelector('[data-testid="brush-budget"]')?.textContent,rejected:document.querySelector('.brush-validation')?.textContent??null};},{b,hz,duration,steps,elapsedDriverMs});
}
for(const viewport of [{width:1366,height:768},{width:390,height:844},{width:844,height:390},{width:320,height:844}])test(`brush capacity stays visible while drawing at ${viewport.width}x${viewport.height}`,async({page,request},info)=>{
 const owned=[];await page.setViewportSize(viewport);
 try{const {d,canvas}=await setup(page,request,owned,400);await page.locator('.local-mask-scroll').evaluate(e=>{e.scrollTop=0;});
  const measure=()=>d.getByTestId('brush-budget').evaluate(e=>{const r=e.getBoundingClientRect(),body=e.closest('.local-mask-scroll'),b=body.getBoundingClientRect();return {top:r.top,bottom:r.bottom,bodyTop:b.top,bodyBottom:b.bottom,scroll:body.scrollTop,text:e.textContent,live:e.closest('[aria-live],[role="status"],[role="alert"]')!==null};});
  const before=await measure(),b=await canvas.boundingBox();await page.mouse.move(b.x+b.width*.3,b.y+b.height*.3);await page.mouse.down();await page.mouse.move(b.x+b.width*.6,b.y+b.height*.3);
  const during=await measure();expect.soft(during.scroll).toBe(0);expect.soft(during.top).toBeGreaterThanOrEqual(during.bodyTop);expect.soft(during.bottom).toBeLessThanOrEqual(during.bodyBottom+.5);expect.soft(during.top).toBe(before.top);expect.soft(during.live).toBe(false);expect.soft(during.text).toContain('56/64');expect.soft(during.text).toContain('29/32');
  await page.mouse.up();await fs.mkdir(info.outputDir,{recursive:true});const path=info.outputPath('budget-layout.json');await fs.writeFile(path,JSON.stringify({viewport,before,during},null,2));await info.attach('budget-layout',{path,contentType:'application/json'});
 }finally{await page.goto('about:blank');for(const id of owned)expect((await request.delete(`/api/images/${id}`)).status()).toBe(204);}
});
for(const viewport of [{width:1366,height:768},{width:390,height:844},{width:844,height:390},{width:320,height:844}])test(`brush budget and recovery share stable feedback ${viewport.width}x${viewport.height}`,async({page,request},info)=>{
 test.setTimeout(45000);const owned=[];await page.setViewportSize(viewport);
 await page.addInitScript(()=>{const Native=Worker;window.Worker=class extends Native{constructor(...args){super(...args);window.latestBrushWorker=this;}};});
 let release=()=>{},finish=()=>{},held=false;const drained=new Promise(r=>finish=r);
 try{
  const {image,d,canvas}=await setup(page,request,owned,400);
  await d.getByRole('button',{name:'Done',exact:true}).click();
  const gate=new Promise(r=>release=r),message='Full diagnostic retained. '.repeat(120);
  await page.route(`**/api/images/${image.id}/preview`,async route=>{if(held){await route.continue();return;}held=true;try{await gate;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:message})});}finally{finish();}});
  await page.getByRole('button',{name:'Local adjustments',exact:true}).click();await expect.poll(()=>held).toBe(true);
  const measure=async state=>{const data=await d.evaluate(d=>{
   const body=d.querySelector('.local-mask-scroll'),clip=body.getBoundingClientRect(),rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,top:r.top,bottom:r.bottom};};
   const targets=[d.querySelector('[data-testid="brush-budget"]'),...Array.from(d.querySelectorAll('button')).filter(b=>['Add linear mask','Add radial mask','Add brush mask','Retry mask preview','Done'].includes(b.textContent))];
   const controls=targets.map(e=>{const r=rect(e),inBody=body.contains(e);return {text:e.textContent,...r,visible:r.top>=Math.max(0,inBody?clip.top:0)-.5&&r.bottom<=Math.min(innerHeight,inBody?clip.bottom:innerHeight)+.5,hit:e.contains(document.elementFromPoint(r.x+r.w/2,r.y+r.h/2))};});
   const feedback=rect(d.querySelector('.linear-gradient-feedback')),photo=rect(d.querySelector('.linear-gradient-preview-panel'));return {scroll:body.scrollTop,controls,feedback,photo,overlap:Math.min(feedback.x+feedback.w,photo.x+photo.w)>Math.max(feedback.x,photo.x)&&Math.min(feedback.bottom,photo.bottom)>Math.max(feedback.top,photo.top)};
  });expect.soft(data.scroll).toBe(0);expect.soft(data.overlap).toBe(false);for(const c of data.controls){expect.soft(c.visible,`${state}: ${c.text}`).toBe(true);expect.soft(c.hit,`${state} hit: ${c.text}`).toBe(true);}return {state,...data};};
  const rows=[await measure('initial loading')];release();await drained;await expect(d.getByRole('alert')).toContainText('Mask preview unavailable.');rows.push(await measure('HTTP failure'));
  expect(await d.locator('.linear-gradient-preview-error-message').textContent()).toBe(message);
  await d.getByRole('button',{name:'Retry mask preview',exact:true}).click();await expect(canvas).toHaveAttribute('aria-disabled','false');await page.locator('.local-mask-scroll').evaluate(e=>{e.scrollTop=0;});rows.push(await measure('recovered'));
  await page.evaluate(()=>window.latestBrushWorker.dispatchEvent(new ErrorEvent('error')));await expect(d.locator('.brush-validation')).toContainText('Overlay unavailable.');rows.push(await measure('worker failure'));
  for(const row of rows){expect.soft(row.feedback).toEqual(rows[0].feedback);expect.soft(row.photo).toEqual(rows[0].photo);}
  await fs.mkdir(info.outputDir,{recursive:true});const path=info.outputPath('feedback-states.json');await fs.writeFile(path,JSON.stringify({viewport,rows},null,2));await info.attach('feedback-states',{path,contentType:'application/json'});
 }finally{release();if(held)await drained;await page.unrouteAll({behavior:'wait'});await page.goto('about:blank');for(const id of owned)expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);}
});
for(const height of [400,600])for(const hz of [60,125,1000])test(`finite brush B1 five passes and erase ${hz}Hz source 600x${height}`,async({page,request,browserName,browser},info)=>{
 test.setTimeout(90000);await page.setViewportSize({width:1366,height:768});const owned=[],rows=[];
 try{
  const {image,d,canvas,existing}=await setup(page,request,owned,height);const cdp=browserName==='chromium'?await page.context().newCDPSession(page):null;
  for(let i=0;i<6;i++){
   if(i===5)await d.getByRole('combobox',{name:'Brush operation'}).selectOption('erase');
   const y=.325+i*.05;const from=i===5?[.4,.31]:[i%2?.575:.325,y],to=i===5?[.4,.54]:[i%2?.325:.575,y];
   const row=await draw(page,canvas,cdp,hz,from,to);await wait(700);const saved=(await masks(request,image.id))[0].strokes;
   rows.push({...row,operation:i===5?'erase':'add',savedStrokes:saved.length,savedPoints:saved.reduce((n,s)=>n+s.points.length,0)});
   expect.soft(saved.length,`pass ${i+1}: ${row.rejected}`).toBe(3+i);expect.soft(saved.slice(0,2)).toEqual(existing);
  }
  const result=(await masks(request,image.id))[0].strokes;expect.soft(result.length).toBe(8);expect.soft(result.reduce((n,s)=>n+s.points.length,0)).toBeLessThanOrEqual(64);
  await fs.mkdir(info.outputDir,{recursive:true});const path=info.outputPath('queued-workflow.json');await fs.writeFile(path,JSON.stringify({source:[600,height],browser:browserName,version:browser.version(),node:process.version,driver:cdp?'native queued CDP fixed schedule, no await-per-move':'real Firefox pointer + controlled coalesced adapter, NOT native Hz',shape:'five alternating half-second straight passes .25 source width plus vertical .23 source-height erase, default size; two pre-existing 3-point strokes',rows},null,2));await info.attach('queued-workflow',{path,contentType:'application/json'});
 }finally{await page.goto('about:blank');for(const id of owned)expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);}
});
