import {test,expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
// Optional differential browser gate; ordinary CI uses its installed Chromium.
const executablePath=process.env.RAW_STUDIO_TEST_CHROMIUM_EXECUTABLE;
test.use({actionTimeout:5000,...(executablePath?{launchOptions:{executablePath}}:{})});
for(const opening of ['mouse','keyboard'])for(const closing of ['Done','Close dialog','Escape'])test(`local mask focus returns after ${opening} opening and ${closing}, immediately and settled`,async({page,request,browser,browserName},testInfo)=>{
 await testInfo.attach('runtime.json',{body:JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,browserName,version:browser.version(),registeredExecutable:executablePath??browser.browserType().executablePath(),launchOptions:testInfo.project.use.launchOptions??{}}),contentType:'application/json'});
 let id;
 try{
  await page.goto('/');const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import',exact:true}).click();
  const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');
  const buffer=execFileSync(root+'.venv/bin/python',['-c','from PIL import Image,PngImagePlugin;import sys;p=PngImagePlugin.PngInfo();p.add_text("identity",sys.argv[1]);Image.new("RGB",(240,160),(100,100,100)).save(sys.stdout.buffer,format="PNG",pnginfo=p)',randomUUID()],{timeout:10000});
  await(await choose).setFiles({name:'focus-return.png',mimeType:'image/png',buffer});const imported=await uploaded;expect(imported.status()).toBe(201);id=(await imported.json()).id;
  await page.getByRole('button',{name:'Develop',exact:true}).click();const trigger=page.getByRole('button',{name:'Local adjustments',exact:true});
  await trigger.evaluate(e=>{window.expectedMaskOpener=e;});
  if(opening==='mouse')await trigger.click();else{await trigger.focus();await page.keyboard.press('Enter');}
  const d=page.getByRole('dialog',{name:'Local adjustments',exact:true});await expect(d).toBeVisible();
  if(closing==='Escape')await page.keyboard.press('Escape');else await d.getByRole('button',{name:closing,exact:true}).click();
  await expect(d).toHaveCount(0);
  const samples=[];
  for(const wait of [0,50,250]){
   // Deliberate stability samples, not a retrying focus assertion.
   if(wait)await page.waitForTimeout(wait);
   const result=await page.evaluate(wait=>({wait,tag:document.activeElement?.tagName,focused:document.activeElement===window.expectedMaskOpener,dialogs:document.querySelectorAll('dialog').length}),wait);
   samples.push(result);expect.soft(result.dialogs).toBe(0);expect.soft(result.focused).toBe(true);
  }
  await testInfo.attach('focus-samples.json',{body:JSON.stringify(samples),contentType:'application/json'});
 }finally{await page.goto('about:blank');if(id)expect((await request.delete(`/api/images/${id}`,{timeout:120000})).status()).toBe(204);}
});
