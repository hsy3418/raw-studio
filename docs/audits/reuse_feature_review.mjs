// Finite production-only audit; does not build or modify application/e2e files.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
const root=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(path.join(root,'e2e/package.json'));
const {chromium,request,expect}=require('@playwright/test');
const out=path.resolve(process.argv[2]||path.join(root,'docs/audits/reuse-after/feature'));
fs.mkdirSync(out,{recursive:true});
const scratch=fs.mkdtempSync('/tmp/raw-studio-reuse-feature-');
process.env.RAW_STUDIO_URL='http://127.0.0.1:8000';
process.env.RAW_STUDIO_TEST_DATA_DIR=path.join(scratch,'managed');
const {syntheticPng,saved,current,browse,card,develop,reuseMenu,onlyCategories}=await import('../../e2e/reuse-helpers.js');
const url=process.env.RAW_STUDIO_URL;
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const hashes=()=>Object.fromEntries(fs.readdirSync(path.join(root,'frontend/dist/assets')).sort().map(n=>[n,sha(path.join(root,'frontend/dist/assets',n))]));
const result={bundleBefore:hashes(),environment:{platform:os.platform(),arch:os.arch(),node:process.version,scope:'Synthetic 960x640 / 640x960 PNGs, four fresh photos per viewport; n=3 copy/apply/create/preset-apply. Real HTTP except explicit partial failure and held cancellation. Linux headless Chromium, no throttling, no OS cache flush. Resource samples: current uvicorn RSS every 50ms; recursive managed disk bytes every 250ms; excludes Chromium/children; sampled maxima are not bounds.'},viewports:[],resources:[],samples:[],scratch};
let server,browser,api,rssTimer,diskTimer; let disk=0; let phase='setup';
const log=fs.openSync(path.join(out,'server.log'),'w');
const save=()=>fs.writeFileSync(path.join(out,'feature.json'),JSON.stringify(result,null,2)+'\n');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function portFree(){await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(8000,'127.0.0.1',()=>s.close(resolve));});}
function diskBytes(dir){if(!fs.existsSync(dir))return 0;return fs.readdirSync(dir,{withFileTypes:true}).reduce((n,e)=>{const p=path.join(dir,e.name);try{return n+(e.isDirectory()?diskBytes(p):fs.statSync(p).size);}catch{return n;}},0);}
async function geometry(page){return page.evaluate(()=>{
 const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
 const el=e=>{const r=rect(e),inside=r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,h=inside?document.elementFromPoint(r.x+r.width/2,r.y+r.height/2):null,s=getComputedStyle(e);return {tag:e.tagName,name:(e.getAttribute('aria-label')||e.textContent||e.id).trim().slice(0,100),rect:r,inViewport:inside,hit:!!h&&(h===e||e.contains(h)),scrollTop:e.scrollTop,clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,overflowY:s.overflowY,outline:s.outline,focusVisible:e.matches(':focus-visible')};};
 const img=document.querySelector('[data-testid="photo-preview"]');let fitted=null;
 if(img&&img.naturalWidth){const r=rect(img),scale=Math.min(r.width/img.naturalWidth,r.height/img.naturalHeight);fitted={width:img.naturalWidth*scale,height:img.naturalHeight*scale,element:r,sourceWidth:img.naturalWidth,sourceHeight:img.naturalHeight};}
 return {width:innerWidth,height:innerHeight,scrollX,scrollY,documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,active:el(document.activeElement),fitted,elements:Object.fromEntries(['dialog[open]','.library-toolbar','.library-query','.library-grid','.library-card','.edit-reuse-menu','.edit-transfer-targets','[aria-label="Edit reuse results"]'].map(s=>[s,[...document.querySelectorAll(s)].slice(0,4).map(el)])),controls:[...document.querySelectorAll('button,input,select,[role="menuitem"]')].filter(e=>e.getClientRects().length).map(el)};
 });}
async function snap(page,obs,name){obs.geometry[name]=await geometry(page);await page.screenshot({path:path.join(out,`${obs.width}-${name}.png`)});}
async function loaded(page){await expect.poll(()=>page.getByTestId('photo-preview').evaluate(e=>e.complete&&e.naturalWidth>0),{timeout:30000,intervals:[10,25,50]}).toBe(true);}
async function terminalResults(page){const r=page.getByRole('region',{name:'Edit reuse results',exact:true});await expect(button(r,'Close')).toBeVisible();return r;}
async function closeResults(page){const r=page.getByRole('region',{name:'Edit reuse results',exact:true});if(await r.count())await button(r,'Close').click();}
async function libraryState(page){return page.evaluate(()=>({query:document.querySelector('input[type="search"]')?.value,selected:document.querySelector('[aria-label="Selected photographs"]')?.textContent,gridScroll:document.querySelector('.library-grid')?.scrollTop,cards:document.querySelectorAll('.library-card').length}));}
try{
 await portFree();
 server=spawn(path.join(root,'.venv/bin/python'),['-m','uvicorn','raw_studio.app:app','--host','127.0.0.1','--port','8000'],{cwd:root,env:{...process.env,RAW_STUDIO_DATA_DIR:process.env.RAW_STUDIO_TEST_DATA_DIR},stdio:['ignore',log,log]});result.serverPid=server.pid;
 diskTimer=setInterval(()=>{disk=diskBytes(process.env.RAW_STUDIO_TEST_DATA_DIR);},250);
 rssTimer=setInterval(()=>{try{result.resources.push({ms:performance.now(),phase,rssBytes:Number(fs.readFileSync(`/proc/${server.pid}/statm`,'utf8').split(/\s+/)[1])*4096,diskBytes:disk});}catch{}},50);
 for(let i=0;i<100;i++){if(server.exitCode!==null)throw Error('Server exited');try{if((await fetch(url+'/api/health')).ok)break;}catch{}await sleep(100);}
 result.health={};for(const route of ['/api/health','/']){const r=await fetch(url+route);result.health[route]={status:r.status,body:await r.text()};expect(r.status).toBe(200);}
 api=await request.newContext({baseURL:url,timeout:30000});browser=await chromium.launch({headless:true});result.environment.chromium=browser.version();
 for(const [width,height] of [[1440,900],[1280,720],[390,844]]){
  const context=await browser.newContext({baseURL:url,viewport:{width,height},deviceScaleFactor:1});
  await context.addInitScript(()=>{if(location.protocol==='http:')localStorage.setItem('raw-studio.library-view',JSON.stringify({workspace:'library'}));});
  const page=await context.newPage();page.setDefaultTimeout(6000);
  const obs={width,height,requests:[],errors:[],consoleErrors:[],geometry:{},keyboard:[],checks:[],maxApplyInFlight:0};result.viewports.push(obs);
  const tracked=new Map();let activeApply=0;
  page.on('request',r=>{const row={phase,method:r.method(),url:r.url(),path:new URL(r.url()).pathname,startMs:performance.now(),body:r.postData()};obs.requests.push(row);tracked.set(r,row);if(row.path.endsWith('/apply-edits')){activeApply++;obs.maxApplyInFlight=Math.max(obs.maxApplyInFlight,activeApply);row.applyInFlight=activeApply;}});
  page.on('response',r=>{const row=tracked.get(r.request());if(row)row.status=r.status();});
  const finish=(r,error)=>{const row=tracked.get(r);if(!row||row.endMs)return;row.endMs=performance.now();row.durationMs=row.endMs-row.startMs;if(error)row.error=error;if(row.path.endsWith('/apply-edits'))activeApply--;};
  page.on('requestfinished',r=>finish(r));page.on('requestfailed',r=>finish(r,r.failure()));
  page.on('pageerror',e=>obs.errors.push({phase,message:e.message}));page.on('console',m=>{if(m.type()==='error')obs.consoleErrors.push({phase,message:m.text()});});
  const prefix=`feature-${width}`;const rows=[];phase=`${width}:fixture_setup`;
  for(let i=0;i<4;i++){const bytes=syntheticPng(i===1?640:960,i===1?960:640);const r=await api.post('/api/images',{multipart:{file:{name:`${prefix}-${i}.png`,mimeType:'image/png',buffer:bytes}}});expect(r.status()).toBe(201);rows.push(await r.json());}
  obs.rows=rows.map(r=>({id:r.id,filename:r.filename}));obs.originalBefore=Object.fromEntries(rows.map(r=>[r.id,sha(path.join(process.env.RAW_STUDIO_TEST_DATA_DIR,r.id,'original'))]));
  await browse(page,prefix);await expect(page.locator('.library-card')).toHaveCount(4);await snap(page,obs,'library-before-card-scroll');
  await develop(page,rows[0]);await snap(page,obs,'develop-before-reuse-scroll');
  const trigger=button(page,'Edit reuse');await trigger.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');obs.keyboard.push({step:'trigger-real-tab',state:(await geometry(page)).active});
  await page.keyboard.press('Enter');await expect(page.getByRole('menuitem',{name:'Copy edits',exact:true})).toBeFocused();obs.keyboard.push({step:'menu',state:(await geometry(page)).active});await snap(page,obs,'menu-before-control-scroll');
  await page.keyboard.press('Enter');let dialog=page.getByRole('dialog',{name:'Copy edits',exact:true});await expect(button(dialog,'Cancel')).toBeFocused();await snap(page,obs,'copy-keyboard-before-control-scroll');
  obs.keyboard.push({step:'copy-initial-cancel',state:(await geometry(page)).active});await page.keyboard.press('Tab');obs.keyboard.push({step:'copy-tab',state:(await geometry(page)).active});await page.keyboard.press('Escape');await expect(trigger).toBeFocused();obs.keyboard.push({step:'copy-escape-return',state:(await geometry(page)).active});
  const timed=async(flow,rep,fn)=>{phase=`${width}:${flow}:${rep}`;const start=performance.now();await fn();result.samples.push({width,height,flow,rep,ms:performance.now()-start});};
  const selectTargets=async()=>{phase=`${width}:target_selection_setup`;await browse(page,prefix,false);await card(page,rows[1]).click();await card(page,rows[2]).click({modifiers:['Control']});};
  const source=async(value)=>{phase=`${width}:source_setup`;await browse(page,prefix,false);await develop(page,rows[0]);await page.getByRole('slider',{name:'Exposure',exact:true}).fill(String(value));await expect(page.getByTestId('save-status')).toHaveText('Saved locally');await expect.poll(async()=>(await current(api,rows[0].id)).adjustments.exposure).toBe(value);await loaded(page);};
  const verifyTargets=async(value)=>{for(const row of rows.slice(1,3))expect((await current(api,row.id)).adjustments.exposure).toBe(value);};
  const presetIds=[];
  for(let rep=0;rep<3;rep++){
   await source(.5+rep*.5);
   await timed('category_copy',rep,async()=>{dialog=await reuseMenu(page,'Copy edits');await onlyCategories(dialog,['Exposure']);await button(dialog,'Copy selected categories').click();await expect(dialog).not.toBeVisible();});
   await selectTargets();const before=await libraryState(page);
   dialog=await reuseMenu(page,'Paste edits');if(rep===0)await snap(page,obs,'paste-before-control-scroll');await onlyCategories(dialog,['Exposure']);
   await timed('category_apply',rep,async()=>{await button(dialog,'Apply edits').click();await terminalResults(page);});await verifyTargets(.5+rep*.5);await sleep(150);
   const after=await libraryState(page);expect(after).toEqual(before);obs.checks.push({kind:'library-return',rep,before,after});if(rep===0)await snap(page,obs,'apply-results-before-close-scroll');await closeResults(page);
   await source(.75+rep*.5);dialog=await reuseMenu(page,'Presets');if(rep===0)await snap(page,obs,'presets-before-control-scroll');
   await timed('preset_create',rep,async()=>{await dialog.getByRole('textbox',{name:'Preset name',exact:true}).fill(`${prefix}-preset-${rep}`);await onlyCategories(dialog,['Exposure']);const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/presets'&&r.request().method()==='POST');await button(dialog,'Save preset').click();const r=await response;expect(r.status()).toBe(201);const record=await r.json();presetIds.push(record.id);await expect(dialog.getByRole('combobox',{name:'Preset',exact:true})).toHaveValue(record.id);expect(record.transfer.categories).toEqual({exposure:{exposure:.75+rep*.5}});});
   await button(dialog,'Close dialog').click();await selectTargets();dialog=await reuseMenu(page,'Presets');await dialog.getByRole('combobox',{name:'Preset',exact:true}).selectOption(presetIds[rep]);await button(dialog,'Apply preset').click();dialog=page.getByRole('dialog',{name:'Paste edits',exact:true});await onlyCategories(dialog,['Exposure']);
   await timed('preset_apply',rep,async()=>{await button(dialog,'Apply edits').click();await terminalResults(page);});await verifyTargets(.75+rep*.5);await sleep(150);await closeResults(page);
  }
  // Real UI rename, portable download/import, deletion cancellation, deletion, reload.
  phase=`${width}:preset_lifecycle`;dialog=await reuseMenu(page,'Presets');await dialog.getByRole('combobox',{name:'Preset',exact:true}).selectOption(presetIds[0]);await dialog.getByRole('textbox',{name:'Preset name',exact:true}).fill(`${prefix}-renamed`);await button(dialog,'Rename preset').click();
  await expect.poll(async()=>(await(await api.get('/api/presets')).json()).presets.find(p=>p.id===presetIds[0]).name).toBe(`${prefix}-renamed`);
  const dl=page.waitForEvent('download');await button(dialog,'Export preset').click();const download=await dl;expect(await download.failure()).toBeNull();const bytes=fs.readFileSync(await download.path());const portable=JSON.parse(bytes);fs.writeFileSync(path.join(out,`${width}-exported-preset.json`),bytes);expect(portable.name).toBe(`${prefix}-renamed`);
  const importedResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/presets'&&r.request().method()==='POST');await dialog.getByLabel('Import preset',{exact:true}).setInputFiles({name:'audit.json',mimeType:'application/json',buffer:bytes});const imported=await(await importedResponse).json();presetIds.push(imported.id);await expect(dialog.getByRole('combobox',{name:'Preset',exact:true})).toHaveValue(imported.id);
  expect(imported.transfer).toEqual(portable.transfer);await button(dialog,'Delete preset').click();let confirmation=page.getByRole('dialog',{name:'Delete preset?',exact:true});await expect(button(confirmation,'Cancel')).toBeFocused();await snap(page,obs,'delete-before-control-scroll');await button(confirmation,'Cancel').click();expect((await(await api.get('/api/presets')).json()).presets.some(p=>p.id===imported.id)).toBe(true);
  await button(dialog,'Delete preset').click();confirmation=page.getByRole('dialog',{name:'Delete preset?',exact:true});await button(confirmation,'Delete preset').click();await expect.poll(async()=>(await(await api.get('/api/presets')).json()).presets.some(p=>p.id===imported.id)).toBe(false);await button(dialog,'Close dialog').click();await page.reload();await button(page,'Edit reuse').waitFor();dialog=await reuseMenu(page,'Presets');await dialog.getByRole('combobox',{name:'Preset',exact:true}).selectOption(presetIds[0]);obs.checks.push({kind:'preset-lifecycle',renamed:portable.name,exportImportEqual:true,deleteCancelPreserved:true,reloadRetained:true});await button(dialog,'Close dialog').click();
  // Partial failure: one explicit 422, next target still succeeds.
  await source(2.25);dialog=await reuseMenu(page,'Copy edits');await onlyCategories(dialog,['Exposure']);await button(dialog,'Copy selected categories').click();await selectTargets();phase=`${width}:injected_partial`;
  const old=(await current(api,rows[1].id)).adjustments;await page.route(`**/api/images/${rows[1].id}/apply-edits`,r=>r.fulfill({status:422,json:{detail:'Audit injected incompatible target'}}));dialog=await reuseMenu(page,'Paste edits');await onlyCategories(dialog,['Exposure']);await button(dialog,'Apply edits').click();let results=await terminalResults(page);await expect(results).toContainText('Audit injected incompatible target');expect((await current(api,rows[1].id)).adjustments).toEqual(old);expect((await current(api,rows[2].id)).adjustments.exposure).toBe(2.25);obs.checks.push({kind:'partial',text:await results.innerText(),failedTargetPreserved:true,nextSucceeded:true});await snap(page,obs,'partial-results');await page.unroute(`**/api/images/${rows[1].id}/apply-edits`);await closeResults(page);
  // Cancellation gate is before server dispatch: proves UI sequencing, not native interruption.
  await source(2.5);dialog=await reuseMenu(page,'Copy edits');await onlyCategories(dialog,['Exposure']);await button(dialog,'Copy selected categories').click();await browse(page,prefix,false);await card(page,rows[1]).click();await card(page,rows[3]).click({modifiers:['Shift']});
  phase=`${width}:cancel`;let release,arrived=false;const gate=new Promise(r=>release=r);const cancelRequests=[];const old2=await current(api,rows[2].id),old3=await current(api,rows[3].id);
  await page.route('**/api/images/*/apply-edits',async route=>{cancelRequests.push(new URL(route.request().url()).pathname);if(cancelRequests.length===1){arrived=true;await gate;}await route.continue();});
  try{dialog=await reuseMenu(page,'Paste edits');await onlyCategories(dialog,['Exposure']);await button(dialog,'Apply edits').click();await expect.poll(()=>arrived).toBe(true);results=page.getByRole('region',{name:'Edit reuse results',exact:true});await snap(page,obs,'cancel-before-control-scroll');await button(results,'Cancel applying').click();release();await terminalResults(page);expect(cancelRequests).toHaveLength(1);expect((await current(api,rows[1].id)).adjustments.exposure).toBe(2.5);expect((await current(api,rows[2].id)).adjustments).toEqual(old2.adjustments);expect((await current(api,rows[3].id)).adjustments).toEqual(old3.adjustments);obs.checks.push({kind:'cancel',requests:cancelRequests,text:await results.innerText(),remainingPreserved:true});}finally{release();await page.unrouteAll({behavior:'wait'});}await closeResults(page);
  // Active Develop apply: capture per-target render work, as distinct from Library batch.
  phase=`${width}:active_develop_setup`;await develop(page,rows[3]);phase=`${width}:active_develop_apply`;dialog=await reuseMenu(page,'Paste edits');await onlyCategories(dialog,['Exposure']);await button(dialog,'Apply edits').click();await terminalResults(page);await loaded(page);await sleep(400);expect((await current(api,rows[3].id)).adjustments.exposure).toBe(2.5);await snap(page,obs,'active-develop-after-apply');await closeResults(page);await snap(page,obs,'active-develop-after-results-closed');
  obs.originalAfter=Object.fromEntries(rows.map(r=>[r.id,sha(path.join(process.env.RAW_STUDIO_TEST_DATA_DIR,r.id,'original'))]));expect(obs.originalAfter).toEqual(obs.originalBefore);
  phase=`${width}:cleanup`;await page.goto('about:blank');await context.close();
  for(const row of rows)expect((await api.delete(`/api/images/${row.id}`)).status()).toBe(204);
  const presets=(await(await api.get('/api/presets')).json()).presets;for(const p of presets.filter(p=>presetIds.includes(p.id)))expect((await api.delete(`/api/presets/${p.id}?expected_revision=${p.revision}`)).status()).toBe(204);
  expect((await(await api.get('/api/images')).json())).toEqual([]);expect((await(await api.get('/api/presets')).json()).presets).toEqual([]);obs.emptyAfterCleanup=true;save();
 }
 result.complete=true;
}catch(e){result.failure={phase,message:e.message,stack:e.stack};console.error(e);process.exitCode=1;}
finally{
 if(browser)await browser.close();if(api)await api.dispose();clearInterval(rssTimer);clearInterval(diskTimer);
 result.diskBeforeRemoval=diskBytes(scratch);
 if(server&&server.exitCode===null){server.kill('SIGTERM');await new Promise(resolve=>{server.once('exit',resolve);setTimeout(()=>{server.kill('SIGKILL');resolve();},8000).unref();});}
 fs.closeSync(log);fs.rmSync(scratch,{recursive:true,force:true});result.scratchRemoved=!fs.existsSync(scratch);result.serverClosed=!server||!fs.existsSync(`/proc/${server.pid}`);try{await portFree();result.portFree=true;}catch(e){result.portFree=false;result.portError=e.message;}
 result.bundleAfter=hashes();result.bundleUnchanged=JSON.stringify(result.bundleBefore)===JSON.stringify(result.bundleAfter);save();console.log(JSON.stringify({complete:result.complete,failure:result.failure,serverClosed:result.serverClosed,portFree:result.portFree,scratchRemoved:result.scratchRemoved,samples:result.samples.length}));
}
