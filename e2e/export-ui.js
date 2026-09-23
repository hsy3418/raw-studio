import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { originalHashes as readOriginalHashes } from './reuse-helpers.js';

const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
export async function exportOriginalHashes(ids) {
  const result = await readOriginalHashes(ids);
  expect(result, 'External services must set RAW_STUDIO_TEST_DATA_DIR to their actual test storage for original-retention checks').not.toBeNull();
  return result;
}
export const terminalExport = status => ['succeeded', 'partial', 'failed', 'cancelled'].includes(status);
export const exportProgress = page => page.getByRole('dialog', { name: 'Export progress', exact: true });

export async function openExport(page, { format = 'png', resize = 'original', edits = 'current' } = {}) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export photographs', exact: true });
  await expect(dialog).toBeVisible({ timeout: 5000 });
  // Remembered settings must not accidentally resize existing full-resolution tests.
  await dialog.getByRole('combobox', { name: 'File format', exact: true }).selectOption(format);
  await dialog.getByRole('combobox', { name: 'Resize', exact: true }).selectOption(resize);
  await dialog.getByRole('combobox', { name: 'Edits to export', exact: true }).selectOption(edits);
  return dialog;
}

export async function prepareExport(page, dialog, jobs) {
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/api/export/jobs' && r.request().method() === 'POST', { timeout: 120000 });
  await dialog.getByRole('button', { name: 'Prepare export', exact: true }).click();
  const response = await pending;
  const job = await response.json();
  // Register a real accepted ID before assertions so teardown still owns it on failure.
  if (job.id) jobs.add(job.id);
  expect(response.status()).toBe(202);
  const body = response.request().postDataJSON();
  expect(job.client_request_id).toBe(body.client_request_id);
  expect(job.settings).toEqual(body.settings);
  expect(job.items.map(item => item.image_id)).toEqual(body.items.map(item => item.image_id));
  await expect(exportProgress(page)).toBeVisible({ timeout: 5000 });
  return { job, body };
}

export async function jobStatus(request, id) {
  const response = await request.get(`/api/export/jobs/${id}`, { timeout: 5000 });
  expect(response.status()).toBe(200);
  return response.json();
}
export async function waitExport(request, id, timeout = 120000) {
  let job;
  await expect.poll(async () => { job = await jobStatus(request, id); return terminalExport(job.status); }, { timeout, intervals: [100, 250, 500, 1000] }).toBe(true);
  return job;
}

export async function downloadExport(page, name = 'Download image') {
  const link = exportProgress(page).getByRole('link', { name, exact: true });
  await expect(link).toBeVisible({ timeout: 120000 });
  const href = await link.getAttribute('href');
  const url = new URL(href, page.url());
  expect(url.origin).toBe(new URL(page.url()).origin);
  expect(url.pathname).toMatch(/^\/api\/export\/jobs\/[^/]+\/(files\/[^/]+|archive)$/);
  const pending = page.waitForEvent('download', { timeout: 120000 });
  await link.click();
  const download = await pending;
  expect(await download.failure()).toBeNull();
  // Await the actual on-disk artifact, not just the browser event or link click.
  expect((await fs.stat(await download.path())).size).toBeGreaterThan(0);
  return download;
}

// Native Chromium download anchors bypass page.route; inject the fault on the
// actual HTTP transport instead. All headers/bytes still come from the service.
export async function downloadFaultProxy(origin) {
  let failPath = null;
  const observations = [];
  const server = http.createServer((incoming, outgoing) => {
    const target = new URL(incoming.url, origin);
    if (target.origin !== origin) { outgoing.destroy(); return; }
    const upstream = http.request(target, { method: incoming.method, headers: { ...incoming.headers, host: target.host } }, response => {
      const interrupt = target.pathname === failPath;
      if (!interrupt) { outgoing.writeHead(response.statusCode, response.headers); response.pipe(outgoing); return; }
      const observation = { path: target.pathname, status: response.statusCode, contentLength: Number(response.headers['content-length']), bytesForwarded: 0 };
      observations.push(observation);
      outgoing.writeHead(response.statusCode, response.headers);
      response.once('data', chunk => {
        const partial = chunk.subarray(0, Math.max(1, Math.floor(chunk.length / 2)));
        observation.bytesForwarded = partial.length;
        outgoing.write(partial, () => { outgoing.destroy(); response.destroy(); });
      });
    });
    upstream.on('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    observations,
    interrupt(path) { failPath = path; },
    restore() { failPath = null; },
    async close() {
      const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
      expect(server.listening).toBe(false);
    },
  };
}

// Normal workflow helper for the one-current-result lifecycle. Unlike teardown,
// this requires the user's named confirmation; never clear resume tokens here.
export async function discardViaUI(page, job) {
  if (!await exportProgress(page).isVisible()) {
    await page.getByRole('button', { name: 'Export progress', exact: true }).click();
  }
  await exportProgress(page).getByRole('button', { name: 'Discard prepared files', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Discard prepared files?', exact: true });
  await expect(confirmation).toBeVisible();
  const files = confirmation.getByRole('list', { name: 'Files to discard', exact: true });
  await expect(files.getByRole('listitem')).toHaveCount(job.items.length);
  for (const item of job.items) {
    await expect(files).toContainText(item.filename);
    await expect(files).toContainText(item.output_name);
  }
  const pathname = `/api/export/jobs/${job.id}`;
  const deleted = page.waitForResponse(response => new URL(response.url()).pathname === pathname && response.request().method() === 'DELETE');
  await confirmation.getByRole('button', { name: 'Discard prepared files', exact: true }).click();
  expect((await deleted).ok()).toBe(true);
  await expect.poll(async () => (await page.request.get(pathname)).status()).toBe(404);
  await expect(confirmation).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('raw-studio.export-job'))).toBeNull();
  // Discard may leave its terminal notice open; explicitly dismiss it as a user.
  if (await exportProgress(page).isVisible()) {
    await expect(exportProgress(page).getByRole('link')).toHaveCount(0);
    await expect(exportProgress(page).getByRole('button', { name: 'Retry status', exact: true })).toHaveCount(0);
    await exportProgress(page).getByRole('button', { name: 'Hide progress', exact: true }).click();
  }
  await expect(exportProgress(page)).not.toBeVisible();
}

export async function discardExport(request, id) {
  const response = await request.get(`/api/export/jobs/${id}`, { timeout: 5000 });
  if (response.status() === 404) return;
  expect(response.status()).toBe(200);
  if (!terminalExport((await response.json()).status)) {
    expect((await request.post(`/api/export/jobs/${id}/cancel`, { timeout: 5000 })).ok()).toBe(true);
    await waitExport(request, id);
  }
  expect((await request.delete(`/api/export/jobs/${id}`, { timeout: 120000 })).ok()).toBe(true);
  expect((await request.get(`/api/export/jobs/${id}`)).status()).toBe(404);
}

export async function singleExport(page, options = {}) {
  const jobs = new Set();
  try {
    const dialog = await openExport(page, options);
    const { job } = await prepareExport(page, dialog, jobs);
    const download = await downloadExport(page);
    const complete = await jobStatus(page.request, job.id);
    expect(complete.status).toBe('succeeded');
    const artifact = await inspectArtifact(download);
    expect(artifact.size).toEqual([complete.items[0].width, complete.items[0].height]);
    expect(artifact.profile).toBe(true);
    expect(artifact.exif).toBe(false);
    await discardViaUI(page, complete);
    return download;
  } finally {
    // Failure-only deletion fallback (successful UI discard is already 404).
    // Never manipulate tracking to make a subsequent normal export possible.
    await cleanupExportResources(page, page.request, { jobs, leavePage: true });
  }
}

export async function cleanupExportResources(page, request, { jobs = [], images = [], presets = [], leavePage = false } = {}) {
  const failures = [];
  const attempt = async (label, operation) => { try { await operation(); } catch (error) { failures.push(`${label}: ${error}`); } };
  if (!leavePage) {
    await attempt('routes', () => page.unrouteAll({ behavior: 'wait' }));
    await attempt('page', () => page.goto('about:blank'));
  }
  // Never let one failed cleanup strand the remaining owned resources.
  for (const id of jobs) await attempt(`job ${id}`, () => discardExport(request, id));
  for (const id of presets) await attempt(`preset ${id}`, async () => {
    const response = await request.get('/api/presets');
    expect(response.status()).toBe(200);
    const preset = (await response.json()).presets.find(item => item.id === id);
    if (preset) expect((await request.delete(`/api/presets/${id}?expected_revision=${preset.revision}`, { timeout: 120000 })).status()).toBe(204);
    expect((await (await request.get('/api/presets')).json()).presets.some(item => item.id === id)).toBe(false);
  });
  for (const id of [...images].reverse()) await attempt(`image ${id}`, async () => {
    expect([204, 404]).toContain((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status());
    expect((await request.get(`/api/images/${id}`)).status()).toBe(404);
  });
  expect(failures, 'All owned resource cleanups were attempted').toEqual([]);
}

export async function inspectArtifact(download) {
  expect(await download.failure()).toBeNull();
  return JSON.parse(execFileSync(python, ['-c', `import sys,json,zipfile,io,hashlib
from PIL import Image
def photo(data):
 im=Image.open(io.BytesIO(data)); profile=bool(im.info.get('icc_profile')); exif=bool(im.getexif()); im=im.convert('RGB')
 return {'size':list(im.size),'pixel':list(im.getpixel((0,0))),'pixels_sha256':hashlib.sha256(im.tobytes()).hexdigest(),'profile':profile,'exif':exif}
p=sys.argv[1]
if zipfile.is_zipfile(p):
 with zipfile.ZipFile(p) as z:
  names=z.namelist(); manifests=[n for n in names if n.endswith('.json')]
  assert len(manifests)==1, names
  assert len(names)==len(set(names)), names
  assert all('/' not in n and '\\\\' not in n for n in names), names
  result={'names':names,'manifest':json.loads(z.read(manifests[0])),'images':{n:photo(z.read(n)) for n in names if n not in manifests},'compression':[i.compress_type for i in z.infolist()]}
else:
 with open(p,'rb') as f: result=photo(f.read())
print(json.dumps(result))`, await download.path()], { timeout: 30000, encoding: 'utf8' }));
}
