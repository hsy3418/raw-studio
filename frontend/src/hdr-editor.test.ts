import { trashApi } from './trash-api';
// Mocked API/state tests; these do not establish camera-bracket merge quality.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { Editor } from './editor';
import { defaults, type HDRJob, type HDRRequest, type ImageRecord, type Preview } from './types';

const photo = (id: string, kind: ImageRecord['kind'] = 'original'): ImageRecord => ({ id, kind, filename: `${id}.${kind === 'hdr' ? 'hdr.tif' : 'CR2'}`, width: 100, height: 100, is_raw: kind !== 'hdr', created_at: '', adjustments: defaults(kind) });
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
const request: HDRRequest = { image_ids: ['a', 'b'], exposure_evs: [-2, 0], reference_id: 'b', align: true, deghost: 'off' };
const job = (patch: Partial<HDRJob> = {}): HDRJob => ({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null, ...patch });
let editor: Editor;
beforeEach(() => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue(preview);
  vi.spyOn(api, 'startHDR').mockResolvedValue(job());
  vi.spyOn(api, 'hdrJob').mockResolvedValue(job({ status: 'running', progress: 0.4, stage: 'Merging' }));
  editor = new Editor();
});
afterEach(() => { editor.dispose(); vi.useRealTimers(); sessionStorage.clear(); });

it.each([
  { image_ids: ['a'] }, { image_ids: ['a', 'a'] }, { image_ids: ['a', 'missing'] },
  { reference_id: 'missing' }, { exposure_evs: [] }, { exposure_evs: [NaN, 0] },
  { exposure_evs: [Infinity, 0] }, { exposure_evs: [-31, -29] },
  { exposure_evs: [0, 0.4] }, { exposure_evs: [-9, 9] },
])('rejects invalid merge arguments without starting a job: %j', async (patch) => {
  await editor.load(); await editor.startHDR({ ...request, ...patch });
  expect(api.startHDR).not.toHaveBeenCalled();
  expect(editor.getSnapshot().hdrError).toBeTruthy();
  expect(editor.getSnapshot().hdrBusy).toBe(false);
});

it('retries result retrieval if an immediately completed merge cannot yet be loaded', async () => {
  await editor.load();
  vi.mocked(api.startHDR).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  vi.mocked(api.list).mockRejectedValueOnce(new Error('Temporary network failure'));
  await editor.startHDR(request);
  expect(editor.getSnapshot().hdrBusy).toBe(true);
  expect(editor.getSnapshot().hdrError).toContain('Retrying');
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'hdr'), photo('a'), photo('b')]);
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().selectedId).toBe('result');
  expect(editor.getSnapshot().hdrBusy).toBe(false);
});

it('does not select or schedule a merge response received after disposal', async () => {
  await editor.load();
  let finish!: (job: HDRJob) => void;
  vi.mocked(api.startHDR).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const starting = editor.startHDR(request);
  await vi.advanceTimersByTimeAsync(0); editor.dispose();
  finish(job({ status: 'succeeded', result_id: 'late' })); await starting;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(api.hdrJob).not.toHaveBeenCalled();
});

it('resumes progress and cancellation without waiting for the locked library', async () => {
  sessionStorage.setItem('raw-studio.hdr-job', 'job');
  vi.mocked(api.list).mockReturnValue(new Promise<ImageRecord[]>(() => {}));
  const cancel = vi.spyOn(api, 'cancelHDR').mockResolvedValue(job({ status: 'running', stage: 'Cancelling' }));
  const loading = editor.load();
  expect(editor.getSnapshot().hdrBusy).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.hdrJob).toHaveBeenCalledExactlyOnceWith('job', expect.any(AbortSignal));
  expect(editor.getSnapshot().hdrJob).toMatchObject({ status: 'running', progress: 0.4, stage: 'Merging' });
  expect(editor.getSnapshot().images).toEqual([]);
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  await editor.cancelHDR();
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  expect(editor.getSnapshot().hdrCancelling).toBe(true);
  await loading;
});

it.each(['succeeded', 'failed', 'cancelled', 'restart404'] as const)('restores the library and preview after a resumed job ends: %s', async (status) => {
  sessionStorage.setItem('raw-studio.hdr-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise((resolve) => { finishList = resolve; }));
  await editor.load();
  expect(api.list).not.toHaveBeenCalled();
  if (status === 'restart404') {
    vi.mocked(api.hdrJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  } else {
    vi.mocked(api.hdrJob).mockResolvedValue(job({ status, result_id: status === 'succeeded' ? 'result' : null, error: status === 'failed' ? 'Decode failed' : null }));
  }
  await vi.advanceTimersByTimeAsync(750);
  expect(api.list).toHaveBeenCalledOnce();
  expect(api.preview).not.toHaveBeenCalled();
  const images = status === 'succeeded' ? [photo('result', 'hdr'), photo('a'), photo('b')] : [photo('a'), photo('b')];
  finishList(images);
  await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot()).toMatchObject({
    images, selectedId: images[0].id, loading: false, hdrBusy: false, hdrCancelling: false,
    preview, previewBusy: false, health: { status: 'ok' },
  });
  expect(editor.getSnapshot().hdrError).toEqual(status === 'failed' ? 'Decode failed' : status === 'restart404' ? expect.stringMatching(/server may have restarted/i) : null);
  expect(sessionStorage.getItem('raw-studio.hdr-job')).toBeNull();
  expect(api.preview).toHaveBeenLastCalledWith(images[0].id, defaults(images[0].kind), expect.any(AbortSignal));
  const calls = vi.mocked(api.hdrJob).mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.hdrJob).toHaveBeenCalledTimes(calls);
  await editor.select('b');
  expect(editor.getSnapshot().selectedId).toBe('b');
});

it.each(['succeeded', 'failed', 'cancelled', 'restart404'] as const)('ignores resumed terminal library responses after disposal: %s', async (status) => {
  sessionStorage.setItem('raw-studio.hdr-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise((resolve) => { finishList = resolve; }));
  if (status === 'restart404') {
    vi.mocked(api.hdrJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  } else {
    vi.mocked(api.hdrJob).mockResolvedValue(job({ status, result_id: 'result' }));
  }
  const loading = editor.load();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.list).toHaveBeenCalledOnce();
  editor.dispose();
  const disposed = editor.getSnapshot();
  finishList([photo('result', 'hdr'), photo('a'), photo('b')]);
  await loading;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot()).toBe(disposed);
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.hdrJob).toHaveBeenCalledOnce();
});

it('ignores the initial resumed status response after disposal', async () => {
  sessionStorage.setItem('raw-studio.hdr-job', 'job');
  let finish!: (job: HDRJob) => void;
  vi.mocked(api.hdrJob).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const loading = editor.load();
  editor.dispose();
  const disposed = editor.getSnapshot();
  finish(job({ status: 'succeeded', result_id: 'result' }));
  await loading;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot()).toBe(disposed);
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.hdrJob).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('raw-studio.hdr-job')).toBe('job');
});

it('resumes status before requesting a heavy preview and blocks edits during resume', async () => {
  sessionStorage.setItem('raw-studio.hdr-job', 'job');
  await editor.load();
  expect(api.preview).not.toHaveBeenCalled();
  expect(editor.getSnapshot().hdrBusy).toBe(true);
});

it('restores a cancelled preview after a failed merge instead of leaving it busy forever', async () => {
  await editor.load(); editor.change({ exposure: 1 });
  vi.spyOn(api, 'save').mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } });
  await editor.startHDR(request);
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'failed', error: 'Decode failed' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().previewBusy).toBe(false);
  expect(api.preview).toHaveBeenLastCalledWith('a', { ...defaults(), exposure: 1 }, expect.any(AbortSignal));
});

it('resumes a known job after page disposal, ignores old responses, and explains server restart', async () => {
  await editor.load(); await editor.startHDR(request);
  let finish!: (job: HDRJob) => void;
  vi.mocked(api.hdrJob).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750);
  const old = editor; old.dispose();
  expect(sessionStorage.getItem('raw-studio.hdr-job')).toBe('job');
  editor = new Editor(); await editor.load();
  expect(editor.getSnapshot().hdrBusy).toBe(true);
  expect(editor.getSnapshot().hdrJob?.status).toBe('running');
  finish(job({ status: 'succeeded', result_id: 'late' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(old.getSnapshot().selectedId).toBe('a');
  vi.mocked(api.hdrJob).mockRejectedValueOnce(Object.assign(new Error('Job not found'), { status: 404 }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().hdrBusy).toBe(false);
  expect(editor.getSnapshot().hdrError).toMatch(/server may have restarted/i);
  expect(sessionStorage.getItem('raw-studio.hdr-job')).toBeNull();
});

it('keeps sources on failure, shows errors, and permits another merge', async () => {
  await editor.load();
  vi.mocked(api.startHDR).mockRejectedValueOnce(new Error('Another HDR job is active'));
  await editor.startHDR(request);
  expect(editor.getSnapshot().hdrError).toBe('Another HDR job is active');
  expect(editor.getSnapshot().hdrBusy).toBe(false);
  await editor.startHDR(request);
  vi.mocked(api.hdrJob).mockRejectedValueOnce(new Error('Offline'));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().hdrBusy).toBe(true);
  expect(editor.getSnapshot().hdrError).toContain('Retrying');
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'failed', error: 'Insufficient overlap' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().hdrBusy).toBe(false);
  expect(editor.getSnapshot().hdrError).toBe('Insufficient overlap');
  expect(editor.getSnapshot().images.map((image) => image.id)).toEqual(['a', 'b']);
});

it('cannot convert completed success into cancellation', async () => {
  await editor.load(); await editor.startHDR(request);
  vi.spyOn(api, 'cancelHDR').mockResolvedValue(job({ status: 'succeeded', result_id: 'result', progress: 1 }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'hdr'), photo('a'), photo('b')]);
  await editor.cancelHDR();
  expect(editor.getSnapshot().hdrJob?.status).toBe('succeeded');
  expect(editor.getSnapshot().selectedId).toBe('result');
});

it('ignores a result-list response after disposal', async () => {
  await editor.load(); await editor.startHDR(request);
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  let finish!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750); editor.dispose();
  finish([photo('result', 'hdr')]); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().selectedId).toBe('a');
  const calls = vi.mocked(api.hdrJob).mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.hdrJob).toHaveBeenCalledTimes(calls);
});

it('requests cooperative cancellation and ignores the older in-flight poll', async () => {
  await editor.load(); await editor.startHDR(request);
  let finish!: (job: HDRJob) => void;
  vi.mocked(api.hdrJob).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750);
  const cancel = vi.spyOn(api, 'cancelHDR').mockResolvedValue(job({ status: 'running', stage: 'Cancelling' }));
  await editor.cancelHDR();
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  expect(editor.getSnapshot().hdrCancelling).toBe(true);
  expect(editor.getSnapshot().hdrBusy).toBe(true);
  finish(job({ status: 'succeeded', result_id: 'stale' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().hdrJob?.stage).toBe('Cancelling');
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'cancelled', stage: 'Cancelled' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().hdrBusy).toBe(false);
  expect(editor.getSnapshot().hdrJob?.status).toBe('cancelled');
  expect(editor.getSnapshot().selectedId).toBe('a');
});

it('polls real job states, blocks conflicts, then selects the published HDR result', async () => {
  await editor.load();
  const remove = vi.spyOn(trashApi, 'remove'); const importing = vi.spyOn(api, 'import'); const exporting = vi.spyOn(api, 'export');
  await editor.startHDR(request);
  expect(api.startHDR).toHaveBeenCalledExactlyOnceWith(request);
  expect(editor.getSnapshot().hdrBusy).toBe(true);
  await editor.load(); await editor.select('b'); await editor.removeSelected();
  await editor.importFiles([new File(['raw'], 'c.CR2')]); await editor.exportImage('png', 95);
  editor.change({ exposure: 3 }); await editor.setBefore(true);
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
  expect(editor.getSnapshot().before).toBe(false);
  expect(remove).not.toHaveBeenCalled(); expect(importing).not.toHaveBeenCalled(); expect(exporting).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(800);
  expect(editor.getSnapshot().hdrJob).toMatchObject({ status: 'running', progress: 0.4 });
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'succeeded', progress: 1, stage: 'Complete', result_id: 'result' }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'hdr'), photo('a'), photo('b')]);
  await vi.advanceTimersByTimeAsync(800);
  expect(editor.getSnapshot().hdrBusy).toBe(false);
  expect(editor.getSnapshot().selectedId).toBe('result');
  expect(editor.getSnapshot().images.map((image) => image.id)).toEqual(['result', 'a', 'b']);
  expect(editor.getSnapshot().adjustments?.tone_mapping).toBe('reinhard');
  expect(api.preview).toHaveBeenLastCalledWith('result', defaults('hdr'), expect.any(AbortSignal));
});
