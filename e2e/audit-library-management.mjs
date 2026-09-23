// Repeatable real-browser geometry/readiness probe; synthetic photos, no fabricated API data.
import { chromium, request } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const root = fileURLToPath(new URL('..', import.meta.url));
const out = path.resolve(process.argv[2]);
const baseURL = process.env.RAW_STUDIO_URL || 'http://127.0.0.1:8000';
await fs.mkdir(out, { recursive: true });
const api = await request.newContext({ baseURL });
const baseline = await (await api.get('/api/images')).json();
const original = execFileSync(root + '.venv/bin/python', ['-c', 'from PIL import Image;import sys;Image.new("RGB",(640,426),(70,110,90)).save(sys.stdout.buffer,format="PNG")']);
const owned = [], samples = [], events = [], cleanup = [];
const token = `audit-management-${randomUUID()}`;
const browser = await chromium.launch({ headless: true });
let phase = 'fixture-setup';
const persist = async () => fs.writeFile(path.join(out, 'measurements.json'), JSON.stringify({ baselineIds: baseline.map(r => r.id), owned, samples, events, cleanup, syntheticSourceHash: createHash('sha256').update(original).digest('hex') }, null, 2));
async function snapshot(page, label) {
  const geometry = await page.evaluate(() => {
    const box = selector => { const e = document.querySelector(selector); if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height, hit: e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) }; };
    return { viewport: { width: innerWidth, height: innerHeight }, scroll: scrollY, grid: box('.library-grid'), card: box('.library-card'), thumbnail: box('.library-thumbnail'), filename: box('.library-filename'), overflow: document.documentElement.scrollWidth > innerWidth, imageCount: document.querySelectorAll('.library-card img').length, selectedCount: document.querySelectorAll('.library-card[aria-pressed="true"]').length, text: document.body.innerText };
  });
  await page.screenshot({ path: path.join(out, `${label}.png`), fullPage: true });
  return geometry;
}
try {
  for (let i=0;i<8;i++) {
    const r = await api.post('/api/images', { multipart: { file: { name: `${token}-${i}.png`, mimeType: 'image/png', buffer: original } } });
    if (r.status() !== 201) throw new Error(`fixture import ${r.status()}`);
    owned.push((await r.json()).id); await persist();
  }
  for (const viewport of [{width:1366,height:900},{width:1280,height:800},{width:390,height:844}]) {
    for (let iteration=0;iteration<3;iteration++) {
      phase = `library-${viewport.width}-${iteration}`;
      const context = await browser.newContext({baseURL,viewport}); const page = await context.newPage();
      const requests=[]; page.on('request', r => { if (r.url().includes('/api/')) requests.push(new URL(r.url()).pathname); });
      page.on('pageerror',e=>events.push({phase,type:'pageerror',message:e.message}));
      await page.addInitScript(() => localStorage.setItem('raw-studio.library-view',JSON.stringify({workspace:'library'})));
      const started=performance.now(); await page.goto('/');
      await page.locator('.library-card img').first().waitFor();
      await page.waitForFunction(() => {const images=[...document.querySelectorAll('.library-card img')];return images.length>0&&images.every(i=>i.complete&&i.naturalWidth>0);});
      const readyMs=performance.now()-started;
      samples.push({phase,kind:'catalog-navigation-readiness',readyMs,requests,geometry:await snapshot(page,phase)}); await persist(); await context.close();
    }
  }
  phase='repeat-import';
  const context=await browser.newContext({baseURL,viewport:{width:1366,height:900}}); const page=await context.newPage();
  await page.addInitScript(() => localStorage.setItem('raw-studio.library-view',JSON.stringify({workspace:'library'})));
  await page.goto('/'); await page.locator('.library-card').first().waitFor();
  for (let i=0;i<2;i++) {
    phase=`import-${i}`; const start=performance.now();
    const chooser=page.waitForEvent('filechooser'); await page.getByRole('button',{name:'Import',exact:true}).click();
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/images'&&r.request().method()==='POST');
    await (await chooser).setFiles({name:`${token}-ui-${i}.png`,mimeType:'image/png',buffer:original});
    const r=await response; if(r.status()!==201)throw new Error(`UI import ${r.status()}`);const record=await r.json();owned.push(record.id);await persist();
    await page.waitForFunction(()=>![...document.querySelectorAll('button')].find(b=>b.textContent==='Import')?.disabled);
    await page.locator('.library-card').filter({hasText:record.filename}).waitFor();
    samples.push({phase,kind:'import-to-enabled',readyMs:performance.now()-start,geometry:await snapshot(page,phase)}); await persist();
  }
  await context.close();
} finally {
  await browser.close();
  for (const id of owned) { const response=await api.delete(`/api/images/${id}`); cleanup.push({id,status:response.status()}); }
  const remaining=await (await api.get('/api/images')).json();
  await persist(); await api.dispose();
  if (cleanup.some(r=>r.status!==204) || JSON.stringify(remaining.map(r=>r.id).sort())!==JSON.stringify(baseline.map(r=>r.id).sort())) throw new Error('Owned fixture cleanup/catalog preservation failed');
}
console.log(`Audit completed: ${samples.length} samples, ${owned.length} owned imports, cleanup verified. ${out}`);
