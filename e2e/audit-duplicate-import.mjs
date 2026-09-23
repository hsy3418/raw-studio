import {chromium,request} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url)),out=path.resolve(process.argv[2]);await fs.mkdir(out,{recursive:true});
const baseURL=process.env.RAW_STUDIO_URL||'http://127.0.0.1:8000',api=await request.newContext({baseURL}),browser=await chromium.launch({headless:true});
const baseline=await(await api.get('/api/images')).json(),owned=[],samples=[],events=[];let phase='setup';
const persist=()=>fs.writeFile(path.join(out,'measurements.json'),JSON.stringify({baselineIds:baseline.map(x=>x.id),owned,samples,events},null,2));
try{
 for(const viewport of [{width:1366,height:900},{width:1280,height:800},{width:390,height:844}]){
  const context=await browser.newContext({baseURL,viewport}),page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>events.push({phase,error:e.message}));
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  const buffer=execFileSync(root+'.venv/bin/python',['-c',`from PIL import Image;import sys;Image.new('RGB',(96,64),(${viewport.width%255},111,151)).save(sys.stdout.buffer,format='PNG')`]);
  const prefix=randomUUID();
  for(const name of [`${prefix}.png`,`${prefix}-renamed.png`]){
   phase=`${viewport.width}-${name}`;const start=performance.now();const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add photos',exact:true}).click();
   const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');await(await choosing).setFiles({name,mimeType:'image/png',buffer});
   const r=await response,record=await r.json();if(r.status()===201)owned.push(record.id);await persist();
   await page.waitForFunction(()=>![...document.querySelectorAll('button')].find(b=>b.textContent==='Add photos')?.disabled);
   const ms=performance.now()-start;
   const geometry=await page.evaluate(()=>{
    const measure=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return{top:r.top,bottom:r.bottom,width:r.width,height:r.height,hit:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};};
    return{scroll:scrollY,viewport:{width:innerWidth,height:innerHeight},card:measure('.library-card'),filename:measure('.library-filename'),feedback:measure('[aria-label="Import results"]'),text:document.body.innerText};
   });
   samples.push({phase,viewport,status:r.status(),ms,catalogCount:(await(await api.get('/api/images')).json()).length,geometry});await page.screenshot({path:path.join(out,`${samples.length}-${viewport.width}.png`),fullPage:true});await persist();
  }
  await context.close();
 }
}finally{
 await browser.close();for(const id of owned){const r=await api.delete(`/api/images/${id}`);if(r.status()!==204)throw new Error(`cleanup ${id}: ${r.status()}`);}
 const after=await(await api.get('/api/images')).json();if(JSON.stringify(after.map(x=>x.id).sort())!==JSON.stringify(baseline.map(x=>x.id).sort()))throw new Error('Catalog preservation failed');
 await persist();await api.dispose();
}
console.log(`Saved ${samples.length} real import observations; owned fixture cleanup verified: ${out}`);
