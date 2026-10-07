import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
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

// Trace snapshots perturb this timed driver: the frozen pre-geometry bundle
// also fails at 201–206ms with tracing, and passes 3/3 without. Keep every
// latency threshold, native event, frame/long-task probe and failure screenshot.
test.use({trace:'off'});
test('overlay-on native drawing near 64 points keeps event-to-frame, release and Escape responsive',async({page,request,browser,browserName},info)=>{
 const owned=[];try{
  const {image,d}=await open(page,owned);await d.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');await page.goto('about:blank');
  const record=await(await request.get(`/api/images/${image.id}`)).json();
  const mask={...record.adjustments.local_masks.items[0],strokes:[{operation:'add',radius:.05,feather:.5,points:Array.from({length:48},(_,j)=>({x:j%2?950000:50000,y:j%3?800000:200000}))}]};
  expect((await request.put(`/api/images/${image.id}/adjustments`,{data:{...record.adjustments,local_masks:{version:1,items:[mask]}}})).status()).toBe(200);
  await page.goto('/');await page.getByRole('button',{name:'Local adjustments',exact:true}).click();
  const canvas=d.getByRole('region',{name:'Brush mask canvas',exact:true});await expect(canvas).toHaveAttribute('aria-disabled','false');await canvas.scrollIntoViewIfNeeded();
  await expect.poll(()=>page.getByTestId('brush-overlay').evaluate(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x!==0))).toBe(true);
  await page.evaluate(()=>{window.drawProbe={events:[],longtasks:[]};if(PerformanceObserver.supportedEntryTypes.includes('longtask'))new PerformanceObserver(list=>window.drawProbe.longtasks.push(...list.getEntries().map(x=>({start:x.startTime,duration:x.duration})))).observe({type:'longtask'});for(const type of ['pointerdown','pointermove','pointerup','keydown'])document.addEventListener(type,e=>{const at=performance.now(),row={type,key:e.key,at};window.drawProbe.events.push(row);requestAnimationFrame(()=>requestAnimationFrame(()=>{row.frame=performance.now()-at;}));},true);});
  const b=await canvas.boundingBox(),delivered=[];
  await page.mouse.move(b.x+b.width*.2,b.y+b.height*.4);await page.mouse.down();
  for(let i=1;i<=12;i++){const at=performance.now();await page.mouse.move(b.x+b.width*(.2+i*.04),b.y+b.height*(i%2?.45:.4));await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));delivered.push(performance.now()-at);}
  let at=performance.now();await page.mouse.up();const release_ms=performance.now()-at;
  await expect.poll(async()=>(await masks(request,image.id))[0].strokes.length).toBe(2);
  expect((await masks(request,image.id))[0].strokes[1].points).toHaveLength(13);
  await page.mouse.move(b.x+b.width*.2,b.y+b.height*.6);await page.mouse.down();await page.mouse.move(b.x+b.width*.25,b.y+b.height*.6);at=performance.now();await page.keyboard.press('Escape');const escape_ms=performance.now()-at;await page.mouse.up();
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const measured=await page.evaluate(()=>window.drawProbe);
  await evidence(info,'during-drag-overlay',{browser:browserName,version:browser.version(),node:process.version,selected_points:48,delivered_move_ms:delivered,release_ms,escape_ms,...measured});
  expect(Math.max(...delivered)).toBeLessThan(200);expect(release_ms).toBeLessThan(150);expect(escape_ms).toBeLessThan(150);
  expect(Math.max(...measured.events.map(e=>e.frame||0))).toBeLessThan(150);
  expect(measured.longtasks.filter(x=>x.duration>=100)).toEqual([]);
  expect((await masks(request,image.id))[0].strokes.length).toBe(2);
  await expect.poll(()=>page.getByTestId('brush-overlay').evaluate(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x!==0))).toBe(true);
  await expect(d.getByRole('alert')).toHaveCount(0);
 }finally{await cleanup(page,request,owned);}
});
