// Finite, real production-browser comparison UX/performance audit; private storage only.
// Run serially AFTER the unchanged baseline harness. No full RAW export or app edits.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
const root=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(path.join(root,'e2e/package.json'));
const {chromium,request,expect}=require('@playwright/test');
const output=path.resolve(process.argv[2]||path.join(root,'docs/audits/comparison-after'));
fs.mkdirSync(output,{recursive:true});
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'raw-studio-comparison-review-'));
const managed=path.join(scratch,'managed'), photos=path.join(scratch,'photos');fs.mkdirSync(photos);
const fixture=path.join(root,'test-data/cr2/single/1P5A4470.CR2');
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const hashTree=dir=>Object.fromEntries(fs.readdirSync(dir).filter(n=>fs.statSync(path.join(dir,n)).isFile()).map(n=>[n,sha(path.join(dir,n))]));
const sourcePaths=['backend/raw_studio','frontend/src','frontend/dist/assets'];
const sources=()=>Object.fromEntries(sourcePaths.map(p=>[p,hashTree(path.join(root,p))]));
const data={environment:{platform:os.platform(),arch:os.arch(),node:process.version,cpus:os.cpus().length,loadStart:os.loadavg(),fixtureSHA256:sha(fixture),sourcesBefore:sources(),scope:'Linux headless Chromium DPR1 desktop/mobile/short laptop; real HTTP, generated portrait/landscape and two linked copies of one Canon CR2 scene; no full RAW exports, no OS-cache flush, finite serial gestures, DOM/image readiness rather than compositor timing.'},runs:[],resourceSamples:[],preparation:[]};
const save=()=>fs.writeFileSync(path.join(output,'comparison.json'),JSON.stringify(data,null,2)+'\n');
const url='http://127.0.0.1:8000';let server,browser,api,sampler;const log=fs.openSync(path.join(output,'comparison-server.log'),'w');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
const left=p=>p.getByRole('region',{name:'Left photograph',exact:true});
const right=p=>p.getByRole('region',{name:'Right photograph',exact:true});
async function loaded(locator){await expect(locator).toBeVisible({timeout:30000});await expect.poll(()=>locator.evaluate(i=>i.complete&&i.naturalWidth>0&&getComputedStyle(i).visibility==='visible'),{timeout:30000,intervals:[10,25,50]}).toBe(true);}
async function pairReady(page,kind='detail'){await loaded(left(page).getByTestId('comparison-'+kind));await loaded(right(page).getByTestId('comparison-'+kind));}
async function geometry(page){return page.evaluate(()=>{
 const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,right:r.right};};
 const visible=e=>e.getClientRects().length;
 const control=e=>{const r=rect(e),inside=r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;const hit=inside?document.elementFromPoint(r.x+r.width/2,r.y+r.height/2):null;return {name:e.getAttribute('aria-label')||e.textContent||e.id,rect:r,disabled:e.disabled,inside,hit:hit?e===hit||e.contains(hit):false};};
 const focused=document.activeElement;
 return {viewport:{width:innerWidth,height:innerHeight},documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,scrollX,scrollY,focus:{tag:focused.tagName,class:focused.className,text:focused.textContent.slice(0,90),outline:getComputedStyle(focused).outline},scrollContainers:[...document.querySelectorAll('.workspace,.library,.comparison,main')].map(e=>({class:e.className,scrollTop:e.scrollTop,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight})),panes:[...document.querySelectorAll('.comparison-pane')].map(e=>({text:e.innerText,rect:rect(e),viewport:rect(e.querySelector('.comparison-viewport')),controls:[...e.querySelectorAll('button')].map(control),images:[...e.querySelectorAll('img')].map(i=>({alt:i.alt,naturalWidth:i.naturalWidth,naturalHeight:i.naturalHeight,rect:rect(i),x:i.dataset.x,y:i.dataset.y}))})),header:[...document.querySelectorAll('.comparison-header button,.comparison-header input')].map(control),libraryCards:[...document.querySelectorAll('.library-card')].slice(0,2).map(e=>({rect:rect(e),text:e.textContent})),gridPresent:!!document.querySelector('.library-grid'),controls:[...document.querySelectorAll('button')].filter(visible).slice(0,22).map(control)};
});}
async function snapshot(page,name){await page.screenshot({path:path.join(output,name+'.png'),fullPage:true});await page.screenshot({path:path.join(output,name+'-viewport.png')});return geometry(page);}
function cacheSnapshot(){const dir=path.join(managed,'.inspection-cache');let files=[];try{files=fs.readdirSync(dir).map(name=>({name,bytes:fs.statSync(path.join(dir,name)).size}));}catch{}let rss=null;try{rss=Number(fs.readFileSync(`/proc/${server.pid}/statm`,'utf8').split(/\s+/)[1])*4096;}catch{}return {t:performance.now(),rssBytes:rss,cacheFiles:files,cacheTotalBytes:files.reduce((n,f)=>n+f.bytes,0),payloadAndStagingBytes:files.filter(f=>f.name.endsWith('.npy')).reduce((n,f)=>n+f.bytes,0)};}
async function instrument(width,height,label){
 const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1});
 await context.addInitScript(()=>localStorage.setItem('raw-studio.library-view',JSON.stringify({workspace:'library'})));
 const page=await context.newPage();page.setDefaultTimeout(10000);
 const run={label,width,height,requests:[],pageErrors:[],consoleErrors:[],failed:[],samples:[],geometry:{},maxInFlight:0,maxDetailInFlight:0};data.runs.push(run);
 let phase='setup',active=new Set(),details=new Set();const byRequest=new Map();
 page.on('request',r=>{const pathname=new URL(r.url()).pathname;const row={phase,method:r.method(),path:pathname,start:performance.now(),body:r.postDataJSON()};run.requests.push(row);byRequest.set(r,row);if(/\/(preview|detail)$/.test(pathname)){active.add(r);if(pathname.endsWith('/detail'))details.add(r);row.inFlight=active.size;run.maxInFlight=Math.max(run.maxInFlight,active.size);run.maxDetailInFlight=Math.max(run.maxDetailInFlight,details.size);}});
 page.on('response',r=>{const row=byRequest.get(r.request());if(row)row.status=r.status();});
 const end=r=>{active.delete(r);details.delete(r);const row=byRequest.get(r);if(row)row.end=performance.now();};
 page.on('requestfinished',end);page.on('requestfailed',r=>{run.failed.push({phase,path:new URL(r.url()).pathname,error:r.failure()});end(r);});
 page.on('pageerror',e=>run.pageErrors.push({phase,message:e.message}));page.on('console',m=>{if(m.type()==='error')run.consoleErrors.push({phase,message:m.text()});});
 const setPhase=p=>{phase=p;};
 const time=async(flow,fn)=>{phase=flow;const start=performance.now();await fn();run.samples.push({flow,ms:performance.now()-start,cache:cacheSnapshot()});};
 return {context,page,run,setPhase,time};
}
async function selectPair(page,run,prefix){
 await page.goto(url);await button(page,'Library').click();await button(page,'Catalog').click();
 await page.getByRole('searchbox',{name:'Search filenames'}).fill(prefix);await page.getByRole('combobox',{name:'Sort by',exact:true}).selectOption('filename');await page.getByRole('combobox',{name:'Sort direction',exact:true}).selectOption('asc');
 await expect(page.locator('.library-card')).toHaveCount(2);await page.locator('.library-card').first().click();
 await expect(button(page,'Compare selected')).toBeDisabled();run.oneSelectedReason=await button(page,'Compare selected').evaluate(e=>({title:e.title,description:e.getAttribute('aria-describedby'),text:e.outerHTML}));
 await page.locator('.library-card').nth(1).click({modifiers:['Control']});await expect(button(page,'Compare selected')).toBeEnabled();
 await button(page,'Compare selected').scrollIntoViewIfNeeded();await button(page,'Compare selected').focus();run.geometry.beforeEntry=await geometry(page);run.libraryStateBefore=await page.evaluate(()=>localStorage.getItem('raw-studio.library-view'));
}
async function gesture(page,run,time,label,unlinked=false){
 const previous=await left(page).getByTestId('comparison-detail').getAttribute('data-x');const rightPrevious=await right(page).getByTestId('comparison-detail').getAttribute('data-x');
 await time(label,async()=>{const viewport=left(page).getByTestId('comparison-viewport');await viewport.focus();for(let i=0;i<8;i++)await page.keyboard.press('ArrowRight');await expect(left(page).getByTestId('comparison-detail')).not.toHaveAttribute('data-x',previous);await pairReady(page);});
 const after=await right(page).getByTestId('comparison-detail').getAttribute('data-x');run[label]={leftBefore:previous,leftAfter:await left(page).getByTestId('comparison-detail').getAttribute('data-x'),rightBefore:rightPrevious,rightAfter:after};if(unlinked)expect(after).toBe(rightPrevious);else expect(after).not.toBe(rightPrevious);
}
try{
 try{await fetch(url+'/api/health');throw Error('Port 8000 already occupied; refusing existing storage');}catch(e){if(e.message.includes('occupied'))throw e;}
 for(const name of ['canon-A.CR2','canon-B.CR2'])fs.copyFileSync(fixture,path.join(photos,name));
 server=spawn(path.join(root,'.venv/bin/python'),['-m','uvicorn','raw_studio.app:app','--host','127.0.0.1','--port','8000'],{cwd:root,env:{...process.env,RAW_STUDIO_DATA_DIR:managed},stdio:['ignore',log,log]});data.serverPid=server.pid;
 for(let i=0;i<100;i++){if(server.exitCode!==null)throw Error('Server exited');try{if((await fetch(url+'/api/health')).ok)break;}catch{}await sleep(100);}expect((await fetch(url+'/api/health')).ok).toBe(true);
 sampler=setInterval(()=>data.resourceSamples.push(cacheSnapshot()),20);
 api=await request.newContext({baseURL:url,timeout:120000});
 const folder=await api.post('/api/folders',{data:{path:photos}});expect(folder.ok()).toBe(true);const folderId=(await folder.json()).id;
 const records=[];for(const name of ['canon-A.CR2','canon-B.CR2']){const start=performance.now();const r=await api.post(`/api/folders/${folderId}/open`,{data:{path:name}});expect(r.ok()).toBe(true);records.push(await r.json());data.preparation.push({name,ms:performance.now()-start});}
 browser=await chromium.launch({headless:true});data.environment.chromium=browser.version();
 // Actual RAW pair goes FIRST on an empty decoded cache; n=1 cold pair, n=3 linked warm bursts.
 {
 const {context,page,run,setPhase,time}=await instrument(1440,900,'actual-Canon-pair');await selectPair(page,run,'canon-');
 await time('compare_fit',async()=>{await button(page,'Compare selected').click();await pairReady(page,'preview');});
 run.geometry.fit=await snapshot(page,'comparison-canon-fit');run.cacheBefore100=cacheSnapshot();
 await time('cold_first_pair_100',async()=>{await button(left(page),'100%').click();await pairReady(page);});
 run.geometry.detail=await snapshot(page,'comparison-canon-detail');
 for(let i=0;i<3;i++)await gesture(page,run,time,`warm_linked_burst_${i}`);
 await page.getByRole('checkbox',{name:'Link pan and zoom'}).uncheck();await gesture(page,run,time,'unlinked_burst',true);
 const names=await page.locator('.comparison-pane header strong').allTextContents();await time('swap',async()=>{await button(page,'Swap sides').click();await expect(page.locator('.comparison-pane header strong').first()).toHaveText(names[1]);await pairReady(page);});
 setPhase('return');await button(page,'Back to Library').click();await expect(page.getByLabel('Selected photographs',{exact:true})).toHaveText('2 selected');run.geometry.return=await geometry(page);run.libraryStateAfter=await page.evaluate(()=>localStorage.getItem('raw-studio.library-view'));await context.close();save();
 }
 // Distinct synthetic orientation/dimensions, not duplicated scene geometry.
 for(const [name,w,h] of [['synthetic-0-landscape.png',2400,1600],['synthetic-1-portrait.png',1600,2400]]){
 const png=execFileSync(path.join(root,'.venv/bin/python'),['-c',`from PIL import Image; import sys; im=Image.new('RGB',(${w},${h})); im.putdata([((x*255)//${w},(y*255)//${h},100) for y in range(${h}) for x in range(${w})]); im.save(sys.stdout.buffer,format='PNG')`]);const r=await api.post('/api/images',{multipart:{file:{name,mimeType:'image/png',buffer:png}}});expect(r.status()).toBe(201);records.push(await r.json());
 }
 data.records=records.map(r=>({id:r.id,filename:r.filename,width:r.width,height:r.height}));
 for(const [width,height] of [[1440,900],[390,844],[1280,720]]){
 const {context,page,run,setPhase,time}=await instrument(width,height,'synthetic-portrait-landscape');await selectPair(page,run,'synthetic-');
 // Hold a preview long enough to inspect truthful, pane-specific loading.
 await page.route('**/api/images/*/preview',async route=>{await sleep(350);await route.continue().catch(()=>{});});
 setPhase('entry_loading');await button(page,'Compare selected').click();await expect(left(page).locator('p[role="status"]')).toContainText('Loading preview');run.geometry.loading=await snapshot(page,`comparison-${width}-loading`);await pairReady(page,'preview');await page.unroute('**/api/images/*/preview');
 run.geometry.fit=await snapshot(page,`comparison-${width}-fit`);expect(run.geometry.fit.gridPresent).toBe(false);expect(run.geometry.fit.documentWidth).toBe(width);
 run.entryTabSequence=[];for(let i=0;i<18;i++){await page.keyboard.press('Tab');run.entryTabSequence.push(await page.evaluate(()=>{const e=document.activeElement;return {tag:e.tagName,name:e.getAttribute('aria-label')||e.textContent.slice(0,60),outline:getComputedStyle(e).outline,focusVisible:e.matches(':focus-visible')};}));}
 await time('pair_100',async()=>{await button(left(page),'100%').click();await pairReady(page);});run.geometry.detail=await snapshot(page,`comparison-${width}-detail`);
 await gesture(page,run,time,'linked_keyboard_burst');
 // Actual pointer drag, coalesced ten move events, independently check both panes.
 const old=await left(page).getByTestId('comparison-detail').getAttribute('data-x');await left(page).getByTestId('comparison-viewport').scrollIntoViewIfNeeded();const box=await left(page).getByTestId('comparison-viewport').boundingBox();
 await time('linked_pointer_drag',async()=>{await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+80,box.y+box.height/2+40,{steps:10});await page.mouse.up();await expect(left(page).getByTestId('comparison-detail')).not.toHaveAttribute('data-x',old);await pairReady(page);});
 await page.getByRole('checkbox',{name:'Link pan and zoom'}).uncheck();await gesture(page,run,time,'unlinked_keyboard_burst',true);
 await time('before',async()=>{await button(left(page),'Before').click();await expect(button(left(page),'Before')).toHaveAttribute('aria-pressed','true');await loaded(left(page).getByTestId('comparison-detail'));});expect(await button(right(page),'Before').getAttribute('aria-pressed')).toBe('false');
 run.geometry.before=await snapshot(page,`comparison-${width}-before`);
 await time('relink',async()=>{await page.getByRole('checkbox',{name:'Link pan and zoom'}).check();await pairReady(page);});
 const names=await page.locator('.comparison-pane header strong').allTextContents();await time('swap',async()=>{await button(page,'Swap sides').click();await expect(page.locator('.comparison-pane header strong').first()).toHaveText(names[1]);await pairReady(page);});expect(await button(right(page),'Before').getAttribute('aria-pressed')).toBe('true');
 setPhase('injected_detail_failure');await page.route('**/api/images/*/detail',r=>r.fulfill({status:503,json:{detail:'Audit injected comparison detail failure'}}));await button(left(page),'Before').click();await expect(button(left(page),'Retry detail')).toBeVisible();run.geometry.detailError=await snapshot(page,`comparison-${width}-detail-error`);
 await page.unroute('**/api/images/*/detail');await time('detail_retry',async()=>{await button(left(page),'Retry detail').click();await pairReady(page);});
 setPhase('injected_preview_failure');await page.route('**/api/images/*/preview',r=>r.fulfill({status:503,json:{detail:'Audit injected comparison preview failure'}}));await button(left(page),'Fit').click();await expect(button(left(page),'Retry preview')).toBeVisible();await expect(button(right(page),'Retry preview')).toBeVisible();run.geometry.previewError=await snapshot(page,`comparison-${width}-preview-error`);
 await page.unroute('**/api/images/*/preview');await time('preview_retry',async()=>{await button(left(page),'Retry preview').click();await loaded(left(page).getByTestId('comparison-preview'));await button(right(page),'Retry preview').click();await pairReady(page,'preview');});
 // Reach every control through real browser scrolling; inspect center hit and focus style.
 setPhase('control_reachability');run.reachability=[];for(const locator of [button(page,'Back to Library'),button(page,'Swap sides'),button(page,'Edit left'),button(page,'Edit right'),button(left(page),'Before'),button(left(page),'100%'),button(right(page),'Before'),button(right(page),'100%')]){await locator.scrollIntoViewIfNeeded();await locator.focus();run.reachability.push(await locator.evaluate(e=>{const r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {name:e.textContent,y:r.y,bottom:r.bottom,width:r.width,height:r.height,hit:hit===e||e.contains(hit),outline:getComputedStyle(e).outline};}));}
 // Prevent global culling from writing through comparison.
 await left(page).getByTestId('comparison-viewport').focus();setPhase('classification_shortcuts');await page.keyboard.press('p');await page.keyboard.press('x');await sleep(100);
 setPhase('return');await button(page,'Back to Library').click();await expect(page.getByLabel('Selected photographs',{exact:true})).toHaveText('2 selected');run.geometry.return=await snapshot(page,`comparison-${width}-return`);run.libraryStateAfter=await page.evaluate(()=>localStorage.getItem('raw-studio.library-view'));expect(await page.getByRole('searchbox',{name:'Search filenames'}).inputValue()).toBe('synthetic-');
 // Exit while the real request is held; aborted work cannot resurrect comparison.
 setPhase('exit_loading');await page.route('**/api/images/*/preview',async route=>{await sleep(700);await route.continue().catch(()=>{});});const pendingPreview=page.waitForRequest(r=>r.url().endsWith('/preview'));await button(page,'Compare selected').click();await pendingPreview;await expect(left(page).locator('p[role="status"]')).toBeVisible();await left(page).getByTestId('comparison-viewport').focus();await page.keyboard.press('Escape');await expect(page.getByRole('region',{name:'Photo comparison',exact:true})).toHaveCount(0);await sleep(1000);await expect(page.getByRole('region',{name:'Photo comparison',exact:true})).toHaveCount(0);run.exitLoadingNoResurrection=true;run.exitPreviewActuallyStarted=true;await page.unroute('**/api/images/*/preview');
 run.noComparisonClassificationWrites=!run.requests.some(r=>r.phase==='classification_shortcuts'&&r.path.endsWith('/review'));await context.close();save();
 }
 data.sourceCopiesUnchanged=fs.readdirSync(photos).every(n=>sha(path.join(photos,n))===data.environment.fixtureSHA256);data.originalUnchanged=sha(fixture)===data.environment.fixtureSHA256;
 data.environment.sourcesAfter=sources();data.environment.sourcesUnchanged=JSON.stringify(data.environment.sourcesBefore)===JSON.stringify(data.environment.sourcesAfter);data.environment.loadEnd=os.loadavg();
}catch(e){data.failure={message:e.message,stack:e.stack};process.exitCode=1;}
finally{
 if(sampler)clearInterval(sampler);if(browser)await browser.close();if(api)await api.dispose();
 if(server&&server.exitCode===null){server.kill('SIGTERM');await new Promise(resolve=>{server.once('exit',resolve);setTimeout(()=>{server.kill('SIGKILL');resolve();},5000).unref();});}
 data.serverClosed=!server||server.exitCode!==null||server.signalCode!==null;fs.closeSync(log);fs.rmSync(scratch,{recursive:true,force:true});data.scratchRemoved=!fs.existsSync(scratch);
 for(const run of data.runs){run.requestSummary={raw:run.requests.length,preview:run.requests.filter(r=>r.path.endsWith('/preview')).length,detail:run.requests.filter(r=>r.path.endsWith('/detail')).length,byPhase:Object.fromEntries(Object.entries(Object.groupBy(run.requests,r=>r.phase)).map(([k,rows])=>[k,{raw:rows.length,preview:rows.filter(r=>r.path.endsWith('/preview')).length,detail:rows.filter(r=>r.path.endsWith('/detail')).length}]))};}
 data.resources={sampleCount:data.resourceSamples.length,intervalMs:20,maxSampledRssBytes:Math.max(...data.resourceSamples.map(r=>r.rssBytes||0)),maxSampledCacheTotalBytes:Math.max(...data.resourceSamples.map(r=>r.cacheTotalBytes)),maxSampledPayloadAndStagingBytes:Math.max(...data.resourceSamples.map(r=>r.payloadAndStagingBytes)),scope:'20ms Linux server RSS and all cache filenames including both slots/descriptors/staging. Sampling may miss transients; RSS not a bound; browser/renderer RSS excluded.'};save();console.log(JSON.stringify({failure:data.failure,serverClosed:data.serverClosed,resources:data.resources,runs:data.runs.map(r=>({label:r.label,width:r.width,samples:r.samples.map(s=>({flow:s.flow,ms:s.ms})),requests:r.requestSummary,maxInFlight:r.maxInFlight,maxDetailInFlight:r.maxDetailInFlight,pageErrors:r.pageErrors}))},null,2));
}
