// Finite real production-browser export audit. AUTHORING: node --check only.
// Run only after exclusive browser/native/port-8000 ownership is handed over.
import {createRequire} from 'node:module';
import { verifiedDiscardDiagnostic } from './batch_export_events.mjs';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'e2e/package.json'));
const { chromium, request, expect } = require('@playwright/test');
const args = process.argv.slice(2);
if (!args[0] || args.some((v, i) => i > 0 && v !== '--shots')) {
  throw Error('Usage: node docs/audits/batch_export_review.mjs NEW_OUTDIR [--shots]');
}
const out = path.resolve(args[0]);
// Never replace a prior attempt, including an unfavorable or failed attempt.
fs.mkdirSync(out, { recursive: false });
const origin = 'http://127.0.0.1:8000';
const python = path.join(root, '.venv/bin/python');
const source = path.join(root, 'test-data/cr2/single/1P5A4470.CR2');
const viewports = [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 390, height: 844 }];
const settingsKey = 'raw-studio.export-settings.v1';
const terminal = job => ['succeeded', 'partial', 'failed', 'cancelled'].includes(job.status)
  && !['pending', 'running'].includes(job.archive.status);
const now = () => performance.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hashBytes = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sha = filename => hashBytes(fs.readFileSync(filename));
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialogFor = page => page.getByRole('dialog', { name: 'Export photographs', exact: true });
const result = {
  schema: 1, complete: false, startedAt: new Date().toISOString(), root, out,
  parameters: {
    origin, viewports, repetitions: 3, screenshot: args.includes('--shots'),
    synthetic: [{ width: 301, height: 201, rgb: [35, 75, 115] }, { width: 201, height: 301, rgb: [140, 90, 45] }],
    repeatedFlows: ['single-original-png', 'pair-long100-png'],
    supplementalPerViewport: ['pair-fit90x60-png', 'pair-web2048-jpeg'],
    canon: { path: source, copies: 2, successfulBatches: 1, outputLongEdge: 256, cancellationAttempts: 3, cancelOutputLongEdge: 128 },
    layout: { realTinyImports: 200, width: 7, height: 3, preparedJobs: 0 },
    rssIntervalMs: 50, diskIntervalMs: 250, nativeJobTimeoutMs: 180000,
    statusObserverIntervalMs: 250, actionTimeoutMs: 6000, apiTimeoutMs: 120000,
    overallPhaseAdmissionBudgetMs: 2400000,
  },
  limits: [
    'Linux headless Chromium, DPR 1, no CPU/network throttling or OS cache flush; not target-Mac, Safari, physical mobile or photographic-quality evidence.',
    'Each repeated flow n=3; supplemental sizing, partial and Canon success n=1; actual active cancellation n=1 per viewport. No tail-latency/significance claim.',
    'Fixed viewport/filename/flow order; a fresh synthetic pair per viewport, warm carryover within it. Canon is two independent imports of ONE scene, not two-scene quality evidence.',
    'Form readiness and Prepare-to-visible terminal/link include automation and UI polling, not compositor paint. Terminal transport observations are recorded separately.',
    'Native anchors use downloadExport and actual Download.failure/path/saveAs; delivery timing excludes preparation and artifact decoding. A transparent loopback proxy is measurement overhead, not a production baseline.',
    'Transport NDJSON is authoritative for all browser/API/native-download requests. Browser events overlap that trace and must NOT be added to it. Transport concurrency is HTTP, not native processing concurrency.',
    'Independent Python sampler: server PID and recursively discovered descendants (separately listed), excludes browser/proxy/harness/sampler. Current RSS sampled, not allocation bound; descendants between samples can be missed.',
    'Recursive managed logical/allocated disk includes ALL cache slots, descriptors and .exports staging/archive files; 250ms snapshots can miss short-lived peaks. Full file lists retained in resources.jsonl.',
    'Small outputs still require full RAW decode/render. Canon work is bounded: one two-item success plus one two-item cancellation attempt per viewport, no full-resolution output benchmark.',
    '200 genuinely imported 7x3 PNGs are a layout/capture fixture only, never submitted; no 200-photo render throughput claim and no route.fulfill/fake response/image substitute.',
    'Cancellation must reach the real service while a job is active. Native-wait wording is checked while the cancellation acknowledgment remains active; a race is a coverage failure, not simulated or retried until passing.',
    'Parent reruns the original baseline probes unchanged separately; this script neither modifies nor substitutes for them.',
  ],
  phases: [], samples: [], observations: [], geometries: [], keyboard: [],
  transportRequests: [], browserRequests: [], errors: [], sources: [], cleanup: { errors: [] },
};
let phase = 'preflight', phaseFile, scratch, managed, server, sampler, proxy, browser, api;
let serverLog, resourceLog, proxyLog, browserLog, resourceErrorLog;
let activeContext, activePage, serverExit, samplerExit, interrupted = null;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  interrupted = signal;
  result.errors.push({ phase, channel: 'interruption', message: signal });
  // Closing just this page wakes UI waits; all owned teardown remains serialized in finally.
  void activePage?.close().catch(error => result.errors.push({ phase, channel: 'interrupt-page-close', message: error.message }));
});
let syntheticPng, browse, card, exportProgress, downloadExport, inspectArtifact, discardViaUI;
const ownedJobs = new Set(), requestIds = new Set(), ownedImages = new Map();
const started = now();
const save = () => fs.writeFileSync(path.join(out, 'batch-export.json'), JSON.stringify(result, null, 2) + '\n');
function setPhase(name) {
  if (!name.startsWith('cleanup') && interrupted) throw Error(`Interrupted by ${interrupted}`);
  if (!name.startsWith('cleanup') && now() - started > result.parameters.overallPhaseAdmissionBudgetMs) throw Error('Finite phase-admission budget exhausted');
  phase = name;
  result.phases.push({ phase, ms: now() });
  if (phaseFile) fs.writeFileSync(phaseFile, phase);
}
const append = (fd, event) => { if (fd !== undefined) fs.writeSync(fd, JSON.stringify(event) + '\n'); };
function identity() {
  const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'backend', 'frontend/src', 'frontend/package.json', 'frontend/package-lock.json', 'e2e/export-ui.js', 'e2e/reuse-helpers.js', 'docs/BATCH-EXPORT-CONTRACT.md', 'docs/audits/batch_export_events.mjs'], { cwd: root }).toString().split('\0').filter(Boolean))].sort();
  const sourceHashes = Object.fromEntries(files.map(name => [name, sha(path.join(root, name))]));
  const bundles = {};
  const walk = directory => {
    for (const e of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const filename = path.join(directory, e.name);
      if (e.isDirectory()) walk(filename);
      else if (e.isFile()) bundles[path.relative(root, filename)] = sha(filename);
    }
  };
  walk(path.join(root, 'frontend/dist'));
  return { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    gitStatus: execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }),
    sourceHashes, sourceManifestSha256: hashBytes(JSON.stringify(sourceHashes)), bundleHashes: bundles,
    bundleManifestSha256: hashBytes(JSON.stringify(bundles)), harnessSha256: sha(fileURLToPath(import.meta.url)) };
}
// Node's TCP server uses SO_REUSEADDR. TIME_WAIT is not a live listener.
async function assertPortFree() {
  await new Promise((resolve, reject) => {
    const probe = net.createServer(); probe.once('error', reject);
    probe.listen({ host: '127.0.0.1', port: 8000, exclusive: true }, () => probe.close(error => error ? reject(error) : resolve()));
  });
}
function ownedListener() {
  // Detect a competing process that won the bind race after preflight, before sending HTTP.
  const entries = [];
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    for (const line of fs.readFileSync(table, 'utf8').trim().split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] === '0A' && Number.parseInt(fields[1].split(':')[1], 16) === 8000) entries.push({ table, local: fields[1], inode: fields[9] });
    }
  }
  const sockets = new Set();
  try {
    for (const name of fs.readdirSync(`/proc/${server.pid}/fd`)) {
      try { sockets.add(fs.readlinkSync(`/proc/${server.pid}/fd/${name}`)); } catch { /* fd closed between observations */ }
    }
  } catch { return false; }
  if (entries.some(entry => !sockets.has(`socket:[${entry.inode}]`))) throw Error(`Port 8000 listener is not the owned service: ${JSON.stringify(entries)}`);
  if (!entries.length) return false;
  expect(entries.every(entry => entry.local === '0100007F:1F40')).toBe(true);
  result.ownedListener = { pid: server.pid, entries }; return true;
}
function kind(method, pathname) {
  if (/\/api\/export\/jobs\/[^/]+\/(archive|files\/[^/]+)$/.test(pathname) && method === 'GET') return 'download';
  if (pathname === '/api/export/jobs' && method === 'POST') return 'prepare-post';
  if (/\/api\/export\/(jobs|requests)\/[^/]+$/.test(pathname) && method === 'GET') return 'poll';
  if (pathname.endsWith('/cancel')) return 'cancel';
  if (method === 'DELETE' && pathname.startsWith('/api/export/jobs/')) return 'discard';
  if (pathname.endsWith('/archive') && method === 'POST') return 'archive-retry';
  if (/\/api\/images\/[^/]+$/.test(pathname) && method === 'GET') return 'metadata-capture-or-readback';
  return 'other';
}
function observeJob(body, row) {
  const job = body?.job ?? body;
  if (job?.id && job?.client_request_id && Array.isArray(job.items)) {
    ownedJobs.add(job.id); row.jobId = job.id; row.jobStatus = job.status; row.archiveStatus = job.archive?.status;
    if (terminal(job)) row.observedTerminalMs = now();
  }
}
async function startProxy() {
  let inflight = 0; const byKind = {};
  proxy = http.createServer((incoming, outgoing) => {
    let target;
    try { target = new URL(incoming.url, origin); } catch { outgoing.destroy(); return; }
    if (target.origin !== origin) { result.errors.push({ phase, channel: 'proxy', message: `Refused non-owned origin ${target.origin}` }); outgoing.destroy(); return; }
    const category = kind(incoming.method, target.pathname);
    inflight++; byKind[category] = (byKind[category] || 0) + 1;
    const row = { id: result.transportRequests.length + 1, channel: 'wire-proxy', phase, kind: category,
      method: incoming.method, url: target.href, path: target.pathname, startMs: now(),
      requestHeaders: incoming.headers, requestRawHeaders: incoming.rawHeaders,
      inFlightAtStart: inflight, categoryInFlightAtStart: byKind[category], requestBytes: 0, responseBytes: 0 };
    result.transportRequests.push(row); append(proxyLog, { event: 'request', ...row });
    let requestHash = crypto.createHash('sha256'), responseHash = crypto.createHash('sha256');
    const requestChunks = [], responseChunks = [];
    const jsonRequest = (incoming.headers['content-type'] || '').includes('json');
    let finished = false;
    const done = error => {
      if (finished) return; finished = true;
      row.endMs = now(); row.endPhase = phase; row.durationMs = row.endMs - row.startMs;
      row.error = error || null; row.inFlightAtEnd = --inflight; byKind[category]--;
      row.responseSha256 = responseHash.digest('hex');
      if (error) result.errors.push({ phase: row.phase, channel: 'wire-proxy', requestId: row.id, error });
      append(proxyLog, { event: 'complete', ...row });
    };
    const upstream = http.request(target, { method: incoming.method, headers: { ...incoming.headers, host: target.host }, timeout: 240000 }, response => {
      row.status = response.statusCode; row.responseHeaders = response.headers; row.responseRawHeaders = response.rawHeaders;
      row.headersMs = now(); row.timeToHeadersMs = row.headersMs - row.startMs;
      append(proxyLog, { event: 'headers', id: row.id, status: row.status, phase, ms: row.headersMs, headers: row.responseHeaders });
      outgoing.writeHead(response.statusCode, response.headers);
      const jsonResponse = (response.headers['content-type'] || '').includes('json');
      response.on('data', chunk => {
        row.responseBytes += chunk.length; responseHash.update(chunk);
        if (jsonResponse && row.responseBytes <= 2 * 1024 * 1024) responseChunks.push(chunk);
      });
      response.on('end', () => {
        row.upstreamEndMs = now(); row.upstreamDurationMs = row.upstreamEndMs - row.startMs;
        if (jsonResponse && row.responseBytes <= 2 * 1024 * 1024) {
          row.responseText = Buffer.concat(responseChunks).toString();
          try { observeJob(JSON.parse(row.responseText), row); } catch { /* Retain raw text, never synthesize a response. */ }
        }
      });
      response.on('error', error => { done(`upstream-response: ${error.message}`); outgoing.destroy(); });
      response.pipe(outgoing);
    });
    incoming.on('data', chunk => {
      row.requestBytes += chunk.length; requestHash.update(chunk);
      if (jsonRequest && row.requestBytes <= 2 * 1024 * 1024) requestChunks.push(chunk);
    });
    incoming.on('end', () => {
      row.requestSha256 = requestHash.digest('hex');
      if (jsonRequest && row.requestBytes <= 2 * 1024 * 1024) {
        row.requestText = Buffer.concat(requestChunks).toString();
        try { const body = JSON.parse(row.requestText); if (category === 'prepare-post' && body.client_request_id) requestIds.add(body.client_request_id); } catch { /* raw trace retained */ }
      }
      append(proxyLog, { event: 'request-body', id: row.id, bytes: row.requestBytes, sha256: row.requestSha256, text: row.requestText });
    });
    incoming.on('aborted', () => { upstream.destroy(); done('incoming aborted'); });
    upstream.on('timeout', () => upstream.destroy(Error('240s proxy timeout')));
    upstream.on('error', error => { done(`upstream-request: ${error.message}`); outgoing.destroy(); });
    outgoing.on('finish', () => done());
    outgoing.on('close', () => { if (!outgoing.writableFinished) { upstream.destroy(); done('outgoing closed before finish'); } });
    incoming.pipe(upstream);
  });
  // Playwright's API context tunnels even plain HTTP through CONNECT. Re-enter
  // this same HTTP observer for the owned plaintext origin; never open a general
  // tunnel or bypass the request/body/response accounting above.
  proxy.on('connect', (request, socket, head) => {
    if (request.url !== new URL(origin).host) { socket.destroy(); return; }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) socket.unshift(head);
    proxy.emit('connection', socket);
  });
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });
  result.proxy = { url: `http://127.0.0.1:${proxy.address().port}`, forwardsOnly: origin, noResponseSubstitution: true };
}
const samplerProgram = String.raw`
import os,sys,json,time,signal
pid=int(sys.argv[1]); storage=sys.argv[2]; phase_file=sys.argv[3]
alive=True
page_size=os.sysconf('SC_PAGE_SIZE')
def stop(*_):
 global alive
 alive=False
signal.signal(signal.SIGTERM,stop)
last_disk=-1; disk=None
while alive:
 start=time.monotonic(); errors=[]; disk_snapshot=None
 try:
  with open(phase_file) as f: phase=f.read()
 except OSError: phase='unknown'
 parents={}
 for name in os.listdir('/proc'):
  if not name.isdigit(): continue
  try:
   with open('/proc/'+name+'/stat') as f: stat=f.read().rsplit(')',1)[1].split()
   parents[int(name)]=int(stat[1])
  except (OSError,ValueError,IndexError): pass
 scope={pid}
 for _ in range(16):
  children={p for p,pp in parents.items() if pp in scope}
  if children.issubset(scope): break
  scope.update(children)
 processes=[]
 for p in sorted(scope):
  try:
   with open('/proc/'+str(p)+'/statm') as f: rss=int(f.read().split()[1])*page_size
   with open('/proc/'+str(p)+'/comm') as f: name=f.read().strip()
   processes.append({'pid':p,'name':name,'rssBytes':rss,'isServer':p==pid})
  except (OSError,ValueError,IndexError) as e: errors.append(str(e))
 if start-last_disk>=.25:
  files=[]
  for directory,dirs,names in os.walk(storage,followlinks=False):
   dirs.sort()
   for name in sorted(names):
    p=os.path.join(directory,name)
    try:
     s=os.lstat(p); files.append({'path':os.path.relpath(p,storage),'bytes':s.st_size,'allocatedBytes':s.st_blocks*512})
    except OSError as e: errors.append(str(e))
  disk={'sampleMonotonicMs':start*1000,'files':files,'totalBytes':sum(f['bytes'] for f in files),'allocatedBytes':sum(f['allocatedBytes'] for f in files),'spoolBytes':sum(f['bytes'] for f in files if f['path'].startswith('.exports/'))}
  last_disk=start; disk_snapshot=disk
 print(json.dumps({'wallMs':time.time()*1000,'monotonicMs':start*1000,'phase':phase,'processes':processes,'serverRssBytes':sum(p['rssBytes'] for p in processes if p['isServer']),'treeRssBytes':sum(p['rssBytes'] for p in processes),'disk':disk_snapshot,'observerErrors':errors,'sampleWorkMs':(time.monotonic()-start)*1000}),flush=True)
 time.sleep(max(0,.05-(time.monotonic()-start)))
`;
function traceBrowser(page) {
  let active = 0; const byKind = {}, pending = new Map();
  page.on('request', req => {
    const pathname = new URL(req.url()).pathname, category = kind(req.method(), pathname);
    const row = { id: result.browserRequests.length + 1, channel: 'browser-events', phase, kind: category,
      method: req.method(), url: req.url(), path: pathname, startMs: now(), body: req.postData(),
      inFlightAtStart: ++active, categoryInFlightAtStart: byKind[category] = (byKind[category] || 0) + 1 };
    result.browserRequests.push(row); pending.set(req, row); append(browserLog, { event: 'request', ...row });
  });
  page.on('response', response => { const row = pending.get(response.request()); if (row) row.status = response.status(); });
  const finish = (req, error) => {
    const row = pending.get(req); if (!row || row.endMs !== undefined) return;
    row.endMs = now(); row.endPhase = phase; row.durationMs = row.endMs - row.startMs;
    row.error = error || null; row.inFlightAtEnd = --active; byKind[row.kind]--;
    append(browserLog, { event: 'complete', ...row });
    if (error) result.errors.push({ phase: row.phase, channel: 'browser-request', requestId: row.id, error });
  };
  page.on('requestfinished', req => finish(req)); page.on('requestfailed', req => finish(req, req.failure()));
  page.on('pageerror', error => result.errors.push({ phase, channel: 'pageerror', message: error.message, stack: error.stack }));
  page.on('console', msg => { if (['error', 'warning'].includes(msg.type())) result.errors.push({ phase, channel: `console-${msg.type()}`, message: msg.text(), location: msg.location() }); });
}
async function newPage(viewport) {
  if (activeContext) throw Error('Flow overlap: previous browser context not closed');
  activeContext = await browser.newContext({ baseURL: origin, viewport, deviceScaleFactor: 1, acceptDownloads: true,
    proxy: { server: result.proxy.url, bypass: '<-loopback>' } });
  await activeContext.addInitScript(() => {
    // Do NOT clear export tracking or settings between ordinary flows/reloads.
    if (location.protocol === 'http:' && !localStorage.getItem('raw-studio.library-view')) localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library' }));
  });
  activePage = await activeContext.newPage(); activePage.setDefaultTimeout(6000); activePage.setDefaultNavigationTimeout(30000);
  traceBrowser(activePage); return activePage;
}
async function closePage() {
  if (activeContext) setPhase(`cleanup:context-close:${phase}`);
  if (activeContext) await activeContext.close();
  activeContext = null; activePage = null;
}
async function geometry(page, label, screenshot = true) {
  const observation = await page.evaluate(() => {
    const rect = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
    const element = e => {
      if (!e) return null;
      const r = rect(e), s = getComputedStyle(e), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { tag: e.tagName, text: (e.getAttribute('aria-label') || e.labels?.[0]?.textContent || (e.tagName === 'BODY' ? '' : e.textContent) || '').trim().slice(0, 160), rect: r,
        inViewport: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        hit: !!hit && (hit === e || e.contains(hit)), disabled: !!e.disabled, scrollTop: e.scrollTop,
        scrollHeight: e.scrollHeight, clientHeight: e.clientHeight, overflowY: s.overflowY, outline: s.outline, focusVisible: e.matches(':focus-visible') };
    };
    const dialog = document.querySelector('dialog[open]');
    return { viewport: { width: innerWidth, height: innerHeight }, scrollX, scrollY, documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight, documentFocus: document.hasFocus(), active: element(document.activeElement),
      dialog: element(dialog), modal: !!dialog?.matches(':modal'),
      heading: element(dialog?.querySelector('h1,h2,h3')), body: element(dialog?.querySelector('.export-body')),
      list: element(dialog?.querySelector('.export-targets')), firstTarget: element(dialog?.querySelector('li')), lastTarget: element(dialog?.querySelector('li:last-child')),
      controls: [...(dialog || document).querySelectorAll('button,a,input,select')].filter(e => e.getClientRects().length).map(element) };
  });
  result.geometries.push({ phase, label, ms: now(), ...observation });
  if (result.parameters.screenshot && screenshot) await page.screenshot({ path: path.join(out, `${String(result.geometries.length).padStart(3, '0')}-${label.replace(/[^a-z0-9-]/gi, '-')}.png`) });
  return observation;
}
async function keyboard(page, label, tabs = 4) {
  const dialog = page.locator('dialog[open]');
  await dialog.evaluate(e => {
    window.auditFocusEvents = [];
    window.auditFocusListener = event => window.auditFocusEvents.push({ tag: event.target.tagName, inside: e.contains(event.target), label: event.target.getAttribute('aria-label') || event.target.textContent?.slice(0, 60) });
    document.addEventListener('focusin', window.auditFocusListener, true);
  });
  const sequence = [];
  for (let i = 0; i < tabs; i++) {
    await page.keyboard.press('Tab');
    sequence.push(await dialog.evaluate(e => ({ tag: document.activeElement.tagName, inside: e.contains(document.activeElement), documentFocus: document.hasFocus(), modal: e.matches(':modal'), focusVisible: document.activeElement.matches(':focus-visible'), label: document.activeElement.getAttribute('aria-label') || document.activeElement.labels?.[0]?.textContent || (document.activeElement.tagName === 'BODY' ? null : document.activeElement.textContent) })));
  }
  if (!sequence.at(-1).inside) {
    await page.keyboard.press('Tab');
    sequence.push(await dialog.evaluate(e => ({ tag: document.activeElement.tagName, inside: e.contains(document.activeElement), documentFocus: document.hasFocus(), modal: e.matches(':modal') })));
  }
  const events = await page.evaluate(() => { document.removeEventListener('focusin', window.auditFocusListener, true); return window.auditFocusEvents; });
  result.keyboard.push({ phase, label, sequence, events });
  expect(events.filter(e => !e.inside)).toEqual([]);
  for (const [i, state] of sequence.entries()) {
    expect(state.modal).toBe(true);
    if (!state.inside) { expect(state).toMatchObject({ tag: 'BODY', documentFocus: false }); expect(sequence[i + 1]?.inside).toBe(true); }
  }
}
async function upload(name, bytes, fixture, mimeType = 'image/png') {
  const wireBefore = result.transportRequests.length;
  const sourceHash = hashBytes(bytes), response = await api.post('/api/images', { multipart: { file: { name, mimeType, buffer: bytes } }, timeout: 120000 });
  let row;
  try { row = await response.json(); if (row.id) ownedImages.set(row.id, { row, sourceHash, fixture }); } catch { /* Assert actual status below. */ }
  expect(response.status()).toBe(201); expect(row.id).toBeTruthy();
  const wire = result.transportRequests.slice(wireBefore).filter(r => r.method === 'POST' && r.path === '/api/images');
  expect(wire, 'API-context traffic must traverse the same recording proxy').toHaveLength(1);
  expect(wire[0].status).toBe(201); expect(wire[0].requestBytes).toBeGreaterThan(bytes.length);
  expect(sha(path.join(managed, row.id, 'original'))).toBe(sourceHash);
  result.sources.push({ id: row.id, filename: row.filename, sourceHash, sourceBytes: bytes.length, fixture, width: row.width, height: row.height, adjustmentsBefore: row.adjustments });
  return row;
}
async function select(page, prefix, rows, navigate = true) {
  await browse(page, prefix, navigate);
  if (await button(page, 'Clear selection').isEnabled()) await button(page, 'Clear selection').click();
  if (rows.length === 1) await card(page, rows[0]).click();
  else await button(page, 'Select all results').click();
  await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText(`${rows.length} selected`);
  // The 200-row layout fixture spans catalog pages; selection is not mounted-card count.
  if (rows.length <= 2) await expect(page.locator('.library-card[aria-pressed="true"]')).toHaveCount(rows.length);
}
async function openForm(page, rows, label, measure = true) {
  const start = now(); await button(page, 'Export').click();
  const dialog = dialogFor(page); await expect(dialog).toBeVisible({ timeout: 60000 });
  await expect(dialog.getByRole('listitem')).toHaveCount(rows.length);
  await expect(button(dialog, 'Prepare export')).toBeEnabled();
  const elapsed = now() - start;
  if (measure) result.samples.push({ phase, flow: 'capture-form-ready', label, targetCount: rows.length, ms: elapsed });
  // BEFORE any field selection/focus/click that could auto-scroll the dialog.
  const g = await geometry(page, `${label}-form-initial`);
  expect(g.active.text).toBe('Cancel');
  const cancel = g.controls.find(e => e.text === 'Cancel');
  expect(cancel?.hit).toBe(true); expect(cancel?.inViewport).toBe(true);
  expect(g.list.scrollTop).toBe(0);
  expect(g.documentWidth).toBeLessThanOrEqual(g.viewport.width);
  for (const row of rows) await expect(dialog.getByRole('listitem').filter({ hasText: row.filename })).toContainText(row.filename);
  return dialog;
}
async function configure(dialog, variant) {
  const combo = name => dialog.getByRole('combobox', { name, exact: true });
  await combo('Output preset').selectOption(variant === 'web' ? 'web-jpeg' : 'full-png');
  await combo('Edits to export').selectOption('current');
  if (['long', 'canon', 'cancel'].includes(variant)) {
    await combo('Resize').selectOption('long_edge');
    await dialog.getByRole('spinbutton', { name: 'Long edge', exact: true }).fill(String(variant === 'long' ? 100 : variant === 'canon' ? 256 : 128));
    if (variant !== 'long') { await combo('File format').selectOption('jpeg'); await dialog.getByRole('spinbutton', { name: 'JPEG quality', exact: true }).fill('85'); }
  } else if (variant === 'fit') {
    await combo('Resize').selectOption('fit_box');
    await dialog.getByRole('spinbutton', { name: 'Maximum width', exact: true }).fill('90');
    await dialog.getByRole('spinbutton', { name: 'Maximum height', exact: true }).fill('60');
  }
  if (variant === 'web') {
    await expect(combo('File format')).toHaveValue('jpeg'); await expect(combo('Resize')).toHaveValue('long_edge');
    await expect(dialog.getByRole('spinbutton', { name: 'Long edge', exact: true })).toHaveValue('2048');
  }
}
async function startExport(page, dialog, rows, label) {
  const start = now();
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/api/export/jobs' && r.request().method() === 'POST', { timeout: 120000 });
  await button(dialog, 'Prepare export').click(); const response = await pending;
  const body = response.request().postDataJSON(), job = await response.json();
  requestIds.add(body.client_request_id); if (job.id) ownedJobs.add(job.id);
  expect(response.status()).toBe(202);
  expect(job.client_request_id).toBe(body.client_request_id); expect(job.settings).toEqual(body.settings);
  expect(body.items.map(i => i.image_id)).toEqual(rows.map(r => r.id));
  expect(job.items.map(i => i.image_id)).toEqual(rows.map(r => r.id));
  await expect(exportProgress(page)).toBeVisible();
  result.observations.push({ phase, label, kind: 'admission', prepareStartMs: start, acceptanceMs: now() - start, body, job });
  return { start, job, body };
}
async function status(id) {
  const response = await api.get(`/api/export/jobs/${id}`, { timeout: 5000 });
  expect(response.status()).toBe(200); return response.json();
}
async function waitTerminal(id) {
  const deadline = now() + 180000;
  do { const job = await status(id); if (terminal(job)) return job; await sleep(250); } while (now() < deadline);
  throw Error(`Native terminal timeout for owned job ${id}`);
}
async function ready(page, admitted, label, expectedStatus = 'succeeded') {
  // The browser's own real status polls determine visible readiness. No parallel audit poller here.
  const name = admitted.job.items.length === 1 ? 'Download image' : 'Download ZIP';
  await expect(exportProgress(page).getByRole('link', { name, exact: true })).toBeVisible({ timeout: 180000 });
  await expect(exportProgress(page)).toContainText(expectedStatus === 'partial' ? 'Export partially prepared' : 'Export prepared', { timeout: 180000 });
  const ms = now() - admitted.start;
  result.samples.push({ phase, flow: 'prepare-terminal-and-link-ready', label, jobId: admitted.job.id, targetCount: admitted.job.items.length, ms });
  const complete = await status(admitted.job.id); expect(complete.status).toBe(expectedStatus); expect(terminal(complete)).toBe(true);
  result.observations.push({ phase, label, kind: 'terminal', job: complete });
  return complete;
}
function dimensions(row, resize) {
  // Fixture frames are neutral; this checks half-up/shrink-only, not arbitrary-frame parity.
  const scale = resize.mode === 'original' ? 1 : resize.mode === 'long_edge'
    ? Math.min(1, resize.long_edge / Math.max(row.width, row.height))
    : Math.min(1, resize.width / row.width, resize.height / row.height);
  return [Math.max(1, Math.floor(row.width * scale + .5)), Math.max(1, Math.floor(row.height * scale + .5))];
}
async function deliver(page, job, rows, label, linkName) {
  const name = linkName || (job.items.length === 1 ? 'Download image' : 'Download ZIP');
  const link = exportProgress(page).getByRole('link', { name, exact: true });
  await expect(link).toBeVisible();
  const href = new URL(await link.getAttribute('href'), origin).href;
  const wireBefore = result.transportRequests.length, start = now();
  const download = await downloadExport(page, name); // Reuse native attachment helper, not API/Blob replacement.
  const completed = now(), temporary = await download.path();
  const bytes = fs.statSync(temporary).size;
  const filename = `${String(result.samples.length).padStart(3, '0')}-${label.replace(/[^a-z0-9-]/gi, '-')}-${path.basename(download.suggestedFilename())}`;
  await download.saveAs(path.join(out, filename));
  expect(fs.statSync(path.join(out, filename)).size).toBe(bytes);
  expect(download.url()).toBe(href);
  const wire = result.transportRequests.slice(wireBefore).filter(row => row.url === href && row.kind === 'download');
  expect(wire.length, 'Native download must traverse the recording proxy').toBeGreaterThan(0);
  expect(wire.some(row => row.status === 200 && row.responseBytes === bytes && !row.error)).toBe(true);
  const artifact = await inspectArtifact(download); // Genuine downloaded PNG/JPEG/ZIP decoded by Pillow.
  const successful = job.items.filter(i => i.status === 'succeeded');
  const selectedItems = name === 'Download ZIP' || job.items.length === 1 ? successful : successful.filter(i => name === `Download ${i.output_name}`);
  const images = artifact.images ?? { [selectedItems[0].output_name]: artifact };
  expect(Object.keys(images)).toEqual(selectedItems.map(i => i.output_name));
  for (const item of selectedItems) {
    const image = images[item.output_name], row = rows.find(r => r.id === item.image_id);
    expect(image.size).toEqual([item.width, item.height]); expect(image.size).toEqual(dimensions(row, job.settings.resize));
    expect(image.profile).toBe(true); expect(image.exif).toBe(false);
    const fixture = ownedImages.get(row.id)?.fixture;
    if (fixture?.rgb) {
      if (job.settings.format === 'png') {
        expect(image.pixel).toEqual(fixture.rgb);
        // Byte-exact full decoded pixel array, not just a corner or encoded-file hash.
        const expectedPixels = Buffer.alloc(image.size[0] * image.size[1] * 3);
        for (let offset = 0; offset < expectedPixels.length; offset += 3) {
          expectedPixels[offset] = fixture.rgb[0]; expectedPixels[offset + 1] = fixture.rgb[1]; expectedPixels[offset + 2] = fixture.rgb[2];
        }
        expect(image.pixels_sha256).toBe(hashBytes(expectedPixels));
      } else for (let c = 0; c < 3; c++) expect(Math.abs(image.pixel[c] - fixture.rgb[c])).toBeLessThanOrEqual(3);
    }
  }
  if (artifact.manifest) {
    expect(artifact.manifest.items.map(i => i.image_id)).toEqual(job.items.map(i => i.image_id));
    for (const item of job.items) expect(artifact.manifest.items.find(i => i.image_id === item.image_id)).toMatchObject({ output_name: item.output_name, status: item.status });
    expect(artifact.compression.every(c => c === 0)).toBe(true);
    expect(JSON.stringify(artifact.manifest)).not.toMatch(/\/root\/|Traceback|GPS|source_path/);
  }
  result.samples.push({ phase, flow: 'direct-download-complete', label, jobId: job.id, link: name, ms: completed - start, bytes,
    filename, downloadFailure: await download.failure(), downloadUrl: download.url(), sha256: sha(path.join(out, filename)), wireRequestIds: wire.map(r => r.id), artifact });
  save(); return artifact;
}
async function retainedRule(page, job, label) {
  const posts = result.transportRequests.filter(r => r.kind === 'prepare-post').length;
  const deletes = result.transportRequests.filter(r => r.kind === 'discard').length;
  const captures = result.transportRequests.filter(r => r.kind === 'metadata-capture-or-readback').length;
  await button(exportProgress(page), 'Hide progress').click();
  await button(page, 'Export').click();
  await expect(exportProgress(page)).toBeVisible(); await expect(dialogFor(page)).not.toBeVisible();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('raw-studio.export-job')))).toEqual({ requestId: job.client_request_id, jobId: job.id });
  await button(exportProgress(page), 'Discard prepared files').click();
  const confirmation = page.getByRole('dialog', { name: 'Discard prepared files?', exact: true });
  await expect(confirmation).toBeVisible();
  await geometry(page, `${label}-named-discard-before-autoscroll`);
  const list = confirmation.getByRole('list', { name: 'Files to discard', exact: true });
  await expect(list.getByRole('listitem')).toHaveCount(job.items.length);
  for (const item of job.items) { await expect(list).toContainText(item.filename); await expect(list).toContainText(item.output_name); }
  await button(confirmation, 'Cancel').click(); await expect(exportProgress(page)).toBeVisible();
  expect((await status(job.id)).items).toEqual(job.items);
  expect(result.transportRequests.filter(r => r.kind === 'prepare-post').length).toBe(posts);
  expect(result.transportRequests.filter(r => r.kind === 'discard').length).toBe(deletes);
  expect(result.transportRequests.filter(r => r.kind === 'metadata-capture-or-readback').length).toBe(captures);
  const linkName = job.items.length === 1 ? 'Download image' : 'Download ZIP';
  const resource = job.items.length === 1 ? job.items[0].download_url : job.archive.url;
  await expect(exportProgress(page).getByRole('link', { name: linkName, exact: true })).toHaveAttribute('href', resource);
  result.observations.push({ phase, label, kind: 'one-current-result', jobId: job.id, newPostCount: 0, newCaptureCount: 0, deleteCountAfterCancelledConfirmation: 0 });
}
async function discard(page, job, label) {
  setPhase(`${label}:named-discard`); const start = now();
  await discardViaUI(page, job); // Normal next-job sequencing ALWAYS goes through named UI confirmation.
  result.samples.push({ phase, flow: 'named-discard-complete', label, jobId: job.id, ms: now() - start });
  expect((await api.get(`/api/export/jobs/${job.id}`)).status()).toBe(404);
  expect((await api.get(`/api/export/requests/${job.client_request_id}`)).status()).toBe(404);
  ownedJobs.delete(job.id); requestIds.delete(job.client_request_id);
  save();
}
async function runExport(page, rows, label, variant, lifecycle = false) {
  setPhase(`${label}:capture`); const dialog = await openForm(page, rows, label);
  setPhase(`${label}:settings`); await configure(dialog, variant);
  const displayed = await dialog.getByRole('listitem').allTextContents();
  setPhase(`${label}:prepare-ready`); const admitted = await startExport(page, dialog, rows, label);
  const complete = await ready(page, admitted, label);
  for (const item of complete.items) expect(displayed.some(text => text.includes(item.output_name) && text.includes(`${item.width} × ${item.height} px`))).toBe(true);
  const savedSettings = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey);
  expect(savedSettings).toEqual({ version: 1, settings: admitted.body.settings });
  result.observations.push({ phase, label, kind: 'remembered-settings', savedSettings, displayed });
  await geometry(page, `${label}-terminal-before-autoscroll`);
  setPhase(`${label}:download`); await deliver(page, complete, rows, label);
  if (lifecycle) {
    setPhase(`${label}:retained-result`); await retainedRule(page, complete, label);
    const posts = result.transportRequests.filter(r => r.kind === 'prepare-post').length;
    await page.reload(); await expect(exportProgress(page)).toBeVisible({ timeout: 30000 });
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey)).toEqual(savedSettings);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('raw-studio.export-job')))).toEqual({ requestId: complete.client_request_id, jobId: complete.id });
    expect(result.transportRequests.filter(r => r.kind === 'prepare-post').length).toBe(posts);
  }
  await discard(page, complete, label); return complete;
}
async function retireImage(id, reason = 'cleanup') {
  const entry = ownedImages.get(id); if (!entry) return;
  const filename = path.join(managed, id, 'original');
  expect(sha(filename)).toBe(entry.sourceHash);
  const before = await api.get(`/api/images/${id}`); expect(before.status()).toBe(200);
  expect((await before.json()).adjustments).toEqual(entry.row.adjustments);
  result.observations.push({ phase, kind: 'original-and-saved-edits-preserved', id, sha256: entry.sourceHash, reason });
  expect((await api.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
  expect((await api.get(`/api/images/${id}`)).status()).toBe(404);
  expect(fs.existsSync(path.join(managed, id))).toBe(false); ownedImages.delete(id);
}
async function syntheticFlows() {
  for (const viewport of viewports) {
    const prefix = `batch-audit-${viewport.width}`, rows = [];
    setPhase(`${viewport.width}:synthetic-setup`);
    for (const [i, fixture] of result.parameters.synthetic.entries()) rows.push(await upload(`${prefix}-${i}.png`, syntheticPng(fixture.width, fixture.height, fixture.rgb), { type: 'synthetic-solid', ...fixture }));
    const page = await newPage(viewport);
    for (let repetition = 0; repetition < 3; repetition++) {
      setPhase(`${viewport.width}:single:${repetition}:selection`); await select(page, prefix, [rows[0]], repetition === 0);
      await runExport(page, [rows[0]], `${viewport.width}-single-original-png-r${repetition}`, 'original', repetition === 0);
      setPhase(`${viewport.width}:pair:${repetition}:selection`); await select(page, prefix, rows, false);
      await runExport(page, rows, `${viewport.width}-pair-long100-png-r${repetition}`, 'long', repetition === 0);
    }
    for (const variant of ['fit', 'web']) {
      setPhase(`${viewport.width}:${variant}:selection`); await select(page, prefix, rows, false);
      await runExport(page, rows, `${viewport.width}-pair-${variant}-supplemental`, variant, true);
      // Verify visible remembered fields after reload and explicit disposition, without openExport resetting them.
      await select(page, prefix, rows, false); const form = await openForm(page, rows, `${viewport.width}-${variant}-remembered`, false);
      await expect(form.getByRole('combobox', { name: 'Resize', exact: true })).toHaveValue(variant === 'fit' ? 'fit_box' : 'long_edge');
      if (variant === 'fit') {
        await expect(form.getByRole('spinbutton', { name: 'Maximum width', exact: true })).toHaveValue('90');
        await expect(form.getByRole('spinbutton', { name: 'Maximum height', exact: true })).toHaveValue('60');
      } else await expect(form.getByRole('combobox', { name: 'Output preset', exact: true })).toHaveValue('web-jpeg');
      await keyboard(page, `${viewport.width}-${variant}-form`, 4); await page.keyboard.press('Escape'); await expect(form).not.toBeVisible();
    }
    await closePage(); setPhase(`${viewport.width}:synthetic-cleanup`);
    for (const row of rows) await retireImage(row.id);
    save();
  }
}
async function partialFlow() {
  setPhase('partial:fixture-setup'); const prefix = 'batch-audit-partial';
  const fixture = { type: 'synthetic-solid', width: 91, height: 63, rgb: [90, 115, 145] };
  const rows = [];
  for (let i = 0; i < 2; i++) rows.push(await upload(`${prefix}-${i}.png`, syntheticPng(91, 63, fixture.rgb), fixture));
  const page = await newPage(viewports[2]); await select(page, prefix, rows);
  setPhase('partial:capture'); const form = await openForm(page, rows, 'partial'); await configure(form, 'original');
  // A real deletion AFTER capture, not fake metadata/status/image data.
  setPhase('partial:missing-target'); await retireImage(rows[0].id, 'intentional deletion after authoritative capture');
  setPhase('partial:prepare-ready'); const admitted = await startExport(page, form, rows, 'partial');
  const job = await ready(page, admitted, 'partial', 'partial');
  expect(job.counts).toMatchObject({ total: 2, completed: 2, succeeded: 1, failed: 1 });
  expect(job.items[0]).toMatchObject({ status: 'failed', download_url: null }); expect(job.items[0].error).toBeTruthy();
  setPhase('partial:download'); await deliver(page, job, rows, 'partial'); await geometry(page, 'partial-terminal');
  await retainedRule(page, job, 'partial'); await discard(page, job, 'partial'); await closePage();
  setPhase('partial:cleanup'); await retireImage(rows[1].id);
}
async function canonFlows() {
  setPhase('canon:fixture-setup'); const bytes = fs.readFileSync(source), rows = [], prefix = 'batch-audit-canon';
  result.canonSourceBefore = { path: source, bytes: bytes.length, sha256: hashBytes(bytes) };
  for (let i = 0; i < 2; i++) rows.push(await upload(`${prefix}-${i}.CR2`, bytes, { type: 'actual-Canon-CR2', sameSceneCopy: i }, 'application/octet-stream'));
  let page = await newPage(viewports[0]); await select(page, prefix, rows);
  await runExport(page, rows, 'canon-pair-long256-jpeg', 'canon', true); await closePage();
  for (const viewport of viewports) {
    setPhase(`canon-cancel-${viewport.width}:selection`); page = await newPage(viewport); await select(page, prefix, rows);
    const label = `canon-cancel-${viewport.width}`;
    setPhase(`${label}:capture`); const form = await openForm(page, rows, label); await configure(form, 'cancel');
    setPhase(`${label}:prepare`); const admitted = await startExport(page, form, rows, label);
    let active;
    const renderingDeadline = now() + 15000;
    do {
      active = await status(admitted.job.id);
      if (terminal(active)) throw Error(`Cancellation coverage race: ${admitted.job.id} finished before a real Rendering status was observed`);
      if (active.status === 'running' && active.stage === 'Rendering' && active.current_item_id) break;
      await sleep(100);
    } while (now() < renderingDeadline);
    expect(active.status).toBe('running'); expect(active.stage).toBe('Rendering'); expect(active.current_item_id).toBeTruthy();
    // Real worker Rendering status is evidence of dispatched work, not proof of a decoder instruction boundary.
    // No pre-dispatch gate, fabricated active status or route mock.
    const posts = result.transportRequests.filter(r => r.kind === 'prepare-post').length;
    setPhase(`${label}:hide-reopen`);
    const initial = await geometry(page, `${label}-active-before-autoscroll`, false);
    const cancelControl = initial.controls.find(c => c.text === 'Cancel export'); expect(cancelControl?.hit).toBe(true); expect(cancelControl?.inViewport).toBe(true);
    const hideStart = now(); await button(exportProgress(page), 'Hide progress').click(); await expect(exportProgress(page)).not.toBeVisible();
    result.samples.push({ phase, flow: 'active-hide', label, ms: now() - hideStart });
    await expect(button(page, 'Import')).toBeDisabled();
    const reopenStart = now(); await button(page, 'Export progress').click(); await expect(exportProgress(page)).toBeVisible();
    result.samples.push({ phase, flow: 'active-reopen', label, ms: now() - reopenStart });
    await geometry(page, `${label}-reopened-before-autoscroll`, false);
    const beforeCancel = await status(admitted.job.id); expect(['queued', 'running']).toContain(beforeCancel.status);
    setPhase(`${label}:cancel`);
    const pending = page.waitForResponse(r => new URL(r.url()).pathname === `/api/export/jobs/${admitted.job.id}/cancel` && r.request().method() === 'POST', { timeout: 10000 });
    const cancelStart = now(); await button(exportProgress(page), 'Cancel export').click(); const response = await pending;
    const acknowledgment = await response.json(), acknowledgmentMs = now() - cancelStart;
    expect(response.status()).toBe(200); expect(acknowledgment.cancel_requested).toBe(true);
    const stillActive = !terminal(acknowledgment);
    if (stillActive) {
      await expect(exportProgress(page)).toContainText(/native operation may need to finish/i);
      await geometry(page, `${label}-native-wait`, false);
    }
    const complete = await waitTerminal(admitted.job.id);
    await expect(exportProgress(page)).toContainText('Export cancelled', { timeout: 10000 });
    expect(complete.status).toBe('cancelled'); expect(complete.counts.completed).toBe(2);
    expect(complete.items.map(i => i.image_id)).toEqual(rows.map(r => r.id));
    expect(complete.items.some(i => ['cancelled', 'skipped'].includes(i.status))).toBe(true);
    expect(result.transportRequests.filter(r => r.kind === 'prepare-post').length).toBe(posts);
    result.samples.push({ phase, flow: 'active-cancel-native-terminal', label, jobId: complete.id, acknowledgmentMs, ms: now() - cancelStart, acknowledgment, stillActiveAtAcknowledgment: stillActive, initialActive: active, beforeCancel, complete });
    await geometry(page, `${label}-terminal`);
    await discard(page, complete, label); await closePage();
  }
  setPhase('canon:cleanup'); for (const row of rows) await retireImage(row.id);
  result.canonSourceAfter = { path: source, bytes: fs.statSync(source).size, sha256: sha(source) };
  expect(result.canonSourceAfter).toEqual(result.canonSourceBefore); save();
}
async function layoutFlow() {
  setPhase('layout-only:real-tiny-fixture-setup'); const rows = [], prefix = 'batch-audit-layout';
  const fixture = { type: 'layout-only-real-tiny-PNG', width: 7, height: 3, rgb: [65, 90, 110] };
  const bytes = syntheticPng(7, 3, fixture.rgb);
  for (let i = 0; i < 200; i++) rows.push(await upload(`${prefix}-${String(i).padStart(3, '0')}.png`, bytes, fixture));
  for (const viewport of viewports) {
    const label = `layout-only-${viewport.width}`, page = await newPage(viewport);
    setPhase(`${label}:selection`); await select(page, prefix, rows);
    const before = result.transportRequests.filter(r => r.kind === 'prepare-post').length;
    setPhase(`${label}:capture-not-throughput`);
    const form = await openForm(page, rows, label, false);
    await expect(form.getByRole('listitem')).toHaveCount(200);
    const initial = await geometry(page, `${label}-initial-before-autoscroll`);
    expect(initial.dialog.rect.y).toBeGreaterThanOrEqual(0); expect(initial.dialog.rect.bottom).toBeLessThanOrEqual(viewport.height);
    expect(initial.firstTarget.rect.bottom).toBeLessThanOrEqual(initial.list.rect.bottom);
    await keyboard(page, label, 18);
    // Deliberate nested scroll is a separate observation, never a replacement for initial geometry.
    await form.locator('.export-targets').evaluate(e => { e.scrollTop = e.scrollHeight; });
    const scrolled = await geometry(page, `${label}-deliberately-scrolled`);
    expect(scrolled.list.scrollTop).toBeGreaterThan(0);
    expect(scrolled.controls.find(e => e.text === 'Cancel')?.hit).toBe(true);
    await page.keyboard.press('Escape'); await expect(form).not.toBeVisible(); await expect(button(page, 'Export')).toBeFocused();
    expect(result.transportRequests.filter(r => r.kind === 'prepare-post').length).toBe(before);
    result.observations.push({ phase, kind: 'layout-only-200-real-targets', viewport, targetCount: rows.length, submittedJobs: 0 });
    await closePage(); save();
  }
  setPhase('layout-only:cleanup'); for (const row of rows) await retireImage(row.id);
}
async function stopChild(child, exitPromise, label) {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    const stopped = await Promise.race([exitPromise.then(() => true), sleep(10000).then(() => false)]);
    if (!stopped) { child.kill('SIGKILL'); await Promise.race([exitPromise, sleep(5000).then(() => { throw Error(`${label} did not exit after SIGKILL`); })]); }
  }
  expect(fs.existsSync(`/proc/${child.pid}`)).toBe(false);
}
async function cleanup() {
  setPhase('cleanup:browser-quiesce');
  const attempt = async (label, fn) => { try { await fn(); } catch (error) { result.cleanup.errors.push({ label, message: error.message, stack: error.stack }); process.exitCode = 1; } save(); };
  await attempt('close browser context', closePage);
  if (browser) await attempt('close browser', () => browser.close());
  setPhase('cleanup:request-identities-and-jobs');
  if (api && server && server.exitCode === null && server.signalCode === null) {
    // Response loss must not strand an accepted job. Real request-identity cancellation owns the resulting ID.
    for (const id of [...requestIds]) await attempt(`resolve/cancel request ${id}`, async () => {
      const response = await api.post(`/api/export/requests/${id}/cancel`, { timeout: 10000 });
      expect(response.status()).toBe(200); const acknowledgment = await response.json();
      expect(acknowledgment).toMatchObject({ request_id: id, cancelled: true });
      if (acknowledgment.job?.id) ownedJobs.add(acknowledgment.job.id);
    });
    for (const id of [...ownedJobs]) await attempt(`discard job ${id}`, async () => {
      const response = await api.get(`/api/export/jobs/${id}`, { timeout: 5000 });
      if (response.status() !== 404) {
        expect(response.status()).toBe(200); const job = await response.json();
        if (!terminal(job)) { expect((await api.post(`/api/export/jobs/${id}/cancel`, { timeout: 10000 })).status()).toBe(200); await waitTerminal(id); }
        expect((await api.delete(`/api/export/jobs/${id}`, { timeout: 120000 })).ok()).toBe(true);
        expect((await api.get(`/api/export/jobs/${id}`)).status()).toBe(404);
      }
      ownedJobs.delete(id);
    });
    await attempt('all export spool entries gone before storage removal', async () => {
      const spool = path.join(managed, '.exports');
      result.cleanup.spoolEntriesAfterJobDeletion = fs.existsSync(spool) ? fs.readdirSync(spool).sort() : [];
      expect(result.cleanup.spoolEntriesAfterJobDeletion).toEqual([]);
    });
    setPhase('cleanup:images');
    // Verify hashes before any cleanup deletion; do not remove storage if a readback/cleanup failed.
    for (const id of [...ownedImages.keys()]) await attempt(`original/delete image ${id}`, () => retireImage(id));
    await attempt('empty catalog', async () => { const response = await api.get('/api/images'); expect(response.status()).toBe(200); expect(await response.json()).toEqual([]); result.cleanup.emptyCatalog = true; });
  }
  result.cleanup.remainingJobs = [...ownedJobs]; result.cleanup.remainingImages = [...ownedImages.keys()];
  if (api) await attempt('dispose API', () => api.dispose());
  setPhase('cleanup:server-stop');
  await attempt('stop owned service', () => stopChild(server, serverExit, 'service'));
  // No arbitrary process killing: only the process group we created, after its leader has exited.
  if (server?.pid) await attempt('owned process group', async () => {
    let alive = false; try { process.kill(-server.pid, 0); alive = true; } catch (e) { if (e.code !== 'ESRCH') throw e; }
    if (alive) {
      process.kill(-server.pid, 'SIGTERM'); await sleep(1000);
      try { process.kill(-server.pid, 0); process.kill(-server.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
      await sleep(250);
    }
    try { process.kill(-server.pid, 0); throw Error('Owned service process group remains'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
    result.cleanup.serviceProcessGroupGone = true;
  });
  await attempt('stop sampler', () => stopChild(sampler, samplerExit, 'sampler'));
  if (proxy) await attempt('close recording proxy', async () => {
    const closing = new Promise((resolve, reject) => proxy.close(error => error ? reject(error) : resolve()));
    proxy.closeAllConnections(); await closing; expect(proxy.listening).toBe(false); result.cleanup.proxyClosed = true;
  });
  await attempt('port 8000 no listener', async () => { await assertPortFree(); result.cleanup.portFree = true; });
  result.cleanup.serverPidGone = !server?.pid || !fs.existsSync(`/proc/${server.pid}`);
  await attempt('source and bundle identity', async () => {
    if (result.identityBefore) {
      result.identityAfter = identity(); expect(result.identityAfter.sourceHashes).toEqual(result.identityBefore.sourceHashes);
      expect(result.identityAfter.bundleHashes).toEqual(result.identityBefore.bundleHashes); expect(result.identityAfter.commit).toBe(result.identityBefore.commit);
      expect(result.identityAfter.harnessSha256).toBe(result.identityBefore.harnessSha256); result.cleanup.identityUnchanged = true;
    }
    if (result.canonSourceBefore) expect(sha(source)).toBe(result.canonSourceBefore.sha256);
  });
  for (const fd of [serverLog, resourceLog, resourceErrorLog, proxyLog, browserLog]) if (fd !== undefined) fs.closeSync(fd);
  if (scratch && result.cleanup.errors.length === 0 && !ownedJobs.size && !ownedImages.size && result.cleanup.serverPidGone) {
    fs.rmSync(scratch, { recursive: true }); result.cleanup.scratchRemoved = !fs.existsSync(scratch);
  } else if (scratch) { result.cleanup.scratchPreserved = scratch; result.cleanup.scratchRemoved = false; }
  save();
}
function aggregate() {
  const transport = result.transportRequests;
  result.requestSummary = { authoritativeWireCount: transport.length, browserObservedCountDoNotAdd: result.browserRequests.length, byPhase: {} };
  for (const row of transport) {
    const key = `${row.phase} | ${row.kind}`, value = result.requestSummary.byPhase[key] ??= { count: 0, maxInFlight: 0, maxCategoryInFlight: 0, statuses: {}, durationsMs: [] };
    value.count++; value.maxInFlight = Math.max(value.maxInFlight, row.inFlightAtStart); value.maxCategoryInFlight = Math.max(value.maxCategoryInFlight, row.categoryInFlightAtStart);
    value.statuses[String(row.status ?? 'no-response')] = (value.statuses[String(row.status ?? 'no-response')] || 0) + 1;
    if (row.durationMs !== undefined) value.durationsMs.push(row.durationMs);
  }
  const resourcePath = path.join(out, 'resources.jsonl');
  if (fs.existsSync(resourcePath)) {
    const rows = fs.readFileSync(resourcePath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    result.resourceSummary = { sampleCount: rows.length, perPhase: {} };
    for (const row of rows) {
      const value = result.resourceSummary.perPhase[row.phase] ??= { samples: 0, maxServerRssBytes: 0, maxTreeRssBytes: 0, maxManagedBytes: 0, maxSpoolBytes: 0, maxSamplerWorkMs: 0 };
      value.samples++; value.maxServerRssBytes = Math.max(value.maxServerRssBytes, row.serverRssBytes); value.maxTreeRssBytes = Math.max(value.maxTreeRssBytes, row.treeRssBytes);
      value.maxManagedBytes = Math.max(value.maxManagedBytes, row.disk?.totalBytes || 0); value.maxSpoolBytes = Math.max(value.maxSpoolBytes, row.disk?.spoolBytes || 0);
      value.maxSamplerWorkMs = Math.max(value.maxSamplerWorkMs, row.sampleWorkMs);
    }
  }
  result.expectedPreparationCount = viewports.length * (result.parameters.repetitions * result.parameters.repeatedFlows.length + result.parameters.supplementalPerViewport.length) + 1 + result.parameters.canon.successfulBatches + result.parameters.canon.cancellationAttempts;
  result.actualPreparationCount = transport.filter(r => r.kind === 'prepare-post').length;
  // Preserve EVERY error, annotate only positive evidence (never blanket-ignore console/transport failures).
  for (const error of result.errors) {
    error.classification = 'unexpected-or-unresolved';
    const discard = verifiedDiscardDiagnostic(error, result, origin);
    if (discard) { error.classification = discard.classification; error.verificationEvidence = discard.evidence; continue; }
    if (error.channel === 'browser-request') {
      const row = result.browserRequests.find(r => r.id === error.requestId);
      if (row?.kind === 'download' && result.samples.some(s => s.flow === 'direct-download-complete' && s.downloadUrl === row.url && s.downloadFailure === null)) error.classification = 'browser-download-channel-event-with-independently-completed-artifact';
      else if (row?.phase.startsWith('cleanup') || row?.endPhase?.startsWith('cleanup')) error.classification = 'cleanup-associated-retained-for-review';
    }
  }
  result.unexpectedErrors = result.errors.filter(e => e.classification === 'unexpected-or-unresolved');
}

try {
  await assertPortFree(); // Refuse any existing owner BEFORE creating service/storage; never kill it.
  if (os.platform() !== 'linux') throw Error('This /proc sampling harness is Linux-only; no target-Mac claim');
  result.identityBefore = identity();
  expect(fs.existsSync(source), 'Actual supplied Canon source is required; no fake fallback').toBe(true);
  result.environment = { platform: os.platform(), arch: os.arch(), release: os.release(), node: process.version, cpus: os.cpus().length, totalMemory: os.totalmem() };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-studio-batch-audit-')); fs.chmodSync(scratch, 0o700);
  managed = path.join(scratch, 'managed'); fs.mkdirSync(managed, { mode: 0o700 });
  phaseFile = path.join(scratch, 'phase'); result.scratch = scratch; result.managed = managed;
  setPhase('service-setup'); save(); // Preserve ownership paths before starting any child.
  process.env.RAW_STUDIO_URL = origin; process.env.RAW_STUDIO_TEST_DATA_DIR = managed;
  ({ syntheticPng, browse, card } = await import('../../e2e/reuse-helpers.js'));
  ({ exportProgress, downloadExport, inspectArtifact, discardViaUI } = await import('../../e2e/export-ui.js'));
  serverLog = fs.openSync(path.join(out, 'server.log'), 'wx'); resourceLog = fs.openSync(path.join(out, 'resources.jsonl'), 'wx');
  resourceErrorLog = fs.openSync(path.join(out, 'sampler.stderr.log'), 'wx'); proxyLog = fs.openSync(path.join(out, 'transport.jsonl'), 'wx'); browserLog = fs.openSync(path.join(out, 'browser-events.jsonl'), 'wx');
  server = spawn(python, ['-m', 'uvicorn', 'raw_studio.app:app', '--host', '127.0.0.1', '--port', '8000', '--access-log'], {
    cwd: root, detached: true, env: { ...process.env, RAW_STUDIO_DATA_DIR: managed }, stdio: ['ignore', serverLog, serverLog],
  });
  result.serverPid = server.pid;
  serverExit = new Promise(resolve => { server.once('exit', (code, signal) => { result.serverExit = { code, signal }; resolve(); }); server.once('error', error => { result.errors.push({ phase, channel: 'server-spawn', message: error.message }); resolve(); }); });
  sampler = spawn(python, ['-u', '-c', samplerProgram, String(server.pid), managed, phaseFile], { cwd: root, stdio: ['ignore', resourceLog, resourceErrorLog] });
  result.samplerPid = sampler.pid;
  samplerExit = new Promise(resolve => { sampler.once('exit', (code, signal) => { result.samplerExit = { code, signal }; resolve(); }); sampler.once('error', error => { result.errors.push({ phase, channel: 'sampler-spawn', message: error.message }); resolve(); }); });
  await startProxy();
  api = await request.newContext({ baseURL: origin, timeout: 120000, proxy: { server: result.proxy.url } });
  // TCP-readiness polling uses no fabricated health response. All HTTP calls go through the recorder.
  let healthy = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null || server.signalCode !== null) throw Error('Owned service exited before readiness');
    const listening = ownedListener();
    if (listening) { const response = await api.get('/api/health', { timeout: 5000 }); if (response.status() === 200) { result.health = await response.json(); healthy = true; break; } }
    await sleep(100);
  }
  expect(healthy, 'Fresh owned service healthy').toBe(true);
  expect((await api.get('/')).status()).toBe(200);
  expect(await (await api.get('/api/images')).json()).toEqual([]);
  browser = await chromium.launch({ headless: true }); result.environment.chromium = browser.version();
  await syntheticFlows(); await partialFlow(); await canonFlows(); await layoutFlow();
  result.flowsCompleted = true;
} catch (error) {
  result.failure = { phase, message: error.message, stack: error.stack }; process.exitCode = 1; console.error(error);
} finally {
  try { await cleanup(); } catch (error) { result.cleanup.fatal = { message: error.message, stack: error.stack }; process.exitCode = 1; }
  try {
    aggregate();
    if (result.flowsCompleted) {
      expect(result.actualPreparationCount).toBe(result.expectedPreparationCount);
      expect(result.requestSummary.authoritativeWireCount).toBeGreaterThan(0);
      expect(result.resourceSummary.sampleCount).toBeGreaterThan(0);
      expect(result.samplerExit?.code).toBe(0);
      expect(result.cleanup.errors).toEqual([]); expect(result.cleanup.scratchRemoved).toBe(true); expect(result.cleanup.portFree).toBe(true);
      expect(result.cleanup.identityUnchanged).toBe(true);
      expect(result.unexpectedErrors, 'Unexpected errors are evidence, never silently filtered').toEqual([]);
      result.complete = !result.failure && !result.cleanup.fatal;
    }
  } catch (error) { result.verificationFailure = { message: error.message, stack: error.stack }; process.exitCode = 1; }
  result.finishedAt = new Date().toISOString(); result.elapsedMs = now() - started; save();
  console.log(JSON.stringify({ complete: result.complete, out, failure: result.failure, verificationFailure: result.verificationFailure, cleanup: result.cleanup, samples: result.samples.length }));
}
