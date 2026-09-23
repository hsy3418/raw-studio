import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api } from './api';
import { exportApi } from './export-api';
import { job, rid, jid, settings, completedExport } from './test/export-fixtures';
import { defaults, type ImageRecord } from './types';
const a = '44444444-4444-4444-8444-444444444444', b = '55555555-5555-4555-8555-555555555555';
const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults() });
let editor: Editor;
beforeEach(async () => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo(a), photo(b)]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: '1' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: '', width: 100, height: 80 } as any);
  vi.spyOn(api, 'image').mockImplementation(async id => photo(id));
  vi.spyOn(api, 'save');
  editor = new Editor(); await editor.load();
});
afterEach(() => { editor.dispose(); vi.restoreAllMocks(); vi.useRealTimers(); sessionStorage.clear(); });
it('captures explicit Library order with authoritative saved edits, cloned live drafts, no forced save', async () => {
  editor.change({ exposure: 2, detail: { luminance: 12, color: 3, sharpening: 8 } });
  vi.mocked(api.image).mockImplementation(async id => ({ ...photo(id), adjustments: { ...defaults(), exposure: -2 } }));
  const pending = editor.captureExportTargets([b, a]);
  expect(editor.getSnapshot().exportCapturing).toBe(true);
  editor.change({ exposure: 4 });
  const targets = await pending;
  expect(targets?.map(t => t.image_id)).toEqual([b, a]);
  expect(api.image).toHaveBeenNthCalledWith(1, b); expect(api.image).toHaveBeenNthCalledWith(2, a);
  expect(targets?.[1].current_adjustments.exposure).toBe(2);
  expect(targets?.[1].saved_adjustments.exposure).toBe(-2);
  expect(targets?.[1].current_unsaved).toBe(true);
  expect(api.save).not.toHaveBeenCalled();
  targets![1].current_adjustments.detail!.luminance = 99;
  expect(editor.getSnapshot().adjustments?.detail?.luminance).toBe(12);
  expect(editor.getSnapshot().canUndo).toBe(true);
});
it('labels a clean local snapshot as current when authoritative saved edits changed elsewhere', async () => {
  vi.mocked(api.image).mockResolvedValue({ ...photo(a), adjustments: { ...defaults(), exposure: -1 } });
  const targets = await editor.captureExportTargets([a]);
  expect(targets?.[0].current_adjustments.exposure).toBe(0);
  expect(targets?.[0].saved_adjustments.exposure).toBe(-1);
  expect(targets?.[0].current_unsaved).toBe(true);
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
});
it('compares captured edits with authoritative values rather than local dirty versions or JSON key order', async () => {
  editor.change({ exposure: 2 });
  const saved = { ...defaults(), exposure: 2 };
  saved.curve = [{ y: 0, x: 0 }, { y: 1, x: 1 }];
  vi.mocked(api.image).mockResolvedValue({ ...photo(a), adjustments: saved });
  const targets = await editor.captureExportTargets([a]);
  expect(targets?.[0].current_unsaved).toBe(false);
  expect(editor.getSnapshot().saveStatus).toBe('Unsaved changes');
  expect(api.save).not.toHaveBeenCalled(); expect(editor.getSnapshot().canUndo).toBe(true);
});
it.each(['scope', 'generation', 'foreign', 'disposed'] as const)('discards %s capture responses and reads metadata sequentially', async kind => {
  let finish!: (image: ImageRecord) => void; let current = true;
  vi.mocked(api.image).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const capture = editor.captureExportTargets([a, b], () => current);
  await vi.advanceTimersByTimeAsync(0); expect(api.image).toHaveBeenCalledTimes(1);
  if (kind === 'scope') current = false;
  if (kind === 'generation') editor.getSnapshot().images[0].source = { kind: 'linked', generation: 'replacement' } as any;
  if (kind === 'disposed') editor.dispose();
  finish(photo(kind === 'foreign' ? b : a));
  expect(await capture).toBeNull(); expect(api.image).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot().exportTargets).toBeNull(); expect(api.save).not.toHaveBeenCalled();
});
it('rejects empty, duplicate and over-limit targets before any metadata reads', async () => {
  for (const ids of [[], [a, a], Array.from({ length: 201 }, (_, i) => String(i))]) expect(await editor.captureExportTargets(ids)).toBeNull();
  expect(api.image).not.toHaveBeenCalled(); expect(api.save).not.toHaveBeenCalled();
});
it('uses the captured saved snapshot explicitly while retaining current blocked drafts and undo', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  editor.change({ exposure: 2 }); vi.mocked(api.save).mockRejectedValue(new Error('write outcome unknown'));
  expect(await editor.flush()).toBe(false);
  const before = structuredClone(editor.getSnapshot().adjustments);
  vi.mocked(api.image).mockResolvedValue({ ...photo(a), adjustments: { ...defaults(), exposure: -1 } });
  const start = vi.spyOn(exportApi, 'start').mockImplementation(async request => job({ items: [{ ...job().items[0], edit_source: request.items[0].edit_source }] }));
  const targets = await editor.captureExportTargets([a]); expect(targets?.[0].current_unsaved).toBe(true);
  targets![0].saved_adjustments.exposure = 4;
  await editor.startExport(settings, 'saved');
  expect(start.mock.calls[0][0].items[0]).toMatchObject({ image_id: a, adjustments: { exposure: -1 }, edit_source: 'saved' });
  expect(editor.getSnapshot().adjustments).toEqual(before); expect(editor.getSnapshot().saveStatus).toBe('Save failed');
  expect(editor.getSnapshot().canUndo).toBe(true); expect(api.save).toHaveBeenCalledTimes(1);
});
it('leaves transient status failures unknown and ignores a response after disposal', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid); vi.spyOn(exportApi, 'start').mockResolvedValue(job());
  vi.spyOn(exportApi, 'status').mockRejectedValueOnce(new Error('network unavailable'));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  await vi.advanceTimersByTimeAsync(1000);
  expect(editor.getSnapshot().exportBusy).toBe(true); expect(editor.getSnapshot().exportJob?.status).toBe('queued');
  expect(editor.getSnapshot().exportError).toMatch(/status unknown/i);
  let finish!: (j: ReturnType<typeof job>) => void;
  vi.mocked(exportApi.status).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const pending = editor.retryExportStatus(); const state = editor.getSnapshot(); editor.dispose(); finish(job({ status: 'running' })); await pending;
  expect(editor.getSnapshot()).toBe(state); await vi.advanceTimersByTimeAsync(5000); expect(exportApi.status).toHaveBeenCalledTimes(2);
});
it('never retries a writer failing while capture is cancelled', async () => {
  let reject!: (error: unknown) => void;
  vi.mocked(api.save).mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  editor.change({ exposure: 1 }); const writing = editor.flush(); editor.change({ exposure: 2 });
  const capture = editor.captureExportTargets([a]); editor.closeExportCapture();
  reject(Object.assign(new Error('read only'), { status: 403 })); await writing; await capture;
  await vi.advanceTimersByTimeAsync(1500);
  expect(api.save).toHaveBeenCalledTimes(1); expect(editor.getSnapshot().saveStatus).toBe('Save failed');
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2); expect(editor.getSnapshot().canUndo).toBe(true);
});
it('resumes status before catalog and cancels without waiting for a blocked status request', async () => {
  editor.dispose(); sessionStorage.setItem('raw-studio.export-job', JSON.stringify({ requestId: rid, jobId: jid }));
  vi.mocked(api.list).mockClear();
  let finish!: (j: ReturnType<typeof job>) => void;
  vi.spyOn(exportApi, 'status').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  vi.spyOn(exportApi, 'cancel').mockResolvedValue(job({ cancel_requested: true }));
  editor = new Editor(); const loading = editor.load();
  expect(editor.getSnapshot().exportBusy).toBe(true); expect(api.list).not.toHaveBeenCalled();
  await editor.cancelExport(); expect(exportApi.cancel).toHaveBeenCalledWith(jid);
  expect(editor.getSnapshot().exportCancelling).toBe(true);
  finish(job()); await loading;
  expect(editor.getSnapshot().exportCancelling).toBe(true);
});
it('keeps one poll in flight and continues after a cancelled epoch settles late', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid); vi.spyOn(exportApi, 'start').mockResolvedValue(job());
  vi.spyOn(exportApi, 'cancel').mockResolvedValue(job({ cancel_requested: true }));
  let finish!: (j: ReturnType<typeof job>) => void;
  const status = vi.spyOn(exportApi, 'status').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  await vi.advanceTimersByTimeAsync(1000); expect(status).toHaveBeenCalledTimes(1);
  void editor.retryExportStatus(); void editor.retryExportStatus();
  await editor.cancelExport(); await vi.advanceTimersByTimeAsync(2000); expect(status).toHaveBeenCalledTimes(1);
  finish(job()); await vi.advanceTimersByTimeAsync(1000);
  expect(status).toHaveBeenCalledTimes(2); expect(editor.getSnapshot().exportCancelling).toBe(true);
});
it('restores catalog and preview after a resumed job finishes while browsing load is pending', async () => {
  editor.dispose(); sessionStorage.setItem('raw-studio.export-job', JSON.stringify({ requestId: rid, jobId: jid }));
  let finishLibrary!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockImplementationOnce(() => new Promise(resolve => { finishLibrary = resolve; }));
  const terminal = job({ status: 'cancelled', counts: { total: 1, completed: 1, succeeded: 0, failed: 0, cancelled: 0, skipped: 1 }, items: [{ ...job().items[0], status: 'skipped' }] });
  vi.spyOn(exportApi, 'status').mockResolvedValueOnce(job()).mockResolvedValue(terminal);
  editor = new Editor(); await editor.load();
  await vi.advanceTimersByTimeAsync(1000); finishLibrary([photo(a)]); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().loading).toBe(false); expect(editor.getSnapshot().preview).not.toBeNull();
  expect(editor.getSnapshot().exportJob?.status).toBe('cancelled');
});
it('rejects status that changes an already accepted item identity', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid); vi.spyOn(exportApi, 'start').mockResolvedValue(job());
  vi.spyOn(exportApi, 'status').mockResolvedValue(job({ items: [{ ...job().items[0], id: rid }] }));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  const accepted = editor.getSnapshot().exportJob;
  await vi.advanceTimersByTimeAsync(1000);
  expect(editor.getSnapshot().exportJob).toBe(accepted); expect(editor.getSnapshot().exportError).toMatch(/status unknown/i);
});
it('checks predicted dimensions and names against authoritative preparation without losing accepted job', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  const changed = job({ items: [{ ...job().items[0], output_name: 'different-edited.png', width: 42 }] });
  vi.spyOn(exportApi, 'start').mockResolvedValue(changed);
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  expect(editor.getSnapshot().exportJob?.id).toBe(jid);
  expect(editor.getSnapshot().exportError).toMatch(/names or dimensions.*differ/i);
});
it('retains partial results, retries only ZIP and verifies explicit discard', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  const failed = completedExport({ client_request_id: rid, settings, items: [a, b].map(image_id => ({ image_id, expected_generation: null, edit_source: 'current', adjustments: defaults() })) }, [photo(a), photo(b)]);
  failed.status = 'partial'; failed.counts.succeeded = 1; failed.counts.failed = 1;
  failed.items[1] = { ...failed.items[1], status: 'failed', error: 'offline', bytes: null, download_url: null };
  failed.archive = { status: 'failed', url: null, bytes: null, error: 'disk full' };
  const start = vi.spyOn(exportApi, 'start').mockResolvedValue(failed);
  const retry = vi.spyOn(exportApi, 'retryArchive').mockResolvedValue({ ...failed, archive: { status: 'ready', url: `/api/export/jobs/${jid}/archive`, bytes: 50, error: null } });
  vi.spyOn(exportApi, 'discard').mockResolvedValue();
  vi.spyOn(exportApi, 'status').mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
  await editor.captureExportTargets([a, b]); await editor.startExport(settings, 'current');
  expect(editor.getSnapshot().exportBusy).toBe(false); expect(editor.getSnapshot().exportJob?.items[1].error).toBe('offline');
  expect(editor.getSnapshot().exportJob?.items[0].download_url).toBe(failed.items[0].download_url);
  await editor.retryExportArchive(); expect(retry).toHaveBeenCalledWith(jid); expect(start).toHaveBeenCalledTimes(1);
  await editor.discardExport(); expect(exportApi.discard).toHaveBeenCalledWith(jid); expect(exportApi.status).toHaveBeenCalledWith(jid);
  expect(editor.getSnapshot().exportJob).toBeNull(); expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull();
});
it('retains the current result across repeated preparation attempts, quota rejection and reload', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  const ready = completedExport({ client_request_id: rid, settings, items: [{ image_id: a, expected_generation: null, edit_source: 'current', adjustments: defaults() }] }, [photo(a)]);
  const start = vi.spyOn(exportApi, 'start').mockResolvedValueOnce(ready).mockRejectedValue(Object.assign(new Error('Eight retained exports; discard a result first'), { status: 409 }));
  const discard = vi.spyOn(exportApi, 'discard');
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  const token = sessionStorage.getItem('raw-studio.export-job');
  for (let attempt = 0; attempt < 9; attempt++) {
    expect(await editor.captureExportTargets([b])).toBeNull();
    expect(await editor.startExport(settings, 'current')).toBe(false);
    expect(editor.getSnapshot().exportJob).toEqual(ready);
    expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
  }
  expect(start).toHaveBeenCalledTimes(1); expect(discard).not.toHaveBeenCalled();
  editor.dispose(); vi.spyOn(exportApi, 'status').mockResolvedValue(ready);
  editor = new Editor(); await editor.load();
  expect(editor.getSnapshot().exportJob?.items[0].download_url).toBe(ready.items[0].download_url);
  expect(await editor.captureExportTargets([b])).toBeNull();
  expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
});
it('cannot replace a recovery token arriving between capture and start', async () => {
  await editor.captureExportTargets([a]);
  const token = JSON.stringify({ requestId: rid, jobId: jid });
  sessionStorage.setItem('raw-studio.export-job', token);
  const start = vi.spyOn(exportApi, 'start').mockResolvedValue(job());
  const uuid = vi.spyOn(crypto, 'randomUUID');
  expect(await editor.startExport(settings, 'current')).toBe(false);
  expect(start).not.toHaveBeenCalled(); expect(uuid).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
});
it('keeps recovered downloads when a late original POST returns an older queued snapshot', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  let finishPost!: (value: ReturnType<typeof job>) => void;
  vi.spyOn(exportApi, 'start').mockImplementation(() => new Promise(resolve => { finishPost = resolve; }));
  const ready = completedExport({ client_request_id: rid, settings, items: [{ image_id: a, expected_generation: null, edit_source: 'current', adjustments: defaults() }] }, [photo(a)]);
  vi.spyOn(exportApi, 'byRequest').mockResolvedValue(ready);
  await editor.captureExportTargets([a]); const starting = editor.startExport(settings, 'current');
  await editor.retryExportStatus();
  finishPost({ ...ready, status: 'queued', counts: { total: 1, completed: 0, succeeded: 0, failed: 0, cancelled: 0, skipped: 0 }, items: ready.items.map(item => ({ ...item, status: 'pending', bytes: null, download_url: null })) });
  await starting;
  expect(editor.getSnapshot().exportJob).toEqual(ready);
  expect(editor.getSnapshot().exportBusy).toBe(false);
});
it.each([409, 422, 503])('retains a recovered result when the original admission response later fails with %s', async status => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  let rejectPost!: (error: unknown) => void;
  vi.spyOn(exportApi, 'start').mockImplementation(() => new Promise((_resolve, reject) => { rejectPost = reject; }));
  const ready = completedExport({ client_request_id: rid, settings, items: [{ image_id: a, expected_generation: null, edit_source: 'current', adjustments: defaults() }] }, [photo(a)]);
  vi.spyOn(exportApi, 'byRequest').mockResolvedValue(ready);
  await editor.captureExportTargets([a]); const starting = editor.startExport(settings, 'current');
  await editor.retryExportStatus();
  const token = sessionStorage.getItem('raw-studio.export-job');
  rejectPost(Object.assign(new Error('Admission rejected'), { status })); await starting;
  expect(editor.getSnapshot().exportJob).toEqual(ready);
  expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
  expect(editor.getSnapshot().exportError).toBeNull();
});
it.each([404, 425])('terminal disposition fences a late lookup %s after definite POST rejection', async status => {
  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  let finishPost!: (response: Response) => void, finishLookup!: (response: Response) => void;
  // Deliberately ignore AbortSignal: the epoch, not fetch cancellation, must fence this response.
  const fetcher = vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(() => new Promise(resolve => { finishPost = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
  await editor.captureExportTargets([a]); const starting = editor.startExport(settings, 'current');
  const polling = editor.retryExportStatus();
  finishPost(Response.json({ detail: 'Admission rejected' }, { status: 409 })); await starting;
  const terminal = editor.getSnapshot().exportError;
  expect(terminal).toMatch(/not accepted/i);
  finishLookup(Response.json({ detail: 'Admission pending' }, { status })); await polling;
  await editor.retryExportStatus(); await vi.advanceTimersByTimeAsync(3000);
  expect(editor.getSnapshot()).toMatchObject({ exportError: terminal, exportBusy: false, exportCancelling: false, exportJob: null });
  expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2); expect(uuid).toHaveBeenCalledTimes(1);
});
it.each(['request cancellation', 'known-job expiry'] as const)('terminal disposition fences a late POST network error after %s', async kind => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  let rejectPost!: (error: unknown) => void;
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPost = reject; }));
  await editor.captureExportTargets([a]); const starting = editor.startExport(settings, 'current');
  if (kind === 'known-job expiry') {
    fetcher.mockResolvedValueOnce(Response.json(job())); await editor.retryExportStatus();
  }
  fetcher.mockResolvedValueOnce(Response.json({ detail: 'Gone' }, { status: kind === 'request cancellation' ? 410 : 404 }));
  await editor.retryExportStatus();
  const terminal = editor.getSnapshot().exportError;
  expect(terminal).toMatch(kind === 'request cancellation' ? /cancelled before/i : /no longer available/i);
  const calls = fetcher.mock.calls.length;
  rejectPost(new TypeError('POST connection lost')); await starting;
  await editor.retryExportStatus(); await vi.advanceTimersByTimeAsync(3000);
  expect(editor.getSnapshot()).toMatchObject({ exportError: terminal, exportBusy: false, exportCancelling: false, exportJob: null });
  expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull(); expect(fetcher).toHaveBeenCalledTimes(calls);
});
it.each(['cancel acknowledgment', 'discard'] as const)('terminal disposition fences a same-epoch lookup after %s', async kind => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  const ready = completedExport({ client_request_id: rid, settings, items: [{ image_id: a, expected_generation: null, edit_source: 'current', adjustments: defaults() }] }, [photo(a)]);
  vi.spyOn(exportApi, 'start').mockImplementation(async () => {
    if (kind === 'discard') return ready;
    throw new Error('POST response lost');
  });
  const fetcher = vi.spyOn(globalThis, 'fetch');
  if (kind === 'cancel acknowledgment') fetcher.mockResolvedValueOnce(Response.json({ detail: 'Pending' }, { status: 425 }));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  let finishAction!: (response: Response) => void, finishLookup!: (response: Response) => void;
  fetcher.mockImplementationOnce(() => new Promise(resolve => { finishAction = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
  const action = kind === 'discard' ? editor.discardExport() : editor.cancelExport();
  // This lookup starts AFTER the action's initial epoch bump, before its positive acknowledgment.
  const polling = editor.retryExportStatus();
  if (kind === 'discard') {
    fetcher.mockResolvedValueOnce(Response.json({ detail: 'Discarded' }, { status: 404 }));
    finishAction(new Response(null, { status: 204 }));
  } else finishAction(Response.json({ request_id: rid, cancelled: true, job: null }));
  await action;
  const terminal = editor.getSnapshot().exportError;
  expect(terminal).toMatch(kind === 'discard' ? /files discarded/i : /cancelled before/i);
  const calls = fetcher.mock.calls.length;
  finishLookup(Response.json({ detail: 'Stale failure' }, { status: 503 })); await polling;
  await editor.retryExportStatus(); await vi.advanceTimersByTimeAsync(3000);
  expect(editor.getSnapshot()).toMatchObject({ exportError: terminal, exportBusy: false, exportCancelling: false, exportJob: null });
  expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull(); expect(fetcher).toHaveBeenCalledTimes(calls);
  expect(exportApi.start).toHaveBeenCalledTimes(1);
});
it.each(['accepted', 'lost acceptance'] as const)('terminal disposition preserves one physical poll and resumes new %s', async kind => {
  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(rid).mockReturnValueOnce(b);
  let finishPost!: (response: Response) => void, finishLookup!: (response: Response) => void;
  const fetcher = vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(() => new Promise(resolve => { finishPost = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
  await editor.captureExportTargets([a]); const first = editor.startExport(settings, 'current');
  const oldPoll = editor.retryExportStatus();
  finishPost(Response.json({ detail: 'Admission rejected' }, { status: 409 })); await first;
  expect((fetcher.mock.calls[1][1]?.signal as AbortSignal).aborted).toBe(true);
  const nextJob = job({ id: a, client_request_id: b });
  if (kind === 'accepted') fetcher.mockResolvedValueOnce(Response.json(nextJob));
  else fetcher.mockRejectedValueOnce(new TypeError('New POST response lost'));
  expect(await editor.captureExportTargets([a])).not.toBeNull();
  const second = editor.startExport(settings, 'current');
  await vi.advanceTimersByTimeAsync(2000);
  expect(editor.retryExportStatus()).toBe(oldPoll);
  expect(fetcher).toHaveBeenCalledTimes(3); // No overlapping GET, even though the old signal was aborted.
  const token = sessionStorage.getItem('raw-studio.export-job');
  // A successful old response must not install its foreign request/job into the new epoch either.
  finishLookup(Response.json(job())); await oldPoll; await second;
  expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
  fetcher.mockResolvedValueOnce(Response.json({ ...nextJob, status: 'running' }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetcher).toHaveBeenLastCalledWith(`/api/export/${kind === 'accepted' ? `jobs/${a}` : `requests/${b}`}`, { method: 'GET', signal: expect.any(AbortSignal) });
  expect(editor.getSnapshot()).toMatchObject({ exportBusy: true, exportJob: { id: a, client_request_id: b, status: 'running' } });
  expect(JSON.parse(sessionStorage.getItem('raw-studio.export-job')!)).toEqual({ requestId: b, jobId: a });
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
  expect(uuid).toHaveBeenCalledTimes(2);
});
it('does not submit when the recovery identifier cannot be stored', async () => {
  const start = vi.spyOn(exportApi, 'start').mockImplementation(async request => job({ client_request_id: request.client_request_id })); await editor.captureExportTargets([a]);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
  expect(await editor.startExport(settings, 'current')).toBe(false);
  expect(start).not.toHaveBeenCalled(); expect(editor.getSnapshot().exportBusy).toBe(false);
  expect(editor.getSnapshot().exportError).toMatch(/recovery.*storage/i);
});
it.each([404, 425])('keeps request-only %s recovery busy through retries and reload without another UUID', async status => {
  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  const start = vi.spyOn(exportApi, 'start').mockRejectedValue(new Error('POST response lost'));
  const lookup = vi.spyOn(exportApi, 'byRequest').mockRejectedValue(Object.assign(new Error('Admission not yet known'), { status }));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  const token = JSON.stringify({ requestId: rid, jobId: null });
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(editor.getSnapshot().exportBusy).toBe(true);
    expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
    expect(await editor.captureExportTargets([b])).toBeNull();
    expect(await editor.startExport(settings, 'current')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
  }
  editor.dispose(); editor = new Editor(); await editor.load();
  expect(editor.getSnapshot().exportBusy).toBe(true);
  expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
  expect(start).toHaveBeenCalledTimes(1); expect(uuid).toHaveBeenCalledTimes(1);
  lookup.mockResolvedValue(job()); await editor.retryExportStatus();
  expect(editor.getSnapshot().exportJob?.id).toBe(jid);
});
it('keeps HTTP425 admission pending instead of treating it as a definite rejection', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  vi.spyOn(exportApi, 'start').mockRejectedValue(Object.assign(new Error('admission pending'), { status: 425 }));
  vi.spyOn(exportApi, 'byRequest').mockRejectedValue(Object.assign(new Error('pending'), { status: 425 }));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  expect(editor.getSnapshot().exportBusy).toBe(true);
  expect(JSON.parse(sessionStorage.getItem('raw-studio.export-job')!).requestId).toBe(rid);
  expect(await editor.captureExportTargets([b])).toBeNull();
});
it('clears known-job expiry but not an ambiguous request-only absence', async () => {
  editor.dispose(); sessionStorage.setItem('raw-studio.export-job', JSON.stringify({ requestId: rid, jobId: jid }));
  vi.spyOn(exportApi, 'status').mockRejectedValue(Object.assign(new Error('expired'), { status: 404 }));
  editor = new Editor(); await editor.load();
  expect(editor.getSnapshot().exportBusy).toBe(false);
  expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull();
  expect(editor.getSnapshot().exportError).toMatch(/expired|unavailable|no longer available/i);
});
it('clears request-only recovery only when lookup confirms cancellation before admission', async () => {
  editor.dispose(); sessionStorage.setItem('raw-studio.export-job', JSON.stringify({ requestId: rid, jobId: null }));
  vi.spyOn(exportApi, 'byRequest').mockRejectedValue(Object.assign(new Error('cancelled before admission'), { status: 410 }));
  editor = new Editor(); await editor.load();
  expect(editor.getSnapshot().exportBusy).toBe(false);
  expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull();
  expect(editor.getSnapshot().exportError).toMatch(/cancelled before/i);
});
it('cancels a pending request only after acknowledgment and fences a late original POST', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  let finishPost!: (value: ReturnType<typeof job>) => void;
  vi.spyOn(exportApi, 'start').mockImplementation(() => new Promise(resolve => { finishPost = resolve; }));
  let finishCancel!: (value: { request_id: string; cancelled: true; job: null }) => void;
  const cancel = vi.spyOn(exportApi, 'cancelRequest').mockImplementation(() => new Promise(resolve => { finishCancel = resolve; }));
  await editor.captureExportTargets([a]); const starting = editor.startExport(settings, 'current');
  const token = sessionStorage.getItem('raw-studio.export-job');
  const cancelling = editor.cancelExport();
  expect(cancel).toHaveBeenCalledWith(rid);
  expect(editor.getSnapshot().exportBusy).toBe(true);
  expect(sessionStorage.getItem('raw-studio.export-job')).toBe(token);
  expect(await editor.captureExportTargets([b])).toBeNull();
  finishCancel({ request_id: rid, cancelled: true, job: null }); await cancelling;
  expect(editor.getSnapshot().exportBusy).toBe(false);
  expect(editor.getSnapshot().exportError).toMatch(/cancelled before/i);
  expect(sessionStorage.getItem('raw-studio.export-job')).toBeNull();
  const state = editor.getSnapshot(); finishPost(job()); await starting;
  expect(editor.getSnapshot()).toBe(state);
  expect(await editor.captureExportTargets([b])).not.toBeNull();
});
it.each(['network', 'foreign', 'not-cancelled', 'admitted'] as const)('preserves request recovery on %s cancellation response', async kind => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  vi.spyOn(exportApi, 'start').mockRejectedValue(new Error('lost POST'));
  vi.spyOn(exportApi, 'byRequest').mockRejectedValue(Object.assign(new Error('pending'), { status: 425 }));
  const cancel = vi.spyOn(exportApi, 'cancelRequest');
  if (kind === 'network') cancel.mockRejectedValue(new Error('lost cancel'));
  else cancel.mockResolvedValue({ request_id: kind === 'foreign' ? jid : rid, cancelled: true, job: kind === 'admitted' ? job({ cancel_requested: true }) : kind === 'not-cancelled' ? job() : null });
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current'); await editor.cancelExport();
  expect(cancel).toHaveBeenCalledWith(rid);
  expect(editor.getSnapshot().exportBusy).toBe(true);
  expect(JSON.parse(sessionStorage.getItem('raw-studio.export-job')!).requestId).toBe(rid);
  if (kind === 'admitted') {
    expect(editor.getSnapshot().exportJob?.id).toBe(jid); expect(editor.getSnapshot().exportCancelling).toBe(true);
  } else {
    expect(editor.getSnapshot().exportJob).toBeNull(); expect(editor.getSnapshot().exportCancelling).toBe(false);
    expect(editor.getSnapshot().exportError).toMatch(/cancellation unconfirmed/i);
  }
});
it('remembers request before POST and recovers lost acceptance without duplicate rendering', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(rid);
  const start = vi.spyOn(exportApi, 'start').mockImplementation(async () => {
    expect(JSON.parse(sessionStorage.getItem('raw-studio.export-job')!)).toEqual({ requestId: rid, jobId: null });
    throw new Error('connection lost');
  });
  const lookup = vi.spyOn(exportApi, 'byRequest').mockResolvedValue(job());
  const status = vi.spyOn(exportApi, 'status').mockResolvedValue(job({ status: 'running' }));
  await editor.captureExportTargets([a]); await editor.startExport(settings, 'current');
  expect(start).toHaveBeenCalledTimes(1); expect(lookup).toHaveBeenCalledWith(rid, expect.any(AbortSignal));
  expect(editor.getSnapshot().exportJob?.id).toBe(jid); expect(editor.getSnapshot().exportBusy).toBe(true);
  expect(JSON.parse(sessionStorage.getItem('raw-studio.export-job')!)).toEqual({ requestId: rid, jobId: jid });
  await vi.advanceTimersByTimeAsync(1000); expect(status).toHaveBeenCalledTimes(1);
  expect(api.save).not.toHaveBeenCalled();
});
