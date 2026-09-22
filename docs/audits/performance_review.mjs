// Reusable production-browser probe. Run with Node 22 from repo root.
// NODE22=... node docs/audits/performance_review.mjs [output-dir]
// Owns a fresh loopback :8000 server and temp storage, closes both in finally.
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
const output=path.resolve(process.argv[2]||path.join(root,'docs/audits/comparison-baseline'));
fs.mkdirSync(output,{recursive:true});
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'raw-studio-browser-review-'));
const url='http://127.0.0.1:8000';
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const fixture=path.join(root,'test-data/cr2/single/1P5A4470.CR2');
const bundleHashes=()=>Object.fromEntries(fs.readdirSync(path.join(root,'frontend/dist/assets')).map(n=>[n,sha(path.join(root,'frontend/dist/assets',n))]));
const result={environment:{platform:os.platform(),arch:os.arch(),node:process.version,cpus:os.cpus().length,loadStart:os.loadavg(),commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root}).toString().trim(),fixtureSHA256:sha(fixture),bundleBefore:bundleHashes(),scope:'Linux headless Chromium production static bundle, real HTTP and image loading; 12 synthetic 960x640 PNG imports plus one actual Canon CR2 UI import; 3 repeats per viewport, no CPU/network throttling, OS caches not flushed, no competing local RAW suite; not Mac or physical mobile evidence.'},imports:[],viewports:[],samples:[]};
let server,browser,api;
const log=fs.openSync(path.join(output,'server.log'),'w');
const save=()=>fs.writeFileSync(path.join(output,'browser.json'),JSON.stringify(result,null,2)+'\n');
async function loaded(locator){await expect(locator).toBeVisible();await expect.poll(()=>locator.evaluate(i=>i.complete&&i.naturalWidth>0),{timeout:30000,intervals:[10,25,50]}).toBe(true);}
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function geometry(page){return page.evaluate(()=>{
 const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,right:r.right};};
 const selected=['.library-toolbar','.library-query','.library-review','.library-grid','.library-card','[data-testid="photo-preview"]','[data-testid="detail-region"]'];
 const elements=Object.fromEntries(selected.map(s=>[s,Array.from(document.querySelectorAll(s)).slice(0,2).map(e=>({rect:rect(e),text:e.textContent.slice(0,160),naturalWidth:e.naturalWidth,naturalHeight:e.naturalHeight}))]));
 const controls=Array.from(document.querySelectorAll('button,input,select')).filter(e=>e.getClientRects().length).map(e=>{const r=rect(e),name=e.getAttribute('aria-label')||e.textContent||e.id;const inside=r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;const hit=inside?document.elementFromPoint(r.x+r.width/2,r.y+r.height/2):null;return {name:name.trim().slice(0,70),rect:r,inViewport:inside,hit:hit?e===hit||e.contains(hit):false};});
 const img=document.querySelector('[data-testid="photo-preview"]');let fitted=null;if(img&&img.naturalWidth){const r=rect(img),scale=Math.min(r.width/img.naturalWidth,r.height/img.naturalHeight);fitted={width:img.naturalWidth*scale,height:img.naturalHeight*scale,element:r};}
 return {width:innerWidth,height:innerHeight,scrollX,scrollY,documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,elements,controls,fitted,active:{tag:document.activeElement.tagName,text:document.activeElement.textContent.slice(0,100)}};
});}
async function snapshot(page,name){await page.screenshot({path:path.join(output,name+'.png'),fullPage:true});await page.screenshot({path:path.join(output,name+'-viewport.png')});return geometry(page);}
try{
 try {await fetch(url+'/api/health');throw Error('Port 8000 already occupied; refusing user storage');}catch(e){if(e.message.includes('occupied'))throw e;}
 server=spawn(path.join(root,'.venv/bin/python'),['-m','uvicorn','raw_studio.app:app','--host','127.0.0.1','--port','8000'],{cwd:root,env:{...process.env,RAW_STUDIO_DATA_DIR:path.join(scratch,'managed')},stdio:['ignore',log,log]});
 for(let i=0;i<100;i++){if(server.exitCode!==null)throw Error('Server exited');try{const r=await fetch(url+'/api/health');if(r.ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 const health=await fetch(url+'/api/health');if(!health.ok)throw Error('Health failed');
 api=await request.newContext({baseURL:url,timeout:120000});
 const png=execFileSync(path.join(root,'.venv/bin/python'),['-c','from PIL import Image; import sys; im=Image.new("RGB",(960,640)); im.putdata([((x*255)//960,(y*255)//640,100) for y in range(640) for x in range(960)]); im.save(sys.stdout.buffer,format="PNG")']);
 const records=[];
 for(let i=0;i<12;i++){const name=`review-${String(i).padStart(2,'0')}.png`,start=performance.now();const r=await api.post('/api/images',{multipart:{file:{name,mimeType:'image/png',buffer:png}}});expect(r.status()).toBe(201);records.push(await r.json());result.imports.push({name,ms:performance.now()-start});}
 browser=await chromium.launch({headless:true});result.environment.chromium=browser.version();
 // Actual Canon file upload via real UI, not a mocked import.
 {const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(10000);await page.goto(url);const start=performance.now();await page.getByLabel('Import photographs').setInputFiles(fixture);await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt','Edited preview of 1P5A4470.CR2',{timeout:120000});await loaded(page.getByTestId('photo-preview'));result.actualImport={ms:performance.now()-start,alt:await page.getByTestId('photo-preview').getAttribute('alt')};const catalog=await(await api.get('/api/images')).json();const raw=catalog.find(r=>r.filename==='1P5A4470.CR2');expect(raw).toBeTruthy();result.actualImport.record={id:raw.id,width:raw.width,height:raw.height};result.actualImport.managedOriginalSHA256=sha(path.join(scratch,'managed',raw.id,'original'));await page.close();}
 for(const [width,height] of [[1440,900],[390,844],[1280,720]]){
  const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1});
  await context.addInitScript(()=>localStorage.setItem('raw-studio.library-view',JSON.stringify({workspace:'library'})));
  const page=await context.newPage();page.setDefaultTimeout(10000);
  const requests=[],errors=[],consoleErrors=[],failed=[];let phase='initial';
  page.on('request',r=>requests.push({phase,method:r.method(),path:new URL(r.url()).pathname}));
  page.on('pageerror',e=>errors.push({phase,message:e.message}));
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push({phase,message:m.text()});});
  page.on('requestfailed',r=>failed.push({phase,path:new URL(r.url()).pathname,error:r.failure()}));
  const obs={width,height,requests,errors,consoleErrors,failed,geometry:{},keyboard:[]};result.viewports.push(obs);
  const time=async(flow,action)=>{phase=flow;const start=performance.now();await action();result.samples.push({width,height,flow,ms:performance.now()-start});};
  for(let repeat=0;repeat<3;repeat++){
   await time('library_load',async()=>{await page.goto(url);await button(page,'Library').click();await loaded(page.locator('.library-card img').first());});
   if(repeat===0)obs.geometry.library=await snapshot(page,`${width}-library`);
   await time('search',async()=>{await page.getByRole('searchbox',{name:'Search filenames'}).fill('review-03');await expect(page.locator('.library-card')).toHaveCount(1);await loaded(page.locator('.library-card img'));});
   const card=page.locator('.library-card');await card.click();
   await time('keyboard_cull',async()=>{const response=page.waitForResponse(r=>r.url().endsWith('/review')&&r.request().method()==='PATCH');await page.keyboard.press(repeat%2?'u':'p');expect((await response).status()).toBe(200);if(repeat%2)await expect(card).not.toContainText('Picked');else await expect(card).toContainText('Picked');});
   obs.keyboard.push({repeat,afterCull:await page.evaluate(()=>({tag:document.activeElement.tagName,class:document.activeElement.className,text:document.activeElement.textContent.slice(0,100)}))});
   await time('develop',async()=>{await button(page,'Open in Develop').click();await loaded(page.getByTestId('photo-preview'));});
   if(repeat===0)obs.geometry.develop=await snapshot(page,`${width}-develop`);
   await time('detail100',async()=>{await button(page,'100%').click();await loaded(page.getByTestId('detail-region'));});
   if(repeat===0)obs.geometry.detail=await snapshot(page,`${width}-detail`);
   await time('back_to_library',async()=>{await button(page,'Library').click();await expect(page.locator('.library-card')).toHaveCount(1);await loaded(page.locator('.library-card img'));});
   expect(await page.getByRole('searchbox',{name:'Search filenames'}).inputValue()).toBe('review-03');
  }
  phase='keyboard';await page.locator('.library-card').focus();await page.keyboard.press('Enter');await loaded(page.getByTestId('photo-preview'));obs.keyboardEnterDevelop=true;
  await button(page,'Library').click();await page.getByRole('searchbox',{name:'Search filenames'}).focus();await page.keyboard.type('pxu123');await expect(page.locator('.library-card')).toHaveCount(0);obs.keyboardSearchExcludedReviewWrites=!requests.some(r=>r.phase==='keyboard'&&r.path.endsWith('/review'));
  await page.getByRole('searchbox',{name:'Search filenames'}).fill('review-03');await page.locator('.library-card').click();
  // Deliberately fail one real-network update; retry uses the real server.
  phase='injected_review_failure';await page.route('**/api/images/*/review',r=>r.fulfill({status:503,json:{detail:'Audit injected classification failure'}}));
  await button(page,'Reject').click();await expect(page.getByText(/Audit injected classification failure/)).toBeVisible();obs.geometry.reviewFailure=await snapshot(page,`${width}-review-failure`);
  await page.unroute('**/api/images/*/review');
  await time('review_retry',async()=>{await button(page,'Reject').click();await expect(page.locator('.library-card')).toContainText('Rejected');});
  // Failed autosave must visibly persist until explicit Retry save succeeds.
  await button(page,'Open in Develop').click();await loaded(page.getByTestId('photo-preview'));
  phase='injected_save_failure';await page.route('**/api/images/*/adjustments',r=>r.fulfill({status:503,json:{detail:'Audit injected save failure'}}));
  await page.getByRole('slider',{name:'Exposure',exact:true}).fill(String((width===1440?1:width===390?2:3)));
  await expect(page.getByTestId('save-status')).toHaveText('Save failed');obs.geometry.saveFailure=await snapshot(page,`${width}-save-failure`);
  await page.unroute('**/api/images/*/adjustments');await time('save_retry',async()=>{await button(page,'Retry save').click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');});
  obs.persistedReview=(await(await api.get('/api/images')).json()).find(r=>r.id===records[3].id).review;
  phase='raw';await button(page,'Library').click();await page.getByRole('searchbox',{name:'Search filenames'}).fill('1P5A4470');await page.locator('.library-card').click();
  await time('raw_develop',async()=>{await button(page,'Open in Develop').click();await loaded(page.getByTestId('photo-preview'));});
  for(let i=0;i<3;i++){
   // Fit clears the full-resolution view, so waiting on loaded detail is not stale.
   await button(page,'Fit image').click();await time('raw_detail100',async()=>{await button(page,'100%').click();await loaded(page.getByTestId('detail-region'));});
  }
  obs.geometry.raw=await snapshot(page,`${width}-raw-detail`);
  await button(page,'Fit image').click();phase='injected_detail_failure';
  await page.route('**/api/images/*/detail',r=>r.fulfill({status:503,json:{detail:'Audit injected detail failure'}}));
  await button(page,'100%').click();await expect(button(page,'Retry detail')).toBeVisible();obs.geometry.detailFailure=await snapshot(page,`${width}-detail-failure`);
  await page.unroute('**/api/images/*/detail');await time('detail_retry',async()=>{await button(page,'Retry detail').click();await loaded(page.getByTestId('detail-region'));});
  phase='supplemental_geometry';await button(page,'Library').click();await page.getByRole('searchbox',{name:'Search filenames'}).fill('');
  await expect(page.locator('.library-card')).toHaveCount(13);
  const next=button(page,'Next page');obs.footerBefore=await next.boundingBox();await next.evaluate(e=>e.scrollIntoView({block:'center'}));obs.footerAfter=await next.boundingBox();
  obs.scrollAncestors=await next.evaluate(e=>{let out=[];for(let n=e.parentElement;n;n=n.parentElement){const s=getComputedStyle(n);out.push({tag:n.tagName,class:n.className,clientHeight:n.clientHeight,scrollHeight:n.scrollHeight,scrollTop:n.scrollTop,overflowY:s.overflowY});}return out;});
  obs.geometry.footer=await snapshot(page,`${width}-footer-reachability`);
  await page.getByRole('searchbox',{name:'Search filenames'}).focus();obs.tabSequence=[];
  for(let i=0;i<14;i++){await page.keyboard.press('Tab');obs.tabSequence.push(await page.evaluate(()=>{const e=document.activeElement,r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,name:e.getAttribute('aria-label')||e.textContent.slice(0,80),class:e.className,rect:{x:r.x,y:r.y,width:r.width,height:r.height},outline:s.outline,boxShadow:s.boxShadow};}));}
  await context.close();save();
 }
 result.originalUnchanged=sha(fixture)===result.environment.fixtureSHA256;
 result.environment.bundleAfter=bundleHashes();
 result.environment.bundleUnchanged=JSON.stringify(result.environment.bundleBefore)===JSON.stringify(result.environment.bundleAfter);
 result.environment.loadEnd=os.loadavg();
}catch(e){result.failure={message:e.message,stack:e.stack};throw e;}
finally{
 if(browser)await browser.close();if(api)await api.dispose();
 if(server&&server.exitCode===null){server.kill('SIGTERM');await new Promise(resolve=>{server.once('exit',resolve);setTimeout(()=>{server.kill('SIGKILL');resolve();},5000).unref();});}
 fs.closeSync(log);fs.rmSync(scratch,{recursive:true,force:true});
 result.serverClosed=!server||server.exitCode!==null||server.signalCode!==null;
 result.summary=Object.values(Object.groupBy(result.samples,r=>`${r.width}:${r.flow}`)).map(rows=>{const ms=rows.map(r=>r.ms).sort((a,b)=>a-b),n=ms.length;return {width:rows[0].width,flow:rows[0].flow,count:n,median_ms:n%2?ms[(n-1)/2]:(ms[n/2-1]+ms[n/2])/2,p95_ms:ms[Math.ceil(n*.95)-1]};});
 for(const v of result.viewports){v.requestSummary={raw:v.requests.length,thumbnailRaw:v.requests.filter(r=>r.path.endsWith('/thumbnail')).length,thumbnailUnique:new Set(v.requests.filter(r=>r.path.endsWith('/thumbnail')).map(r=>r.path)).size,byPhase:Object.fromEntries(Object.entries(Object.groupBy(v.requests,r=>r.phase)).map(([k,rows])=>[k,{raw:rows.length,thumbnail:rows.filter(r=>r.path.endsWith('/thumbnail')).length,preview:rows.filter(r=>r.path.endsWith('/preview')).length,detail:rows.filter(r=>r.path.endsWith('/detail')).length,review:rows.filter(r=>r.path.endsWith('/review')).length}]))};}
 save();console.log(JSON.stringify({summary:result.summary,failure:result.failure,serverClosed:result.serverClosed},null,2));
}
