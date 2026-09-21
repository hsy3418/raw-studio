import {test,expect} from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
test.use({actionTimeout:5000});

test('registered disk folder browses originals in place and reopens saved edits',async({page,request})=>{
  const disk=await fs.mkdtemp(path.join(os.tmpdir(),'raw-folder-test-'));const owned=[];
  try{
    execFileSync(root+'.venv/bin/python',['-c','import sys;from PIL import Image;Image.new("RGB",(120,80),(80,110,140)).save(sys.argv[1])',path.join(disk,'photo.png')]);
    const original=await fs.readFile(path.join(disk,'photo.png'));
    await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
    const browse=page.getByRole('button',{name:'Browse folders',exact:true});
    await expect(browse).toBeVisible({timeout:2000});await browse.click();
    await page.getByRole('button',{name:'Add folder',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Choose disk folder',exact:true});
    await dialog.locator('summary').filter({hasText:'Advanced path'}).click();
    await dialog.getByRole('textbox',{name:'Folder path',exact:true}).fill(disk);
    await dialog.getByRole('button',{name:'Add folder',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    const registered=await (await request.get('/api/folders')).json();const folder=registered.find(f=>f.path===disk);expect(folder).toBeTruthy();
    const listing=await (await request.get(`/api/folders/${folder.id}/entries`)).json();
    const entry=listing.entries.find(e=>e.name==='photo.png');expect(entry).toBeTruthy();owned.push(entry.image_id);
    await page.getByRole('button',{name:'photo.png',exact:true}).dblclick();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt','Edited preview of photo.png');
    await page.getByRole('slider',{name:'Exposure',exact:true}).fill('0.5');
    await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    const record=(await (await request.get('/api/images')).json()).find(r=>r.id===entry.image_id);
    expect(record.source).toMatchObject({kind:'linked',folder_id:folder.id,relative_path:'photo.png'});
    const storage=process.env.RAW_STUDIO_TEST_DATA_DIR||root+'.local-data/browser-tests';
    expect(await fs.stat(path.join(storage,entry.image_id,'original')).then(()=>true).catch(()=>false)).toBe(false);
    await page.reload();await expect(page.getByRole('slider',{name:'Exposure',exact:true})).toHaveValue('0.5');
    expect((await fs.readFile(path.join(disk,'photo.png'))).equals(original)).toBe(true);
  }finally{
    await page.goto('about:blank');for(const id of owned)await request.delete(`/api/images/${id}`);
    await fs.rm(disk,{recursive:true,force:true});
  }
});


function makePhoto(file,color='80,110,140') {
  execFileSync(root+'.venv/bin/python',['-c','import sys;from PIL import Image;Image.new("RGB",(120,80),tuple(map(int,sys.argv[2].split(",")))).save(sys.argv[1])',file,color]);
}
async function addFolder(page,disk){
  await page.goto('/');await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByRole('button',{name:'Browse folders',exact:true}).click();
  await page.getByRole('button',{name:'Add folder',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Choose disk folder'});
  await dialog.locator('summary').filter({hasText:'Advanced path'}).click();
  await dialog.getByRole('textbox',{name:'Folder path'}).fill(disk);
  await dialog.getByRole('button',{name:'Add folder',exact:true}).click();await expect(dialog).toHaveCount(0);
}
async function folderGrid(page){await page.getByRole('button',{name:'Library',exact:true}).click();await page.getByRole('button',{name:'Browse folders',exact:true}).click();}
async function pngDownload(page){
  await page.getByRole('button',{name:'Export',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Export photograph'});
  await dialog.getByRole('combobox',{name:'File format'}).selectOption('png');const pending=page.waitForEvent('download',{timeout:120000});
  await dialog.getByRole('button',{name:'Download image',exact:true}).click();const result=await pending;expect(await result.failure()).toBeNull();
  return fs.readFile(await result.path());
}
async function clearLinked(request,folderId){
  const rows=await(await request.get('/api/images')).json();for(const row of rows.filter(r=>r.source?.folder_id===folderId))expect((await request.delete(`/api/images/${row.id}`,{timeout:120000})).status()).toBe(204);
}
async function rootRecord(request,disk){return(await(await request.get('/api/folders')).json()).find(f=>f.path===disk);}

for(const viewport of [{width:1280,height:720},{width:1280,height:500},{width:390,height:844}]){
  test(`folder grid is bounded and unobscured, supports nested folders and paging at ${viewport.width}x${viewport.height}`,async({page,request})=>{
    test.setTimeout(120000);await page.setViewportSize(viewport);
    const disk=await fs.mkdtemp(path.join(os.tmpdir(),'raw-folder-pages-'));let registered;
    try{
      await fs.mkdir(path.join(disk,'sub'));makePhoto(path.join(disk,'sub','nested.png'));
      makePhoto(path.join(disk,'photo-00.png'));const bytes=await fs.readFile(path.join(disk,'photo-00.png'));
      for(let i=1;i<52;i++)await fs.writeFile(path.join(disk,`photo-${String(i).padStart(2,'0')}.png`),bytes);
      const traffic=[];page.on('request',req=>{if(new URL(req.url()).pathname.match(/\/folders\/[^/]+\/thumbnail$/))traffic.push(req.url());});
      await addFolder(page,disk);registered=await rootRecord(request,disk);
      const grid=page.locator('.folder-browser .library-grid');await expect(grid.locator('.library-card')).toHaveCount(48);
      const first=grid.locator('.library-card').first();
      const measured=await first.evaluate(el=>{const c=el.getBoundingClientRect(),g=el.closest('.library-grid').getBoundingClientRect(),p=document.querySelector('.folder-browser .library-pagination').getBoundingClientRect();return{cardTop:c.top,cardBottom:c.bottom,gridTop:g.top,gridBottom:g.bottom,pageTop:p.top};});
      expect(measured.cardTop).toBeGreaterThanOrEqual(measured.gridTop);
      expect(measured.cardBottom).toBeLessThanOrEqual(measured.gridBottom);
      expect(measured.gridBottom).toBeLessThanOrEqual(measured.pageTop);
      await expect.poll(()=>grid.locator('img').first().evaluate(im=>im.complete&&im.naturalWidth>0)).toBe(true);
      // A remembered/initial folder can load while the chooser is opened.
      // Bound raw and unique traffic for this newly selected directory, not two pages combined.
      const folderTraffic = traffic.filter(url => new URL(url).pathname === `/api/folders/${registered.id}/thumbnail`);
      expect(folderTraffic.length).toBeLessThanOrEqual(48);expect(new Set(folderTraffic).size).toBeLessThanOrEqual(48);
      await page.getByRole('button',{name:'Open folder sub',exact:true}).click();await expect(grid.locator('.library-card')).toHaveCount(1);
      await expect(page.getByRole('button',{name:'nested.png',exact:true})).toBeVisible();
      await page.getByRole('button',{name:'Parent folder',exact:true}).click();await page.getByRole('button',{name:'Next page',exact:true}).click();
      await expect(grid.locator('.library-card')).toHaveCount(5);
      await expect(page.getByRole('button',{name:'photo-51.png',exact:true})).toBeVisible();
      await page.reload();await expect(grid.locator('.library-card')).toHaveCount(5);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }finally{await page.goto('about:blank');if(registered)await clearLinked(request,registered.id);await fs.rm(disk,{recursive:true,force:true});}
  });
}

test('external-drive disconnect keeps cached browsing and edits, reconnect restores export and removal preserves disk',async({page,request})=>{
  test.setTimeout(120000);const disk=await fs.mkdtemp(path.join(os.tmpdir(),'raw-external-drive-'));const unplugged=disk+'-disconnected';let registered;
  try{
    makePhoto(path.join(disk,'drive-photo.png'));const original=await fs.readFile(path.join(disk,'drive-photo.png'));
    await addFolder(page,disk);registered=await rootRecord(request,disk);
    await page.getByRole('button',{name:'drive-photo.png',exact:true}).dblclick();await expect(page.getByTestId('photo-preview')).toBeVisible();
    await page.getByRole('slider',{name:'Exposure',exact:true}).fill('0.5');await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    const edited=await pngDownload(page);const rgb=JSON.parse(execFileSync(root+'.venv/bin/python',['-c','import sys,io,json;from PIL import Image;print(json.dumps(Image.open(io.BytesIO(sys.stdin.buffer.read())).getpixel((10,10))))'],{input:edited}).toString());expect(rgb[0]).toBeGreaterThan(80);
    await folderGrid(page);await expect.poll(()=>page.getByRole('button',{name:'drive-photo.png',exact:true}).locator('img').evaluate(im=>im.complete&&im.naturalWidth>0)).toBe(true);
    await fs.rename(disk,unplugged);await page.getByRole('button',{name:'Rescan folder',exact:true}).click();
    await expect(page.getByText('Folder disconnected or unavailable',{exact:true})).toBeVisible();await expect(page.getByText(/Cached listing and thumbnails/)).toBeVisible();
    const rows=await(await request.get('/api/images')).json();const record=rows.find(r=>r.source?.folder_id===registered.id);expect(record.adjustments.exposure).toBe(.5);
    const denied=await request.post(`/api/images/${record.id}/export`,{data:{adjustments:record.adjustments,format:'png'}});expect(denied.status()).toBe(409);
    await fs.rename(unplugged,disk);await page.getByRole('button',{name:'Rescan folder',exact:true}).click();await expect(page.getByText('Folder disconnected or unavailable',{exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'drive-photo.png',exact:true}).dblclick();await expect(page.getByRole('slider',{name:'Exposure',exact:true})).toHaveValue('0.5');
    const reopened=await pngDownload(page);expect(reopened.length).toBeGreaterThan(0);
    await page.getByRole('button',{name:'Delete selected',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Remove linked photograph?'});
    await expect(dialog.getByText(/disk file and its folder will not be touched/)).toBeVisible();await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
    await dialog.getByRole('button',{name:'Remove cached edits',exact:true}).click();await expect(dialog).toHaveCount(0);
    expect((await fs.readFile(path.join(disk,'drive-photo.png'))).equals(original)).toBe(true);
    expect((await(await request.get('/api/images')).json()).some(r=>r.id===record.id)).toBe(false);
  }finally{await page.goto('about:blank');if(registered)await clearLinked(request,registered.id);await fs.rm(disk,{recursive:true,force:true});await fs.rm(unplugged,{recursive:true,force:true});}
});

test('changed files are rejected without replacing saved edits, and failed saves block opening another disk photo',async({page,request})=>{
  const disk=await fs.mkdtemp(path.join(os.tmpdir(),'raw-folder-changed-'));let registered;
  try{
    makePhoto(path.join(disk,'a.png'));makePhoto(path.join(disk,'b.png'));
    await addFolder(page,disk);registered=await rootRecord(request,disk);await page.getByRole('button',{name:'a.png',exact:true}).dblclick();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt','Edited preview of a.png');
    await page.route('**/api/images/*/adjustments',route=>route.fulfill({status:503,json:{detail:'Injected save failure'}}));
    await page.getByRole('slider',{name:'Exposure',exact:true}).fill('0.7');await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    await folderGrid(page);await page.getByRole('button',{name:'b.png',exact:true}).dblclick();await expect(page.getByRole('button',{name:'Library',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button',{name:'Develop',exact:true}).click();await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt','Edited preview of a.png');await expect(page.getByRole('slider',{name:'Exposure',exact:true})).toHaveValue('0.7');
    await page.unroute('**/api/images/*/adjustments');await page.getByRole('button',{name:'Retry save',exact:true}).click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    makePhoto(path.join(disk,'a.png'),'10,20,30');await folderGrid(page);await page.getByRole('button',{name:'a.png',exact:true}).dblclick();
    await expect(page.getByRole('alert').filter({hasText:/Source image changed/})).toBeVisible();
    const records=await(await request.get('/api/images')).json();const record=records.find(r=>r.source?.folder_id===registered.id&&r.filename==='a.png');expect(record.adjustments.exposure).toBe(.7);
  }finally{await page.goto('about:blank');if(registered)await clearLinked(request,registered.id);await fs.rm(disk,{recursive:true,force:true});}
});


test('actual linked Canon CR2 supports cropped export and full-resolution inspection without an imported copy',async({page,request})=>{
  test.setTimeout(180000);const fixture=root+'test-data/cr2/single/1P5A4470.CR2';
  test.skip(!await fs.stat(fixture).then(()=>true).catch(()=>false),'Supplied Canon fixture missing');
  const disk=await fs.mkdtemp(path.join(os.tmpdir(),'raw-linked-canon-'));let registered;
  try{
    const original=await fs.readFile(fixture);await fs.writeFile(path.join(disk,'camera.CR2'),original);
    await addFolder(page,disk);registered=await rootRecord(request,disk);
    await page.getByRole('button',{name:'camera.CR2',exact:true}).dblclick();await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt','Edited preview of camera.CR2',{timeout:30000});
    await page.getByRole('button',{name:'Frame',exact:true}).click();const frame=page.getByRole('dialog',{name:'Frame photograph'});
    for(const name of ['Crop width (%)','Crop height (%)']){const value=frame.getByRole('spinbutton',{name,exact:true});await value.fill('40');await value.press('Enter');}
    await frame.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByTestId('save-status')).toHaveText('Saved locally');
    const full=await pngDownload(page);await page.getByRole('button',{name:'100%',exact:true}).click();
    const part=page.getByTestId('detail-region');await expect(part).toBeVisible({timeout:30000});await expect.poll(()=>part.evaluate(im=>im.complete&&im.naturalWidth>0)).toBe(true);
    const region=await part.evaluate(im=>({image:im.src.split(',')[1],x:Number(im.dataset.x),y:Number(im.dataset.y)}));
    const equal=execFileSync(root+'.venv/bin/python',['-c',`import sys,json,base64,io,numpy as np
from PIL import Image
v=json.load(sys.stdin);a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['full']))).convert('RGB'));b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['image']))).convert('RGB'));print(bool(np.array_equal(b,a[v['y']:v['y']+b.shape[0],v['x']:v['x']+b.shape[1]])))`],{input:JSON.stringify({...region,full:full.toString('base64')}),timeout:30000}).toString().trim();expect(equal).toBe('True');
    const rows=await(await request.get('/api/images')).json();const record=rows.find(r=>r.source?.folder_id===registered.id);
    const storage=process.env.RAW_STUDIO_TEST_DATA_DIR||root+'.local-data/browser-tests';expect(await fs.stat(path.join(storage,record.id,'original')).then(()=>true).catch(()=>false)).toBe(false);
    expect((await fs.readFile(path.join(disk,'camera.CR2'))).equals(original)).toBe(true);
  }finally{await page.goto('about:blank');if(registered)await clearLinked(request,registered.id);await fs.rm(disk,{recursive:true,force:true});}
});


test('pending folder open cannot override a newer Catalog navigation',async({page,request})=>{
  const disk=await fs.mkdtemp(path.join(os.tmpdir(),'raw-folder-navigation-'));let registered,release;
  try{
    makePhoto(path.join(disk,'pending.png'));await addFolder(page,disk);registered=await rootRecord(request,disk);
    let entered;const started=new Promise(resolve=>{entered=resolve;});const gate=new Promise(resolve=>{release=resolve;});
    await page.route('**/api/folders/*/open',async route=>{const response=await route.fetch();entered();await gate;await route.fulfill({response}).catch(()=>{});});
    await page.getByRole('button',{name:'pending.png',exact:true}).dblclick();await started;
    const catalog=page.getByRole('button',{name:'Catalog',exact:true});
    const prevented=await catalog.isDisabled();
    if(!prevented)await catalog.click();
    release();await page.unroute('**/api/folders/*/open');
    await expect(page.getByRole('button',{name:'Import',exact:true})).toBeEnabled();
    // Allow the already-completed server response and client continuation to settle.
    await page.waitForTimeout(500);
    if(prevented){await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt','Edited preview of pending.png');}
    else{await expect(page.getByRole('button',{name:'Library',exact:true})).toHaveAttribute('aria-pressed','true');await expect(catalog).toHaveAttribute('aria-pressed','true');}
  }finally{release?.();await page.unroute('**/api/folders/*/open');await page.goto('about:blank');if(registered)await clearLinked(request,registered.id);await fs.rm(disk,{recursive:true,force:true});}
});
