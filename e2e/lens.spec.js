import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = root + '.venv/bin/python';
test.use({ actionTimeout: 5000 });
// Generated pixels with explicit synthetic camera EXIF exercise real profile plumbing,
// not optical quality. Never label this as a camera photograph.
function fixture(lens = 'EF17-40mm f/4L USM', focal = 29, metadata = true) {
  return execFileSync(python, ['-c', `import sys,numpy as np
from PIL import Image
from PIL.TiffImagePlugin import IFDRational
h,w=480,720
y,x=np.indices((h,w)); grid=((x%40<3)|(y%40<3))
a=np.stack([40+x*130//w,50+y*120//h,np.full((h,w),110)],axis=-1).astype('uint8'); a[grid]=[210,200,190]
e=Image.Exif()
if sys.argv[3]=='true':
 e[271]='Canon';e[272]='Canon EOS 5D Mark III';e[274]=1
 e[34665]={42036:sys.argv[1],37386:IFDRational(int(sys.argv[2]),1),33437:IFDRational(4,1)}
Image.fromarray(a).save(sys.stdout.buffer,format='PNG',exif=e)
`, lens, String(focal), String(metadata)], { timeout: 10000 });
}
async function upload(page, owned, bytes = fixture()) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  const name = `synthetic-lens-${randomUUID()}.png`;
  const importing = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
  await page.getByLabel('Import photographs').setInputFiles({ name, mimeType: 'image/png', buffer: bytes });
  const response = await importing; expect(response.status()).toBe(201);
  const record = await response.json(); owned.push(record.id);
  await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${name}`);
  return record;
}
async function saved(request, id) {
  const rows = await (await request.get('/api/images')).json();
  return rows.find(r => r.id === id).adjustments;
}
async function openLens(page) {
  const summary = page.locator('summary').filter({ hasText: /^Lens corrections$/ });
  await expect(summary).toBeVisible({ timeout: 2000 });
  if (!await summary.evaluate(s => s.parentElement.open)) await summary.click();
  const profile = page.getByRole('combobox', { name: 'Lens profile', exact: true });
  await expect(profile).toBeVisible();
  return profile;
}
async function cleanup(page, request, owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}
async function download(page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export photograph' });
  await dialog.getByRole('combobox', { name: 'File format' }).selectOption('png');
  const event = page.waitForEvent('download', { timeout: 120000 });
  await dialog.getByRole('button', { name: 'Download image', exact: true }).click();
  const result = await event; expect(await result.failure()).toBeNull();
  return { bytes: await fs.readFile(await result.path()), filename: result.suggestedFilename() };
}
function compareImage(bytes, other) {
  return JSON.parse(execFileSync(python, ['-c', `import sys,json,base64,io,numpy as np
from PIL import Image
b=json.load(sys.stdin);a=np.array(Image.open(io.BytesIO(base64.b64decode(b[0]))).convert('RGB'));c=np.array(Image.open(io.BytesIO(base64.b64decode(b[1]))).convert('RGB'));print(json.dumps({'size':[a.shape[1],a.shape[0]],'changed':float(np.mean(a!=c))}))`, ], { input: JSON.stringify([bytes.toString('base64'), other.toString('base64')]), timeout: 10000 }).toString());
}

test('lens profile is explicit, unavailable corrections disabled, distortion persists and changes exported pixels', async ({ page, request }) => {
  const owned = []; const errors = []; page.on('pageerror', e => errors.push(e.message));
  try {
    const record = await upload(page, owned);
    const profile = await openLens(page);
    const response = await request.get(`/api/images/${record.id}/lens-profiles`); expect(response.status()).toBe(200);
    const info = await response.json(); expect(info.matched_profile).toBeTruthy();
    await expect(profile).toHaveValue('');
    await expect(page.getByRole('checkbox', { name: 'Distortion', exact: true })).not.toBeChecked();
    const original = await download(page);
    await profile.selectOption(info.matched_profile);
    const distortion = page.getByRole('checkbox', { name: 'Distortion', exact: true });
    await expect(distortion).toBeEnabled(); await expect(distortion).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Vignetting', exact: true })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: 'Color fringing (TCA)', exact: true })).toBeDisabled();
    await distortion.check();
    await expect.poll(async () => (await saved(request, record.id)).lens.distortion).toBe(true);
    const corrected = await download(page);
    expect(corrected.filename).toBe(record.filename.replace('.png', '-edited.png'));
    const difference = compareImage(corrected.bytes, original.bytes);
    expect(difference.size).toEqual([720,480]); expect(difference.changed).toBeGreaterThan(.02);
    await page.reload();
    await openLens(page); await expect(profile).toHaveValue(info.matched_profile); await expect(distortion).toBeChecked();
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.5');
    await expect.poll(async () => (await saved(request, record.id)).exposure).toBe(.5);
    await page.getByRole('button', { name: 'Reset lens', exact: true }).click();
    await expect.poll(async () => (await saved(request, record.id)).lens.distortion).toBe(false);
    expect((await saved(request, record.id)).exposure).toBe(.5);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => (await saved(request, record.id)).lens.distortion).toBe(true);
    await page.getByRole('button', { name: 'Before', exact: true }).click();
    await expect(distortion).toBeDisabled(); await expect(profile).toBeDisabled();
    expect(errors).toEqual([]);
  } finally { await cleanup(page, request, owned); }
});


async function detailMatchesDownload(page, full) {
  await page.getByRole('button', { name: '100%', exact: true }).click();
  const region = page.getByTestId('detail-region');
  await expect(region).toBeVisible({ timeout: 30000 });
  await expect.poll(() => region.evaluate(im => im.complete && im.naturalWidth > 0)).toBe(true);
  const part = await region.evaluate(im => ({ image: im.src.split(',')[1], x: Number(im.dataset.x), y: Number(im.dataset.y) }));
  const equal = execFileSync(python, ['-c', `import sys,json,base64,io,numpy as np
from PIL import Image
v=json.load(sys.stdin); a=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['full']))).convert('RGB')); b=np.asarray(Image.open(io.BytesIO(base64.b64decode(v['image']))).convert('RGB')); print(bool(np.array_equal(b,a[v['y']:v['y']+b.shape[0],v['x']:v['x']+b.shape[1]])))`], { input: JSON.stringify({ ...part, full: full.toString('base64') }), timeout: 30000 }).toString().trim();
  expect(equal).toBe('True');
  await page.getByRole('button', { name: 'Fit image', exact: true }).click();
}

for (const width of [1440, 390]) {
  test(`independent calibrated corrections, framing and lossless detail agree at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 1000 });
    const owned = [];
    try {
      const record = await upload(page, owned, fixture('EF24-105mm f/4L IS USM', 35));
      const profile = await openLens(page);
      const info = await (await request.get(`/api/images/${record.id}/lens-profiles`)).json();
      await expect.poll(() => profile.locator('option').count()).toBeGreaterThan(1);
      await profile.selectOption(info.matched_profile);
      const baseline = (await download(page)).bytes;
      for (const [key, name] of [['distortion','Distortion'], ['vignetting','Vignetting'], ['tca','Color fringing (TCA)']]) {
        const toggle = page.getByRole('checkbox', { name, exact: true });
        await toggle.focus(); await page.keyboard.press('Space');
        await expect.poll(async () => (await saved(request, record.id)).lens[key]).toBe(true);
        const current = (await download(page)).bytes;
        expect(compareImage(current, baseline).changed).toBeGreaterThan(0);
        await toggle.uncheck();
        await expect.poll(async () => (await saved(request, record.id)).lens[key]).toBe(false);
      }
      for (const name of ['Distortion','Vignetting','Color fringing (TCA)']) await page.getByRole('checkbox', { name, exact: true }).check();
      await page.getByRole('button', { name: 'Frame', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Frame photograph' });
      await dialog.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
      const crop = dialog.getByRole('spinbutton', { name: 'Crop width (%)', exact: true });
      await crop.fill('70'); await crop.press('Enter');
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect.poll(async () => (await saved(request, record.id)).frame.crop.width).toBe(.7);
      const current = (await download(page)).bytes;
      await detailMatchesDownload(page, current);
      const dims = await page.evaluate(() => [document.documentElement.scrollWidth,innerWidth]);
      expect(dims[0]).toBeLessThanOrEqual(dims[1]);
    } finally { await cleanup(page, request, owned); }
  });
}

test('missing camera metadata is explicitly unsupported and remains editable', async ({ page, request }) => {
  const owned = [];
  try {
    const record = await upload(page, owned, fixture('', 29, false));
    const profile = await openLens(page);
    await expect(profile).toBeDisabled();
    await expect(page.getByText('Only Canon EOS 5D Mark III capture metadata is supported', { exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Distortion', exact: true })).toBeDisabled();
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.5');
    await expect.poll(async () => (await saved(request, record.id)).exposure).toBe(.5);
    expect((await download(page)).bytes.length).toBeGreaterThan(0);
  } finally { await cleanup(page, request, owned); }
});

test('actual Canon CR2 distortion survives reload and matches downloaded full-resolution detail', async ({ page, request }) => {
  test.setTimeout(180000);
  const sample = fileURLToPath(new URL('../test-data/cr2/single/1P5A4470.CR2', import.meta.url));
  test.skip(!await fs.stat(sample).then(() => true).catch(() => false), 'User Canon CR2 fixture not present');
  const original = await fs.readFile(sample); const owned = [];
  try {
    await page.goto('/');
    const importing = page.waitForResponse(r => r.url().endsWith('/api/images') && r.request().method() === 'POST');
    await page.getByLabel('Import photographs').setInputFiles(sample);
    const response = await importing; expect(response.status()).toBe(201); const record = await response.json(); owned.push(record.id);
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    const profile = await openLens(page);
    const info = await (await request.get(`/api/images/${record.id}/lens-profiles`)).json();
    expect(info.camera).toBe('Canon EOS 5D Mark III'); expect(info.focal_length).toBe(29);
    await profile.selectOption(info.matched_profile);
    await page.getByRole('checkbox', { name: 'Distortion', exact: true }).check();
    await expect(page.getByRole('checkbox', { name: 'Vignetting', exact: true })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: 'Color fringing (TCA)', exact: true })).toBeDisabled();
    await expect.poll(async () => (await saved(request, record.id)).lens.distortion).toBe(true);
    await page.reload(); await openLens(page);
    await expect(page.getByRole('checkbox', { name: 'Distortion', exact: true })).toBeChecked();
    const result = await download(page);
    expect(result.filename).toBe('1P5A4470-edited.png');
    await detailMatchesDownload(page, result.bytes);
    const dims = JSON.parse(execFileSync(python,['-c','import sys,io,json;from PIL import Image;print(json.dumps(Image.open(io.BytesIO(sys.stdin.buffer.read())).size))'], {input:result.bytes}).toString());
    expect(dims).toEqual([record.width,record.height]);
    expect((await fs.readFile(sample)).equals(original)).toBe(true);
    const data = process.env.RAW_STUDIO_TEST_DATA_DIR || root + '.local-data/browser-tests';
    expect((await fs.readFile(`${data}/${record.id}/original`)).equals(original)).toBe(true);
  } finally { await cleanup(page, request, owned); }
});


test('switching to a distortion-only profile clears incompatible enabled edits without breaking export', async ({ page, request }) => {
  const owned = [];
  try {
    const record = await upload(page, owned, fixture('EF24-105mm f/4L IS USM', 35));
    const profile = await openLens(page);
    const info = await (await request.get(`/api/images/${record.id}/lens-profiles`)).json();
    await profile.selectOption(info.matched_profile);
    for (const name of ['Distortion','Vignetting','Color fringing (TCA)']) await page.getByRole('checkbox', { name, exact: true }).check();
    await expect.poll(async () => (await saved(request, record.id)).lens.tca).toBe(true);
    const limited = info.profiles.find(p => p.label === 'Canon EF 17-40mm f/4L USM');
    await profile.selectOption(limited.id);
    await expect(page.getByRole('checkbox', { name: 'Distortion', exact: true })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Vignetting', exact: true })).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Color fringing (TCA)', exact: true })).not.toBeChecked();
    await expect.poll(async () => (await saved(request, record.id)).lens).toEqual({profile:limited.id,distortion:true,vignetting:false,tca:false});
    expect((await download(page)).bytes.length).toBeGreaterThan(0);
  } finally { await cleanup(page, request, owned); }
});
