import { test, expect } from '@playwright/test';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { syntheticPng, browse } from './reuse-helpers.js';
import { exportOriginalHashes as originalHashes, openExport, prepareExport, downloadExport, inspectArtifact, exportProgress, jobStatus, waitExport, cleanupExportResources, downloadFaultProxy, discardViaUI } from './export-ui.js';

test.use({ actionTimeout: 5000 });
const settingsKey = 'raw-studio.export-settings.v1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const output = row => row.filename.replace(/\.[^.]+$/, '-edited.png');
async function upload(request, images, name, buffer = syntheticPng(), mimeType = 'image/png') {
  const response = await request.post('/api/images', { multipart: { file: { name, mimeType, buffer } }, timeout: 120000 });
  expect(response.status()).toBe(201);
  const row = await response.json(); images.add(row.id);
  return row;
}
async function selectAll(page, prefix) {
  await browse(page, prefix);
  await page.getByRole('button', { name: 'Select all results', exact: true }).click();
}
async function hide(page) { await exportProgress(page).getByRole('button', { name: 'Hide progress', exact: true }).click(); }
function expectManifest(artifact, job) {
  // Manifest lists all outcomes; the frozen contract does not require a top-level status.
  // The actual job status is checked separately, including after partial ZIP downloads.
  expect(artifact.manifest.items.map(item => item.image_id)).toEqual(job.items.map(item => item.image_id));
  for (const item of job.items) {
    expect(artifact.manifest.items.find(entry => entry.image_id === item.image_id)).toMatchObject({
      image_id: item.image_id, output_name: item.output_name, status: item.status,
    });
  }
  expect(artifact.compression.every(value => value === 0)).toBe(true); // ZIP_STORED
  expect(JSON.stringify(artifact.manifest)).not.toMatch(/\/root\/|\.local-data|Traceback|GPS|source_path/);
}

test('real same-filename collisions have deterministic ZIP names, decoded pixels and complete manifest', async ({ page, request }) => {
  const images = new Set(), jobs = new Set();
  const prefix = `collision-${randomUUID()}`;
  try {
    const colors = [[35, 75, 115], [140, 90, 45], [60, 150, 90]];
    const rows = [];
    for (let i = 0; i < colors.length; i++) rows.push(await upload(request, images, `${prefix}.png`, syntheticPng(96, 64, colors[i])));
    const hashes = await originalHashes([...images]);
    await selectAll(page, prefix);
    const dialog = await openExport(page);
    const names = [`${prefix}-edited.png`, `${prefix}-edited-2.png`, `${prefix}-edited-3.png`];
    for (const name of names) await expect(dialog.getByText(name, { exact: true })).toBeVisible();
    const { job, body } = await prepareExport(page, dialog, jobs);
    expect(new Set(body.items.map(item => item.image_id))).toEqual(new Set(rows.map(row => row.id)));
    const download = await downloadExport(page, 'Download ZIP');
    expect(download.suggestedFilename()).toMatch(/\.zip$/i);
    const artifact = await inspectArtifact(download);
    const complete = await jobStatus(request, job.id);
    expect(complete.status).toBe('succeeded');
    expect(complete.items.map(item => item.output_name)).toEqual(names);
    expect(Object.keys(artifact.images)).toEqual(names);
    complete.items.forEach((item, i) => {
      const expectedColor = colors[rows.findIndex(row => row.id === item.image_id)];
      expect(artifact.images[names[i]].size).toEqual([96, 64]);
      expect(artifact.images[names[i]].pixel).toEqual(expectedColor);
      expect(artifact.images[names[i]].profile).toBe(true);
      expect(artifact.images[names[i]].exif).toBe(false);
    });
    expectManifest(artifact, complete);
    // A second native download retries delivery, not a second render/job or a JS Blob.
    const second = await downloadExport(page, 'Download ZIP');
    expect(hash(await fs.readFile(await second.path()))).toBe(hash(await fs.readFile(await download.path())));
    expect((await jobStatus(request, job.id)).items).toEqual(complete.items);
    expect(await originalHashes([...images])).toEqual(hashes);
  } finally { await cleanupExportResources(page, request, { images, jobs }); }
});

test('real missing target after dialog capture remains partial, exports valid peers and reports failure in ZIP', async ({ page, request }) => {
  const images = new Set(), jobs = new Set();
  const prefix = `partial-${randomUUID()}`;
  try {
    const missing = await upload(request, images, `${prefix}-0-missing.png`);
    const valid = await upload(request, images, `${prefix}-1-valid.png`, syntheticPng(91, 63, [90, 115, 145]));
    const hashes = await originalHashes([valid.id]);
    await selectAll(page, prefix);
    const dialog = await openExport(page);
    await expect(dialog).toContainText(missing.filename);
    await expect(dialog).toContainText(valid.filename);
    // Actual API deletion after authoritative capture, before admission. No original writes.
    expect((await request.delete(`/api/images/${missing.id}`)).status()).toBe(204);
    expect((await request.get(`/api/images/${missing.id}`)).status()).toBe(404);
    const { job, body } = await prepareExport(page, dialog, jobs);
    expect(body.items.map(item => item.image_id)).toEqual([missing.id, valid.id]);
    const artifact = await inspectArtifact(await downloadExport(page, 'Download ZIP'));
    const complete = await jobStatus(request, job.id);
    expect(complete.status).toBe('partial');
    expect(complete.counts).toMatchObject({ total: 2, completed: 2, succeeded: 1, failed: 1 });
    expect(complete.items.find(item => item.image_id === missing.id)).toMatchObject({ status: 'failed', download_url: null });
    expect(complete.items.find(item => item.image_id === missing.id).error).toBeTruthy();
    expect(Object.keys(artifact.images)).toEqual([output(valid)]);
    expect(artifact.images[output(valid)]).toMatchObject({ size: [91, 63], pixel: [90, 115, 145] });
    expectManifest(artifact, complete);
    expect(artifact.manifest.items.find(item => item.image_id === missing.id).error).toBeTruthy();
    await expect(exportProgress(page)).toContainText(/partial/i);
    // Archive availability/re-download cannot relabel a partial export as full success.
    await downloadExport(page, 'Download ZIP');
    await hide(page);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Export progress', exact: true })).toBeVisible();
    if (!await exportProgress(page).isVisible()) await page.getByRole('button', { name: 'Export progress', exact: true }).click();
    await expect(exportProgress(page)).toContainText(/partial/i);
    expect((await jobStatus(request, job.id)).status).toBe('partial');
    expect(await originalHashes([valid.id])).toEqual(hashes);
  } finally { await cleanupExportResources(page, request, { images, jobs }); }
});

test('output presets expose persisted validated settings and shrink-only long-edge/fit-box real dimensions', async ({ page, request }, testInfo) => {
  const images = new Set(), jobs = new Set();
  const prefix = `sizing-${randomUUID()}`;
  try {
    const rows = [
      await upload(request, images, `${prefix}-0-landscape.png`, syntheticPng(301, 201)),
      await upload(request, images, `${prefix}-1-portrait.png`, syntheticPng(201, 301)),
      await upload(request, images, `${prefix}-2-tiny.png`, syntheticPng(7, 3)),
    ];
    const hashes = await originalHashes([...images]);
    const reloadAndReselect = async (retainedJob = null) => {
      await page.reload();
      if (retainedJob) {
        // Observe retained progress BEFORE explicit disposition for a new export.
        await expect(exportProgress(page)).toBeVisible();
        await expect(exportProgress(page).getByRole('link', { name: 'Download ZIP', exact: true })).toHaveAttribute('href', retainedJob.archive.url);
        expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('raw-studio.export-job')))).toEqual({ requestId: retainedJob.client_request_id, jobId: retainedJob.id });
      } else {
        await expect(exportProgress(page)).not.toBeVisible();
      }
      await expect(page.locator('.library-card')).toHaveCount(rows.length);
      await testInfo.attach('settings-reload', { body: JSON.stringify(await page.evaluate(() => ({
        progressOpen: !!document.querySelector('dialog[open]'),
        selected: [...document.querySelectorAll('.library-card[aria-pressed="true"]')].map(el => el.title),
        exportDisabled: [...document.querySelectorAll('button')].find(el => el.textContent === 'Export')?.disabled,
      }))), contentType: 'application/json' });
      if (retainedJob) await hide(page);
      await expect(exportProgress(page)).not.toBeVisible();
      // Output settings do not persist the explicit set (Library remembers only
      // the primary photograph); Select all initially need not set a primary.
      await page.getByRole('button', { name: 'Select all results', exact: true }).click();
      await expect(page.locator('.library-card[aria-pressed="true"]')).toHaveCount(rows.length);
      await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    };
    await selectAll(page, prefix);
    let dialog = await openExport(page);
    for (const [label, format, mode] of [['Full-size JPEG', 'jpeg', 'original'], ['Full-size PNG', 'png', 'original'], ['Web JPEG — 2048 px', 'jpeg', 'long_edge']]) {
      await dialog.getByRole('combobox', { name: 'Output preset', exact: true }).selectOption({ label });
      await expect(dialog.getByRole('combobox', { name: 'File format', exact: true })).toHaveValue(format);
      await expect(dialog.getByRole('combobox', { name: 'Resize', exact: true })).toHaveValue(mode);
    }
    await expect(dialog.getByRole('spinbutton', { name: 'Long edge', exact: true })).toHaveValue('2048');
    const web = await prepareExport(page, dialog, jobs);
    const webArtifact = await inspectArtifact(await downloadExport(page, 'Download ZIP'));
    expect(web.body.settings.resize).toEqual({ mode: 'long_edge', long_edge: 2048 });
    // Web preset never enlarges the original, even a tiny photograph.
    for (const row of rows) expect(webArtifact.images[row.filename.replace('.png', '-edited.jpg')].size).toEqual([row.width, row.height]);
    await discardViaUI(page, await jobStatus(request, web.job.id));
    for (const [mode, values, expected] of [
      ['long_edge', { 'Long edge': 100 }, [[100, 67], [67, 100], [7, 3]]],
      ['fit_box', { 'Maximum width': 90, 'Maximum height': 60 }, [[90, 60], [40, 60], [7, 3]]],
    ]) {
      dialog = await openExport(page, { resize: mode });
      for (const [label, value] of Object.entries(values)) await dialog.getByRole('spinbutton', { name: label, exact: true }).fill(String(value));
      for (const [i, row] of rows.entries()) await expect(dialog.getByRole('listitem').filter({ hasText: row.filename })).toContainText(`${expected[i][0]} × ${expected[i][1]} px`);
      const { job, body } = await prepareExport(page, dialog, jobs);
      const artifact = await inspectArtifact(await downloadExport(page, 'Download ZIP'));
      const complete = await jobStatus(request, job.id);
      rows.forEach((row, i) => {
        expect(artifact.images[output(row)].size).toEqual(expected[i]);
        const item = complete.items.find(item => item.image_id === row.id);
        expect([item.width, item.height]).toEqual(expected[i]);
      });
      await hide(page);
      const remembered = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey);
      expect(remembered).toEqual({ version: 1, settings: body.settings });
      expect(Object.keys(remembered.settings).sort()).toEqual(['format', 'metadata', 'naming', 'profile', 'quality', 'resize']);
      await reloadAndReselect(complete);
      await discardViaUI(page, complete);
      // Open without the helper: it intentionally resets old tests to original size.
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Export photographs', exact: true });
      await expect(dialog.getByRole('combobox', { name: 'Resize', exact: true })).toHaveValue(mode);
      for (const [label, value] of Object.entries(values)) await expect(dialog.getByRole('spinbutton', { name: label, exact: true })).toHaveValue(String(value));
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    dialog = await openExport(page, { resize: 'long_edge' });
    const edge = dialog.getByRole('spinbutton', { name: 'Long edge', exact: true });
    for (const invalid of ['0', '-1', '1.5', '32769', '']) {
      await edge.fill(invalid);
      await expect(dialog.getByRole('button', { name: 'Prepare export', exact: true })).toBeDisabled();
    }
    await edge.fill('100');
    await expect(dialog.getByRole('button', { name: 'Prepare export', exact: true })).toBeEnabled();
    await dialog.getByRole('combobox', { name: 'File format', exact: true }).selectOption('jpeg');
    const quality = dialog.getByRole('spinbutton', { name: 'JPEG quality', exact: true });
    for (const invalid of ['0', '101', '50.5']) {
      await quality.fill(invalid);
      await expect(dialog.getByRole('button', { name: 'Prepare export', exact: true })).toBeDisabled();
    }
    await quality.fill('95');
    await expect(dialog.getByRole('button', { name: 'Prepare export', exact: true })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    const settings = (await page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey)).settings;
    for (const corrupt of [
      { version: 999, settings },
      { version: 1, settings: { ...settings, resize: { mode: 'long_edge', long_edge: 0 } } },
      { version: 1, settings: { ...settings, destination: '/never-a-destination' } },
    ]) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [settingsKey, corrupt]);
      await reloadAndReselect();
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Export photographs', exact: true });
      await expect(dialog.getByRole('combobox', { name: 'Resize', exact: true })).toHaveValue('original');
      await expect(dialog.getByRole('combobox', { name: 'File format', exact: true })).toHaveValue('jpeg');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    expect(await originalHashes([...images])).toEqual(hashes);
  } finally { await cleanupExportResources(page, request, { images, jobs }); }
});

test('retained result reopens without POST; Cancel keeps files and named discard permits ten real tiny exports', async ({ page, request }, testInfo) => {
  test.setTimeout(180000);
  const images = new Set(), jobs = new Set(), requestIds = new Set();
  const prefix = `retained-${randomUUID()}`;
  const posts = [], deletes = [], observations = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path === '/api/export/jobs' && req.method() === 'POST') posts.push(req.postDataJSON());
    if (/^\/api\/export\/jobs\/[^/]+$/.test(path) && req.method() === 'DELETE') deletes.push(path);
  });
  try {
    const row = await upload(request, images, `${prefix}.png`, syntheticPng(7, 3, [70, 95, 120]));
    const hashes = await originalHashes([...images]);
    await selectAll(page, prefix);
    // Ten sequential preparations cross the service's eight-result quota. Every
    // disposal is a named UI action, never an API reset between iterations.
    for (let index = 0; index < 10; index++) {
      const { job, body } = await prepareExport(page, await openExport(page), jobs);
      requestIds.add(body.client_request_id);
      const download = await downloadExport(page);
      expect(download.suggestedFilename()).toBe(output(row));
      const artifact = await inspectArtifact(download);
      expect(artifact).toMatchObject({ size: [7, 3], pixel: [70, 95, 120], profile: true, exif: false });
      const complete = await jobStatus(request, job.id);
      expect(complete.status).toBe('succeeded');
      const filePath = complete.items[0].download_url;
      const tracking = { requestId: body.client_request_id, jobId: job.id };
      await hide(page);
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await expect(exportProgress(page)).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Export photographs', exact: true })).not.toBeVisible();
      await expect(exportProgress(page).getByRole('link', { name: 'Download image', exact: true })).toHaveAttribute('href', filePath);
      await expect(exportProgress(page)).toContainText(row.filename);
      expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('raw-studio.export-job')))).toEqual(tracking);
      expect(posts).toHaveLength(index + 1);
      expect(deletes).toHaveLength(index);

      await exportProgress(page).getByRole('button', { name: 'Discard prepared files', exact: true }).click();
      const confirmation = page.getByRole('dialog', { name: 'Discard prepared files?', exact: true });
      await expect(confirmation).toBeVisible();
      const files = confirmation.getByRole('list', { name: 'Files to discard', exact: true });
      await expect(files.getByRole('listitem')).toHaveCount(1);
      await expect(files).toContainText(row.filename);
      await expect(files).toContainText(complete.items[0].output_name);
      await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(confirmation).not.toBeVisible();
      await expect(exportProgress(page)).toBeVisible();
      expect(deletes).toHaveLength(index);
      expect((await jobStatus(request, job.id)).items).toEqual(complete.items);
      expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('raw-studio.export-job')))).toEqual(tracking);
      const keptFile = await request.get(filePath);
      expect(keptFile.status()).toBe(200);
      expect(hash(await keptFile.body())).toBe(hash(await fs.readFile(await download.path())));
      await expect(exportProgress(page).getByRole('link', { name: 'Download image', exact: true })).toHaveAttribute('href', filePath);
      expect(posts).toHaveLength(index + 1);

      await discardViaUI(page, complete);
      expect(deletes).toHaveLength(index + 1);
      expect((await request.get(filePath)).status()).toBe(404);
      expect((await request.get(`/api/export/requests/${body.client_request_id}`)).status()).toBe(404);
      await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
      observations.push({ jobId: job.id, requestId: body.client_request_id, filePath, artifact, discarded: true });
    }
    expect(jobs.size).toBe(10);
    expect(requestIds.size).toBe(10);
    expect(posts).toHaveLength(10);
    expect(deletes).toHaveLength(10);
    expect(await originalHashes([...images])).toEqual(hashes);
  } finally {
    try { await testInfo.attach('retained-result-ten-real-exports', { body: JSON.stringify(observations), contentType: 'application/json' }); }
    finally { await cleanupExportResources(page, request, { images, jobs }); }
  }
});

test('controlled transport fixture: lost POST before dispatch survives reload/real 404 until request cancellation rejects late payload', async ({ page, request }, testInfo) => {
  test.setTimeout(120000);
  const images = new Set(), jobs = new Set();
  const prefix = `unknown-admission-${randomUUID()}`;
  const intercepted = [], requests = [], observation = { fixture: 'controlled transport: abort original POST before server dispatch; replay captured bytes only after real cancellation acknowledgment' };
  let captured = null, acknowledged = false;
  const tracking = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('raw-studio.export-job')));
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (/^\/api\/(export\/(jobs|requests)|images)(\/|$)/.test(path)) requests.push({ path, method: req.method() });
  });
  try {
    const row = await upload(request, images, `${prefix}.png`, syntheticPng(7, 3));
    const hashes = await originalHashes([...images]);
    await selectAll(page, prefix);
    const dialog = await openExport(page);
    // This is a deliberate fetch-transport fault, NOT an admission lock fixture.
    // No route.fulfill, invented job, fake status response, or fabricated output:
    // request lookup, cancellation and the later POST all reach the real service.
    await page.route('**/api/export/jobs', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const raw = route.request().postDataBuffer();
      const body = route.request().postDataJSON();
      intercepted.push(body.client_request_id);
      captured ??= { raw, body };
      await route.abort('connectionreset');
    });
    const firstLookup = page.waitForResponse(response => /^\/api\/export\/requests\/[^/]+$/.test(new URL(response.url()).pathname) && response.request().method() === 'GET');
    await dialog.getByRole('button', { name: 'Prepare export', exact: true }).click();
    const unknown = await firstLookup;
    expect(captured).not.toBeNull();
    expect(Buffer.isBuffer(captured.raw)).toBe(true);
    expect(JSON.parse(captured.raw.toString('utf8'))).toEqual(captured.body);
    observation.payloadSha256 = hash(captured.raw);
    const requestId = captured.body.client_request_id;
    const requestPath = `/api/export/requests/${requestId}`;
    expect(new URL(unknown.url()).pathname).toBe(requestPath);
    expect(unknown.status()).toBe(404);
    expect(captured.body.items.map(item => item.image_id)).toEqual([row.id]);
    expect(await tracking()).toEqual({ requestId, jobId: null });
    await expect(exportProgress(page)).toContainText(/status unknown/i);

    requests.length = 0;
    const resumedLookup = page.waitForResponse(response => new URL(response.url()).pathname === requestPath && response.request().method() === 'GET');
    await page.reload();
    const resumed = await resumedLookup;
    expect(resumed.status()).toBe(404);
    expect(requests[0]).toEqual({ path: requestPath, method: 'GET' });
    await expect(exportProgress(page)).toBeVisible();
    await expect(exportProgress(page)).toContainText(/status unknown/i);
    expect(await tracking()).toEqual({ requestId, jobId: null });
    await expect(exportProgress(page).getByRole('link')).toHaveCount(0);
    await expect(exportProgress(page).getByRole('button', { name: 'Cancel export', exact: true })).toBeEnabled();
    await expect(exportProgress(page).getByRole('button', { name: 'Retry status', exact: true })).toBeEnabled();
    const retryLookup = page.waitForResponse(response => new URL(response.url()).pathname === requestPath && response.request().method() === 'GET');
    await exportProgress(page).getByRole('button', { name: 'Retry status', exact: true }).click();
    expect((await retryLookup).status()).toBe(404);
    await hide(page);
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Export progress', exact: true }).click();
    expect(await tracking()).toEqual({ requestId, jobId: null });
    expect(intercepted).toEqual([requestId]);
    expect(requests.filter(req => req.path === '/api/export/jobs' && req.method === 'POST')).toEqual([]);

    const cancellation = page.waitForResponse(response => new URL(response.url()).pathname === `${requestPath}/cancel` && response.request().method() === 'POST');
    await exportProgress(page).getByRole('button', { name: 'Cancel export', exact: true }).click();
    const cancelled = await cancellation;
    const ack = await cancelled.json();
    if (ack.job?.id) jobs.add(ack.job.id);
    expect(cancelled.status()).toBe(200);
    expect(ack).toEqual({ request_id: requestId, cancelled: true, job: null });
    acknowledged = true;
    observation.ack = ack;
    await expect.poll(tracking).toBeNull();
    await expect(exportProgress(page)).toContainText(/cancelled before admission/i);
    await expect(exportProgress(page).getByRole('button', { name: 'Retry status', exact: true })).toHaveCount(0);
    await expect(exportProgress(page).getByRole('button', { name: 'Cancel export', exact: true })).toHaveCount(0);
    await expect(exportProgress(page).getByRole('link')).toHaveCount(0);
    expect((await request.get(requestPath)).status()).toBe(410);

    // APIRequestContext bypasses the browser route: dispatch the EXACT original
    // bytes late, with the same UUID/snapshot, against the real cancellation marker.
    const late = await request.post('/api/export/jobs', { data: captured.raw, headers: { 'Content-Type': 'application/json' }, timeout: 10000 });
    const rejected = await late.json();
    if (rejected.id) jobs.add(rejected.id); // Own unexpected acceptance before failing.
    observation.late = { status: late.status(), body: rejected };
    expect(late.status()).toBe(410);
    expect(rejected.detail).toMatch(/cancel/i);
    expect(rejected).not.toHaveProperty('id');
    expect((await request.get(requestPath)).status()).toBe(410);
    const repeatedCancel = await request.post(`${requestPath}/cancel`);
    expect(repeatedCancel.status()).toBe(200);
    expect(await repeatedCancel.json()).toEqual(ack); // Still no job was admitted.
    expect(await tracking()).toBeNull();
    expect(intercepted).toEqual([requestId]);

    await hide(page);
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    await page.unroute('**/api/export/jobs');
    await browse(page, prefix, false);
    await page.getByRole('button', { name: 'Select all results', exact: true }).click();
    const next = await prepareExport(page, await openExport(page), jobs);
    expect(next.body.client_request_id).not.toBe(requestId);
    const artifact = await inspectArtifact(await downloadExport(page));
    expect(artifact).toMatchObject({ size: [7, 3], pixel: [65, 90, 110], profile: true, exif: false });
    const complete = await jobStatus(request, next.job.id);
    expect(complete.status).toBe('succeeded');
    await discardViaUI(page, complete);
    expect((await request.get(requestPath)).status()).toBe(410);
    expect(await originalHashes([...images])).toEqual(hashes);
  } finally {
    try {
      // A failed assertion must not leave an ambiguous identifier behind. This
      // is teardown only; normal recovery above uses the named Cancel export UI.
      if (captured && !acknowledged) {
        const response = await request.post(`/api/export/requests/${captured.body.client_request_id}/cancel`);
        const ack = await response.json();
        if (ack.job?.id) jobs.add(ack.job.id);
        expect(response.status()).toBe(200);
        expect(ack).toMatchObject({ request_id: captured.body.client_request_id, cancelled: true });
      }
    } finally {
      try { await testInfo.attach('controlled-lost-post-before-dispatch', { body: JSON.stringify({ ...observation, intercepted, requests }), contentType: 'application/json' }); }
      finally { await cleanupExportResources(page, request, { images, jobs }); }
    }
  }
});

test('failed attachment delivery can retry the same real job without rerender or original mutation', async ({ browser, baseURL, request }, testInfo) => {
  const images = new Set(), jobs = new Set();
  const prefix = `delivery-${randomUUID()}`;
  const transport = await downloadFaultProxy(new URL(baseURL).origin);
  let context, page;
  try {
    context = await browser.newContext({ baseURL, proxy: { server: transport.server, bypass: '<-loopback>' }, acceptDownloads: true });
    page = await context.newPage();
    const row = await upload(request, images, `${prefix}.png`);
    const hashes = await originalHashes([...images]);
    await selectAll(page, prefix);
    const { job } = await prepareExport(page, await openExport(page), jobs);
    const complete = await waitExport(request, job.id);
    expect(complete.status).toBe('succeeded');
    const url = new URL(complete.items[0].download_url, page.url()).href;
    // The original page.route abort never intercepted Chromium's download
    // (route hits / response / requestfailed all absent; download succeeded).
    // Interrupt only this real attachment, after forwarding real response bytes.
    const observation = { routeHits: [], responses: [], requestFailures: [], downloads: [], transport: transport.observations };
    page.on('response', response => { if (response.url() === url) observation.responses.push({ url: response.url(), status: response.status() }); });
    page.on('requestfailed', req => { if (req.url() === url) observation.requestFailures.push(req.failure()); });
    await page.route(url, route => { observation.routeHits.push(route.request().url()); return route.continue(); });
    const newJobs = [];
    page.on('request', req => { if (new URL(req.url()).pathname === '/api/export/jobs' && req.method() === 'POST') newJobs.push(req.url()); });
    transport.interrupt(new URL(url).pathname);
    const failed = page.waitForEvent('download', { timeout: 10000 });
    try {
      await exportProgress(page).getByRole('link', { name: 'Download image', exact: true }).click();
      const download = await failed;
      const failure = await download.failure();
      observation.downloads.push({ url: download.url(), failure });
      expect(download.url()).toBe(url);
      expect(failure).toBeTruthy();
      await expect(download.path()).rejects.toThrow();
      expect(transport.observations.length).toBeGreaterThan(0);
      for (const response of transport.observations) {
        expect(response.status).toBe(200);
        expect(response.bytesForwarded).toBeGreaterThan(0);
        expect(response.bytesForwarded).toBeLessThan(response.contentLength);
      }
    } finally {
      transport.restore();
      await testInfo.attach('attachment-transport-failure', { body: JSON.stringify(observation), contentType: 'application/json' });
    }
    await expect(exportProgress(page)).toBeVisible();
    const retryDownload = await downloadExport(page);
    expect(retryDownload.url()).toBe(url);
    const artifact = await inspectArtifact(retryDownload);
    expect(artifact).toMatchObject({ size: [row.width, row.height], pixel: [65, 90, 110] });
    expect(newJobs).toEqual([]);
    await testInfo.attach('attachment-retry', { body: JSON.stringify({ url: retryDownload.url(), filename: retryDownload.suggestedFilename(), artifact, newJobs }), contentType: 'application/json' });
    const retry = await jobStatus(request, job.id);
    expect(retry.items).toEqual(complete.items);
    expect(retry.status).toBe('succeeded');
    expect(retry.id).toBe(job.id);
    expect(await originalHashes([...images])).toEqual(hashes);
  } finally {
    try { if (page) await cleanupExportResources(page, request, { images, jobs }); }
    finally { try { await context?.close(); } finally { await transport.close(); } }
  }
});

test('actual Canon multi-item job keeps captured selection immutable, supports responsive hide/reload/cancel and honest native wait', async ({ page, request }, testInfo) => {
  test.setTimeout(300000);
  const sample = fileURLToPath(new URL('../test-data/cr2/single/1P5A4470.CR2', import.meta.url));
  test.skip(!await fs.stat(sample).then(() => true).catch(() => false), 'Supplied Canon fixture missing');
  const images = new Set(), jobs = new Set();
  const prefix = `canon-job-${randomUUID()}`;
  const bytes = await fs.readFile(sample), originalHash = hash(bytes);
  try {
    const rows = [];
    // Four genuine RAW imports, not mocked native timing or simulated job states.
    for (let i = 0; i < 4; i++) rows.push(await upload(request, images, `${prefix}-${i}.CR2`, bytes, 'application/octet-stream'));
    const hashes = await originalHashes([...images]);
    if (hashes) for (const [, value] of hashes) expect(value).toBe(originalHash);
    await selectAll(page, prefix);
    const { job, body } = await prepareExport(page, await openExport(page, { format: 'jpeg' }), jobs);
    const captured = rows.map(row => row.id);
    expect(body.items.map(item => item.image_id)).toEqual(captured);
    const statusStarted = Date.now();
    const running = await jobStatus(request, job.id);
    expect(['queued', 'running']).toContain(running.status);
    expect(Date.now() - statusStarted).toBeLessThan(5000);
    await hide(page);
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Open in Develop', exact: true })).toBeDisabled();
    await page.getByRole('searchbox', { name: 'Search filenames', exact: true }).fill(rows[3].filename);
    await expect(page.locator('.library-card')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await page.locator('.library-card').click();
    expect((await jobStatus(request, job.id)).items.map(item => item.image_id)).toEqual(captured);
    expect((await request.delete(`/api/images/${rows[0].id}`, { timeout: 5000 })).status()).toBe(409);
    await page.getByRole('button', { name: 'Export progress', exact: true }).click();
    await expect(exportProgress(page)).toBeVisible();
    const requests = [];
    page.on('request', req => { if (/\/api\/(export\/(jobs|requests)|images)(\/|$)/.test(new URL(req.url()).pathname)) requests.push(new URL(req.url()).pathname); });
    await page.reload();
    const progress = exportProgress(page);
    await expect(progress.getByRole('button', { name: 'Cancel export', exact: true })).toBeEnabled();
    expect(requests[0]).toBe(`/api/export/jobs/${job.id}`);
    const cancelResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/export/jobs/${job.id}/cancel` && response.request().method() === 'POST');
    const cancelStart = Date.now();
    await progress.getByRole('button', { name: 'Cancel export', exact: true }).click();
    const response = await cancelResponse;
    expect(response.ok()).toBe(true);
    const cancelLatency = Date.now() - cancelStart;
    expect(cancelLatency).toBeLessThan(5000);
    const cancelling = await response.json();
    expect(cancelling.cancel_requested).toBe(true);
    // Completion can beat the first paint. Only require native-wait wording while active.
    if (!['cancelled', 'partial', 'succeeded', 'failed'].includes(cancelling.status)) {
      await expect(progress).toContainText(/native|decoder|encoder/i);
      await expect(progress).toContainText(/wait|finish|delay/i);
    }
    const complete = await waitExport(request, job.id, 180000);
    expect(complete.status).toBe('cancelled');
    expect(complete.items.map(item => item.image_id)).toEqual(captured);
    expect(complete.items.some(item => ['cancelled', 'skipped'].includes(item.status))).toBe(true);
    expect(complete.counts.completed).toBe(4);
    await expect(progress).toContainText(/cancelled/i);
    await testInfo.attach('native-cancel-observation', { body: JSON.stringify({ cancelResponseMs: cancelLatency, terminalMs: Date.now() - cancelStart, items: complete.items.map(item => ({ status: item.status, width: item.width, height: item.height })) }), contentType: 'application/json' });
    await hide(page);
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    expect(await originalHashes([...images])).toEqual(hashes);
    expect(hash(await fs.readFile(sample))).toBe(originalHash);
  } finally { await cleanupExportResources(page, request, { images, jobs }); }
});

// Bounded 200-row metadata/thumbnail fixture for layout ONLY. Never submit a fake job.
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`200-target export dialog keyboard/viewport before auto-scroll at ${viewport.width}px (layout-only fixture metadata)`, async ({ page, request }, testInfo) => {
    const images = new Set();
    const prefix = `export-layout-${randomUUID()}`;
    let submitted = 0;
    try {
      const thumbnail = syntheticPng();
      const seed = await upload(request, images, `${prefix}.png`, thumbnail);
      const rows = Array.from({ length: 200 }, (_, i) => ({ ...seed, id: randomUUID(), filename: `${prefix}-${String(i).padStart(3, '0')}.png` }));
      await page.route('**/api/images', route => route.fulfill({ json: rows }));
      await page.route(/\/api\/images\/[^/]+$/, route => {
        const row = rows.find(item => route.request().url().endsWith(`/${item.id}`));
        return row ? route.fulfill({ json: row }) : route.continue();
      });
      await page.route('**/api/images/*/thumbnail*', route => route.fulfill({ contentType: 'image/png', body: thumbnail }));
      await page.route('**/api/export/jobs', route => { submitted++; return route.abort(); });
      await page.setViewportSize(viewport);
      await selectAll(page, prefix);
      // Do not use openExport: its selectOption actions could conceal initial clipping.
      const trigger = page.getByRole('button', { name: 'Export', exact: true });
      await trigger.focus(); await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Export photographs', exact: true });
      await expect(dialog).toBeVisible({ timeout: 30000 });
      await expect(dialog.getByRole('listitem')).toHaveCount(200);
      // Measure and hit-test BEFORE any field/list click, focus, or scrollIntoView.
      const initial = await dialog.evaluate(element => {
        const box = node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
        const cancel = [...element.querySelectorAll('button')].find(button => button.textContent === 'Cancel');
        const list = element.querySelector('ul');
        const first = list.firstElementChild;
        const b = cancel.getBoundingClientRect();
        return { dialog: box(element), cancel: box(cancel), first: box(first), list: box(list), listScrollTop: list.scrollTop, focusedCancel: document.activeElement === cancel, cancelHit: document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === cancel, overflow: document.documentElement.scrollWidth > innerWidth, viewportHeight: innerHeight };
      });
      await testInfo.attach('before-auto-scroll', { body: JSON.stringify(initial), contentType: 'application/json' });
      expect(initial.dialog.top).toBeGreaterThanOrEqual(0);
      expect(initial.dialog.bottom).toBeLessThanOrEqual(viewport.height);
      expect(initial.cancel.top).toBeGreaterThanOrEqual(0);
      expect(initial.cancel.bottom).toBeLessThanOrEqual(viewport.height);
      expect(initial.cancelHit).toBe(true); expect(initial.focusedCancel).toBe(true);
      expect(initial.listScrollTop).toBe(0);
      expect(initial.first.bottom).toBeLessThanOrEqual(initial.list.bottom);
      expect(initial.first.bottom).toBeLessThanOrEqual(viewport.height);
      expect(initial.overflow).toBe(false);
      // Real keyboard traversal remains in native modal; Escape restores the trigger.
      await dialog.evaluate(element => {
        element.focusObservations = [];
        element.observeFocus = event => element.focusObservations.push({ tag: event.target.tagName, inside: element.contains(event.target) });
        document.addEventListener('focusin', element.observeFocus, true);
      });
      const focusSequence = [];
      for (let i = 0; i < 18; i++) {
        await page.keyboard.press('Tab');
        focusSequence.push(await dialog.evaluate(element => {
          const active = document.activeElement;
          return { tag: active.tagName, label: active.getAttribute('aria-label') ?? active.labels?.[0]?.textContent ?? (active.tagName === 'BODY' ? null : active.textContent), inside: element.contains(active), documentFocus: document.hasFocus(), modal: element.matches(':modal') };
        }));
      }
      // Native Chromium may yield to browser chrome after the final control.
      // BODY is allowed only with a blurred document at that exact boundary,
      // followed by native Tab return to the first dialog control. Never focus
      // a control ourselves: doing so would hide a genuine modal focus escape.
      if (!focusSequence.at(-1).inside) {
        await page.keyboard.press('Tab');
        focusSequence.push(await dialog.evaluate(element => ({ tag: document.activeElement.tagName, label: document.activeElement.getAttribute('aria-label'), inside: element.contains(document.activeElement), documentFocus: document.hasFocus(), modal: element.matches(':modal') })));
      }
      const focusEvents = await dialog.evaluate(element => {
        document.removeEventListener('focusin', element.observeFocus, true);
        return element.focusObservations;
      });
      await testInfo.attach('native-modal-focus', { body: JSON.stringify({ focusSequence, focusEvents }), contentType: 'application/json' });
      // Continuous capture also catches transient background-control focus
      // between the post-Tab snapshots, not only the final activeElement.
      expect(focusEvents.length).toBeGreaterThan(0);
      expect(focusEvents.filter(event => !event.inside)).toEqual([]);
      for (const [i, focus] of focusSequence.entries()) {
        expect(focus.modal, JSON.stringify(focus)).toBe(true);
        if (focus.inside) {
          expect(focus.documentFocus).toBe(true);
        } else {
          expect(focus).toMatchObject({ tag: 'BODY', documentFocus: false });
          expect(focusSequence[i - 1]).toMatchObject({ inside: true, label: 'Prepare export' });
          expect(focusSequence[i + 1]).toMatchObject({ inside: true, label: 'Close dialog', documentFocus: true });
        }
      }
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
      expect(submitted).toBe(0);
    } finally { await cleanupExportResources(page, request, { images }); }
  });
}
