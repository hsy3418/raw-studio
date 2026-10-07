import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { singleExport } from './export-ui.js';
import { assertReceivedGeometry } from './brush-geometry-assertions.js';
const root = fileURLToPath(new URL('..', import.meta.url));
const python=root+'.venv/bin/python';
test.use({ actionTimeout: 5000 });
async function evidence(info,name,data){if(!info)return;await fs.mkdir(info.outputDir,{recursive:true});const path=info.outputPath(name+'.json');await fs.writeFile(path,JSON.stringify(data,null,2));await info.attach(name,{path,contentType:'application/json'});}
const masks=async(request,id)=>(await(await request.get(`/api/images/${id}`)).json()).adjustments.local_masks.items;
async function open(page,owned,file,info) {
  const start=performance.now();await page.goto('/');
  const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();
  const imported=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST',{timeout:90000});
  await (await chooser).setFiles(file??{name:`brush-${randomUUID()}.png`,mimeType:'image/png',buffer:execFileSync(python,['-c','from PIL import Image,PngImagePlugin;import sys; p=PngImagePlugin.PngInfo();p.add_text("identity",sys.argv[1]);Image.new("RGB",(600,400),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',randomUUID()])});
  const response=await imported;expect(response.status()).toBe(201);const image=await response.json();owned.push(image.id);
  const import_ms=performance.now()-start;
  await page.getByRole('button',{name:'Develop',exact:true}).click();await page.getByRole('button',{name:'Local adjustments',exact:true}).click();
  const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});
  await expect(page.getByTestId('linear-gradient-preview')).toBeVisible();
  await expect.poll(()=>page.getByTestId('linear-gradient-preview').evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
  const locator_ms=performance.now()-start;
  await evidence(info,'workflow-timing',{import_ms,locator_ms,node:process.version});
  await expect(d.getByRole('button',{name:'Add brush mask',exact:true})).toBeVisible({timeout:2000});await d.getByRole('button',{name:'Add brush mask',exact:true}).click();
  const canvas=d.getByRole('region',{name:'Brush mask canvas',exact:true});await expect(canvas).toHaveAttribute('aria-disabled','false');
  return {image,d,canvas};
}
async function cleanup(page,request,owned){await page.unrouteAll({behavior:'wait'});await page.goto('about:blank');for(const id of owned)expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);}
async function drag(page,canvas,from=[.25,.5],to=[.75,.5],steps=4){
  await canvas.scrollIntoViewIfNeeded();const b=await canvas.boundingBox();
  await page.mouse.move(b.x+b.width*from[0],b.y+b.height*from[1]);await page.mouse.down();await page.mouse.move(b.x+b.width*to[0],b.y+b.height*to[1],{steps});await page.mouse.up();
}
async function number(d,name,value){const input=d.getByRole('spinbutton',{name,exact:true});await input.fill(String(value));await input.press('Enter');}
async function parity(page,artifact){
  const full=await fs.readFile(await artifact.path());await page.getByRole('button',{name:'100%',exact:true}).click();
  const region=page.getByTestId('detail-region');await expect(region).toBeVisible({timeout:30000});await expect.poll(()=>region.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
  const part=await region.evaluate(i=>({image:i.src.split(',')[1],x:Number(i.dataset.x),y:Number(i.dataset.y)}));
  expect(execFileSync(python,['-c','import sys,json,base64,io,numpy as np;from PIL import Image;v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v["full"]))).convert("RGB"));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v["image"]))).convert("RGB"));print(bool(np.array_equal(b,a[v["y"]:v["y"]+b.shape[0],v["x"]:v["x"]+b.shape[1]])))'],{input:JSON.stringify({...part,full:full.toString('base64')}),timeout:30000}).toString().trim()).toBe('True');
}
for(const width of [1366,390]) test(`brush visible workflow, erase, overlay, keyboard, history and export at ${width}px`,async({page,request},info)=>{
  const owned=[];await page.setViewportSize({width,height:width===390?844:900});
  try{
    const {image,d,canvas}=await open(page,owned,undefined,info);
    await drag(page,canvas);await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(1);
    const painted=await masks(request,image.id);expect(painted[0].strokes[0].points[0]).toEqual(await page.evaluate(()=>window.brushDownPoint));
    await d.getByRole('button',{name:'Undo',exact:true}).click();await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(0);
    await d.getByRole('button',{name:'Redo',exact:true}).click();await expect.poll(()=>masks(request,image.id)).toEqual(painted);
    await number(d,'Brush size (%)',10);await number(d,'Brush feather (%)',50);await d.getByRole('combobox',{name:'Brush operation',exact:true}).selectOption('erase');
    await drag(page,canvas,[.5,.4],[.5,.6],2);await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(2);
    expect((await masks(request,image.id))[0].strokes[1]).toMatchObject({operation:'erase',radius:.05,feather:.5});
    // Truthful overlay: the erased crossing is transparent, surviving stroke opaque pink.
    await expect.poll(()=>page.getByTestId('brush-overlay').evaluate(c=>{
      const ctx=c.getContext('2d');return [ctx.getImageData(c.width*.5,c.height*.5,1,1).data[3],ctx.getImageData(c.width*.3,c.height*.5,1,1).data[3]];
    })).toEqual([0,115]);
    await expect(canvas).toBeFocused();await page.keyboard.press('ArrowRight');await page.keyboard.press('Space');
    await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(3);
    await d.getByRole('button',{name:'Undo',exact:true}).click();await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(2);
    const name=d.getByRole('textbox',{name:'Mask name',exact:true});await name.fill('Subject brush');await name.press('Enter');
    await d.getByRole('checkbox',{name:'Mask enabled',exact:true}).uncheck();await expect(page.getByTestId('brush-overlay')).toHaveCount(0);
    await d.getByRole('checkbox',{name:'Mask enabled',exact:true}).check();
    await expect.poll(async()=>(await masks(request,image.id))[0]?.name).toBe('Subject brush');
    await d.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');await page.reload();
    const artifact=await singleExport(page,{format:'png'});
    const values=JSON.parse(execFileSync(python,['-c','from PIL import Image;import json,sys;a=Image.open(sys.argv[1]);print(json.dumps([a.getpixel((180,200))[0],a.getpixel((300,200))[0],a.getpixel((1,1))[0]]))',await artifact.path()]));
    expect(values[0]-values[1]).toBeGreaterThan(20);expect(values[1]).toBe(values[2]);await parity(page,artifact);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{await cleanup(page,request,owned);}
});

test('brush whole-stroke capacity rejection and cancellation cause no save, preview or history',async({page,request})=>{
 const owned=[];try{
  const {image,d,canvas}=await open(page,owned);await expect.poll(async()=>(await masks(request,image.id)).length).toBe(1);
  await drag(page,canvas);await expect.poll(async()=>(await masks(request,image.id))[0].strokes.length).toBe(1);
  const before=await masks(request,image.id);await expect(d.getByRole('status')).toHaveCount(0);
  const requests=[];page.on('request',r=>{if(r.method()!=='GET'&&r.url().includes(`/api/images/${image.id}/`))requests.push(new URL(r.url()).pathname);});
  const b=await canvas.boundingBox();
  await page.mouse.move(b.x+b.width*.2,b.y+b.height*.3);await page.mouse.down();for(let i=0;i<70;i++)await page.mouse.move(b.x+b.width*(i%2?.2:.8),b.y+b.height*.3);await page.mouse.up();
  await expect(d.getByRole('alert')).toContainText('Stroke not added');await expect(d.getByRole('alert')).toContainText('64');
  expect(await masks(request,image.id)).toEqual(before);expect(requests).toEqual([]);
  for(const reason of ['Escape','pointercancel','lostpointercapture']){
   await page.mouse.move(b.x+b.width*.2,b.y+b.height*.7);await page.mouse.down();await page.mouse.move(b.x+b.width*.4,b.y+b.height*.7);
   if(reason==='Escape')await page.keyboard.press('Escape');else await canvas.evaluate((s,type)=>s.dispatchEvent(new PointerEvent(type,{pointerId:window.lastBrushPointer,bubbles:true})),reason);
   await page.mouse.up();
  }
  expect(await masks(request,image.id)).toEqual(before);
  await d.getByRole('button',{name:'Undo',exact:true}).click();await expect.poll(async()=>(await masks(request,image.id))[0].strokes.length).toBe(0);
 }finally{await cleanup(page,request,owned);}
});
test('brush release survives a held real replacement, then failed update and explicit retry',async({page,request},info)=>{
 const owned=[];let release=()=>{},finish=()=>{},held=false;const drained=new Promise(r=>{finish=r;});
 try{
  const {image,d}=await open(page,owned);await d.getByRole('button',{name:'Done',exact:true}).click();
  await page.getByRole('button',{name:'Frame',exact:true}).click();const frame=page.getByRole('dialog',{name:'Frame photograph',exact:true});await number(frame,'Crop width (%)',70);await frame.getByRole('button',{name:'Done',exact:true}).click();
  await page.getByRole('button',{name:'Local adjustments',exact:true}).click();const canvas=d.getByRole('region',{name:'Brush mask canvas',exact:true});await expect(canvas).toHaveAttribute('aria-disabled','false');await expect(d.getByRole('status')).toHaveCount(0);
  const gate=new Promise(r=>{release=r;});const requests=[];
  await page.route(`**/api/images/${image.id}/preview`,async route=>{
   const body=route.request().postDataJSON();requests.push({crop:body.frame.crop.width,strokes:body.local_masks.items[0].strokes.length});
   if(held||body.frame.crop.width!==1||body.local_masks.items[0].strokes.length!==1){await route.continue();return;}
   held=true;try{const actual=await route.fetch();expect(actual.status()).toBe(200);await gate;await route.fulfill({response:actual});}finally{finish();}
  });
  await drag(page,canvas,[.2,.4],[.5,.4],3);await expect.poll(()=>held).toBe(true);
  const b=await canvas.boundingBox();await page.mouse.move(b.x+b.width*.3,b.y+b.height*.6);await page.mouse.down();await page.mouse.move(b.x+b.width*.5,b.y+b.height*.6,{steps:3});
  expect(await canvas.evaluate(s=>s.hasPointerCapture(window.lastBrushPointer))).toBe(true);release();await drained;
  await expect(d.getByRole('status')).toHaveCount(0);expect(await canvas.evaluate(s=>s.hasPointerCapture(window.lastBrushPointer))).toBe(true);
  await page.mouse.move(b.x+b.width*.7,b.y+b.height*.6);await page.mouse.up();await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(2);await expect(d.getByRole('status')).toHaveCount(0);
  await expect.poll(()=>requests.filter(r=>r.crop===1).length).toBe(2);
  const committed=await masks(request,image.id);expect(committed[0].strokes[1].points.at(-1)).toEqual(await page.evaluate(()=>window.brushUpPoint));
  await page.unrouteAll({behavior:'wait'});let failed=false;
  await page.route(`**/api/images/${image.id}/preview`,async route=>{const body=route.request().postDataJSON();if(!failed&&body.frame.crop.width===1){failed=true;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Injected brush locating failure'})});}else await route.continue();});
  const oldSrc=await page.getByTestId('linear-gradient-preview').getAttribute('src');await number(d,'Mask exposure (EV)',2);
  await expect(d.getByRole('alert')).toHaveText('Mask preview update failed.');expect(await page.getByTestId('linear-gradient-preview').getAttribute('src')).toBe(oldSrc);await expect(canvas).toHaveAttribute('aria-disabled','true');
  await d.getByRole('button',{name:'Retry mask preview',exact:true}).click();await expect(canvas).toHaveAttribute('aria-disabled','false');
  expect((await masks(request,image.id))[0].strokes).toEqual(committed[0].strokes);
  await evidence(info,'brush-preview-requests',requests);
 }finally{release();if(held)await drained;await cleanup(page,request,owned);}
});
test.beforeEach(async({page})=>{await page.addInitScript(()=>{
 for(const type of ['pointerdown','pointerup'])document.addEventListener(type,e=>{
  window.lastBrushPointer=e.pointerId;const svg=e.target.closest?.('svg.brush-mask-canvas');if(!svg)return;
  const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;const q=p.matrixTransform(svg.getScreenCTM().inverse());
  window[type==='pointerdown'?'brushDownPoint':'brushUpPoint']={x:Math.round(q.x/svg.viewBox.baseVal.width*1e6),y:Math.round(q.y/svg.viewBox.baseVal.height*1e6)};
 },true);
});});

test('measures worst aggregate mixed-mask overlay and whole-source preview without request storms',async({page,request,browser,browserName},info)=>{
 const owned=[];try{
  const {image,d}=await open(page,owned);await d.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');await page.goto('about:blank');
  const record=await(await request.get(`/api/images/${image.id}`)).json();
  const items=Array.from({length:2},(_,i)=>({id:randomUUID(),name:`Worst brush ${i}`,kind:'brush',enabled:true,inverted:false,exposure:.25,strokes:[{operation:'add',radius:.1,feather:.5,points:Array.from({length:32},(_,j)=>({x:j%2?950000:50000,y:(i+j)%2?950000:50000}))}]}));
  for(let i=0;i<6;i++)items.push({id:randomUUID(),name:`Gradient ${i}`,kind:i%2?'radial':'linear',enabled:true,inverted:!!(i%2),exposure:.25,start:{x:.1,y:.1},end:{x:.9,y:.9},...(i%2?{feather:.5}:{})});
  expect((await request.put(`/api/images/${image.id}/adjustments`,{data:{...record.adjustments,local_masks:{version:1,items}}})).status()).toBe(200);
  await page.goto('/');await page.getByRole('button',{name:'Local adjustments',exact:true}).click();const canvas=page.getByRole('region',{name:'Brush mask canvas',exact:true});await expect(canvas).toHaveAttribute('aria-disabled','false');await expect(page.getByRole('dialog').getByRole('status')).toHaveCount(0);
  const times=[],requests=[];page.on('request',r=>{if(r.url().endsWith(`/api/images/${image.id}/preview`))requests.push(r.postDataJSON());});
  for(let i=0;i<3;i++){
   const previous=await page.getByTestId('linear-gradient-preview').getAttribute('src'),start=performance.now();
   await page.getByRole('checkbox',{name:'Invert mask',exact:true}).click();
   await expect.poll(()=>page.getByTestId('linear-gradient-preview').getAttribute('src'),{intervals:[10],timeout:10000}).not.toBe(previous);
   await expect.poll(()=>page.getByTestId('linear-gradient-preview').evaluate(i=>i.complete&&i.naturalWidth>0),{intervals:[10]}).toBe(true);
   times.push(performance.now()-start);
  }
  await expect.poll(()=>requests.length).toBe(6);
  await evidence(info,'mixed-budget-browser-performance',{synthetic:true,source:[600,400],brush_points:64,masks:8,click_to_decoded_preview_ms:times,poll_ms:10,preview_requests:requests.length,browser:browserName,version:browser.version(),executable:browser.browserType().executablePath(),node:process.version});
 }finally{await cleanup(page,request,owned);}
});

test('brush size accepts native character-by-character decimals without saving tool drafts',async({page,request})=>{
 const owned=[];try{
  const {image,d,canvas}=await open(page,owned);await expect.poll(async()=>(await masks(request,image.id)).length).toBe(1);
  const before=await masks(request,image.id),writes=[];
  page.on('request',r=>{if(r.method()==='PUT'&&r.url().includes(image.id))writes.push(r.url());});
  const size=d.getByRole('spinbutton',{name:'Brush size (%)',exact:true});
  await size.focus();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.press('Backspace');expect(await size.inputValue()).toBe('');
  await page.keyboard.type('0');expect(await size.inputValue()).toBe('0');await page.keyboard.type('.');await page.keyboard.type('2');
  await page.keyboard.press('Enter');await expect(size).toHaveValue('0.2');
  await expect(page.getByTestId('brush-cursor')).toHaveAttribute('r','0.6');
  await size.press('Tab');expect(await masks(request,image.id)).toEqual(before);expect(writes).toEqual([]);
  await size.focus();await size.press('ControlOrMeta+A');await page.keyboard.type('2.7');await size.press('Tab');
  expect(Number(await page.getByTestId('brush-cursor').getAttribute('r'))).toBeCloseTo(2.7/200*600,12);expect(writes).toEqual([]);
  await size.focus();await size.press('ControlOrMeta+A');await page.keyboard.type('0');await size.press('Enter');
  await expect(d.getByRole('alert')).toContainText('Use a brush size from 0.2 to 20%.');
  await canvas.focus();await page.keyboard.press('Space');
  await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(1);
  expect((await masks(request,image.id))[0].strokes[0].radius).toBe(2.7/200);
 }finally{await cleanup(page,request,owned);}
});

test('first native drag commits pending decimal size with bounded geometry and one undo step',async({page,request,browser,browserName},info)=>{
 const owned=[];try{
  const {image,d,canvas}=await open(page,owned);
  await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(0);
  await expect(d.getByRole('status')).toHaveCount(0);
  const size=d.getByRole('spinbutton',{name:'Brush size (%)',exact:true});
  const writes=[];page.on('request',r=>{if(r.method()==='PUT'&&r.url().includes(image.id))writes.push(r.postDataJSON());});
  await canvas.evaluate(svg=>{
   window.firstStroke={points:[],events:[]};let drawing=false;
   document.addEventListener('blur',e=>window.firstStroke.events.push({type:'blur',target:e.target.getAttribute('aria-label')}),true);
   for(const type of ['pointerdown','pointermove','pointerup'])svg.addEventListener(type,e=>{
    if(type==='pointerdown')drawing=true;if(!drawing)return;
    window.firstStroke.events.push({type,active:document.activeElement?.getAttribute('aria-label')});
    for(const sample of [...(e.getCoalescedEvents?.()??[]),e]){
     const p=svg.createSVGPoint();p.x=sample.clientX;p.y=sample.clientY;const q=p.matrixTransform(svg.getScreenCTM().inverse());
     const point={x:Math.round(q.x/svg.viewBox.baseVal.width*1e6),y:Math.round(q.y/svg.viewBox.baseVal.height*1e6)};
     if(JSON.stringify(point)!==JSON.stringify(window.firstStroke.points.at(-1)))window.firstStroke.points.push(point);
    }
    if(type==='pointerup')drawing=false;
   },true);
  });
  await size.focus();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.press('Backspace');
  for(const character of ['0','.','2'])await page.keyboard.type(character);
  await expect(size).toHaveValue('0.2');await expect(size).toBeFocused();expect(writes).toEqual([]);
  // No Enter, Tab, scripted blur, second drag or wait for a tool commit.
  await drag(page,canvas,[.2,.4],[.7,.6],4);
  const delivered=await page.evaluate(()=>window.firstStroke);
  await evidence(info,'first-stroke-native',{browser:browserName,version:browser.version(),node:process.version,delivered,immediateMasks:await masks(request,image.id)});
  await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length,{timeout:3000}).toBe(1);
  const painted=await masks(request,image.id);
  expect(painted[0].strokes[0]).toMatchObject({operation:'add',radius:.001,feather:.5});
  assertReceivedGeometry(delivered.points,painted[0].strokes[0].points,image.width,image.height,.001);
  expect(delivered.points.length).toBeGreaterThanOrEqual(5);await expect(canvas).toBeFocused();
  await d.getByRole('button',{name:'Undo',exact:true}).click();await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(0);
  await d.getByRole('button',{name:'Redo',exact:true}).click();await expect.poll(()=>masks(request,image.id)).toEqual(painted);
  await evidence(info,'first-stroke-persisted',{painted,undoStrokes:0,redo:await masks(request,image.id),writes});
 }finally{await cleanup(page,request,owned);}
});

test('overlay worker failure is visible, clears stale pixels and recovers by toggling overlay',async({page,request})=>{
 await page.addInitScript(()=>{const Native=window.Worker;window.Worker=class extends Native{constructor(...args){super(...args);if(!window.failedOverlay&&String(args[0]).includes('brush-overlay')){window.failedOverlay=true;setTimeout(()=>this.dispatchEvent(new ErrorEvent('error')),100);}}};});
 const owned=[];try{
  const {image,d,canvas}=await open(page,owned);
  await expect(d.getByRole('alert')).toContainText('Overlay unavailable.');
  expect(await page.getByTestId('brush-overlay').evaluate(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x!==0))).toBe(false);
  await d.getByRole('checkbox',{name:'Show mask overlay'}).uncheck();await d.getByRole('checkbox',{name:'Show mask overlay'}).check();
  await expect(d.getByRole('alert')).toHaveCount(0);
  await canvas.focus();await page.keyboard.press('Space');
  await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(1);
  await expect.poll(()=>page.getByTestId('brush-overlay').evaluate(c=>c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data[3])).toBe(115);
 }finally{await cleanup(page,request,owned);}
});

test('actual Canon brush frame reload, exact PNG detail and unchanged original',async({page,request},info)=>{
 test.setTimeout(180000);const owned=[],source=root+'test-data/cr2/single/1P5A4470.CR2';const hash=createHash('sha256').update(await fs.readFile(source)).digest('hex');
 try{
  const {image,d,canvas}=await open(page,owned,source,info);expect(image.is_raw).toBe(true);await drag(page,canvas,[.3,.3],[.65,.6],4);
  await expect.poll(async()=>(await masks(request,image.id))[0]?.strokes.length).toBe(1);const before=await masks(request,image.id);
  await d.getByRole('button',{name:'Done',exact:true}).click();await page.getByRole('button',{name:'Frame',exact:true}).click();
  const frame=page.getByRole('dialog',{name:'Frame photograph',exact:true});await frame.getByRole('button',{name:'Rotate clockwise',exact:true}).click();await number(frame,'Crop width (%)',40);await number(frame,'Crop height (%)',40);await frame.getByRole('button',{name:'Done',exact:true}).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved locally');await page.reload();expect(await masks(request,image.id)).toEqual(before);
  await parity(page,await singleExport(page,{format:'png'}));
  expect(createHash('sha256').update(await fs.readFile(source)).digest('hex')).toBe(hash);
  const storage=process.env.RAW_STUDIO_TEST_DATA_DIR||root+'.local-data/browser-tests';expect(createHash('sha256').update(await fs.readFile(`${storage}/${image.id}/original`)).digest('hex')).toBe(hash);
  await info.attach('canon-source-hash',{body:hash,contentType:'text/plain'});
 }finally{await cleanup(page,request,owned);}
});
