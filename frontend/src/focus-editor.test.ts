import { trashApi } from './trash-api';
// Mocked API/state integration. No real image processing or camera-quality claims.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { Editor } from './editor';
import { defaults, type FocusJob, type FocusRequest, type ImageRecord, type Preview } from './types';

const photo = (id: string, kind: ImageRecord['kind'] = 'original'): ImageRecord => ({ id, kind, filename: `${id}.${kind === 'focus' ? 'focus.tif' : 'png'}`, width: 100, height: 100, is_raw: false, created_at: '', adjustments: defaults(kind) });
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
const request: FocusRequest = { image_ids: ['a', 'b'], reference_id: 'b', align: true };
const job = (patch: Partial<FocusJob> = {}): FocusJob => ({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null, ...patch });
let editor: Editor;
beforeEach(() => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue(preview);
  vi.spyOn(api, 'startFocus').mockResolvedValue(job());
  vi.spyOn(api, 'focusJob').mockResolvedValue(job({ status: 'running', progress: 0.4, stage: 'Blending sharp regions' }));
  editor = new Editor();
});
afterEach(() => { editor.dispose(); vi.useRealTimers(); sessionStorage.clear(); });

it.each([
  { image_ids: ['a'] }, { image_ids: ['a', 'a'] }, { image_ids: ['a', 'missing'] },
  { image_ids: ['a', 'derived'] }, { reference_id: 'missing' }, { align: undefined },
  { image_ids: ['a', 'mismatch'] }, { image_ids: Array.from({ length: 13 }, (_, i) => String(i)) },
])('rejects invalid focus arguments before submission: %j', async patch => {
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b'), photo('derived', 'focus'), { ...photo('mismatch'), width: 200 }]);
  await editor.load(); await editor.startFocus({ ...request, ...patch } as FocusRequest);
  expect(api.startFocus).not.toHaveBeenCalled();
  expect(editor.getSnapshot().focusError).toBeTruthy();
});

it('excludes focus-derived records from HDR submissions too', async () => {
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', 'focus')]);
  const start = vi.spyOn(api, 'startHDR').mockResolvedValue(job());
  await editor.load(); await editor.startHDR({ ...request, exposure_evs: [-2, 0], deghost: 'off' });
  expect(start).not.toHaveBeenCalled();
});

it.each(['succeeded', 'failed', 'cancelled', 'restart404'] as const)('resumes focus before the locked library and restores editing after %s', async (status) => {
  sessionStorage.setItem('raw-studio.focus-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise(resolve => { finishList = resolve; }));
  const loading = editor.load();
  expect(editor.getSnapshot().focusBusy).toBe(true);
  await loading;
  expect(api.focusJob).toHaveBeenCalledExactlyOnceWith('job', expect.any(AbortSignal));
  expect(api.list).not.toHaveBeenCalled(); expect(api.preview).not.toHaveBeenCalled();
  if (status === 'restart404') vi.mocked(api.focusJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  else vi.mocked(api.focusJob).mockResolvedValue(job({ status, result_id: 'result', error: status === 'failed' ? 'Insufficient overlap' : null }));
  await vi.advanceTimersByTimeAsync(750);
  expect(api.list).toHaveBeenCalledOnce();
  const images = status === 'succeeded' ? [photo('result', 'focus'), photo('a'), photo('b')] : [photo('a'), photo('b')];
  finishList(images); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot()).toMatchObject({ images, selectedId: images[0].id, loading: false, focusBusy: false, focusCancelling: false, preview });
  expect(editor.getSnapshot().focusError).toEqual(status === 'failed' ? 'Insufficient overlap' : status === 'restart404' ? expect.stringMatching(/server may have restarted/i) : null);
  expect(sessionStorage.getItem('raw-studio.focus-job')).toBeNull();
  await editor.select('b'); expect(editor.getSnapshot().selectedId).toBe('b');
});

it('retries result retrieval if an immediately completed merge cannot yet be loaded', async () => {
  await editor.load();
  vi.mocked(api.startFocus).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  vi.mocked(api.list).mockRejectedValueOnce(new Error('Temporary network failure'));
  await editor.startFocus(request);
  expect(editor.getSnapshot().focusBusy).toBe(true);
  expect(editor.getSnapshot().focusError).toContain('Retrying');
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'focus'), photo('a'), photo('b')]);
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().selectedId).toBe('result');
  expect(editor.getSnapshot().focusBusy).toBe(false);
});

it('does not select or schedule a merge response received after disposal', async () => {
  await editor.load();
  let finish!: (job: FocusJob) => void;
  vi.mocked(api.startFocus).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const starting = editor.startFocus(request);
  await vi.advanceTimersByTimeAsync(0); editor.dispose();
  finish(job({ status: 'succeeded', result_id: 'late' })); await starting;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(api.focusJob).not.toHaveBeenCalled();
});

it.each(['succeeded', 'failed', 'cancelled', 'restart404'] as const)('ignores resumed terminal library responses after disposal: %s', async (status) => {
  sessionStorage.setItem('raw-studio.focus-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise((resolve) => { finishList = resolve; }));
  if (status === 'restart404') {
    vi.mocked(api.focusJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  } else {
    vi.mocked(api.focusJob).mockResolvedValue(job({ status, result_id: 'result' }));
  }
  const loading = editor.load();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.list).toHaveBeenCalledOnce();
  editor.dispose();
  const disposed = editor.getSnapshot();
  finishList([photo('result', 'focus'), photo('a'), photo('b')]);
  await loading;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot()).toBe(disposed);
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.focusJob).toHaveBeenCalledOnce();
});

it('ignores the initial resumed status response after disposal', async () => {
  sessionStorage.setItem('raw-studio.focus-job', 'job');
  let finish!: (job: FocusJob) => void;
  vi.mocked(api.focusJob).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const loading = editor.load();
  editor.dispose();
  const disposed = editor.getSnapshot();
  finish(job({ status: 'succeeded', result_id: 'result' }));
  await loading;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot()).toBe(disposed);
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.focusJob).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('raw-studio.focus-job')).toBe('job');
});

it('restores a cancelled preview after a failed merge instead of leaving it busy forever', async () => {
  await editor.load(); editor.change({ exposure: 1 });
  vi.spyOn(api, 'save').mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } });
  await editor.startFocus(request);
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'failed', error: 'Decode failed' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().previewBusy).toBe(false);
  expect(api.preview).toHaveBeenLastCalledWith('a', { ...defaults(), exposure: 1 }, expect.any(AbortSignal));
});

it('resumes a known job after page disposal, ignores old responses, and explains server restart', async () => {
  await editor.load(); await editor.startFocus(request);
  let finish!: (job: FocusJob) => void;
  vi.mocked(api.focusJob).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750);
  const old = editor; old.dispose();
  expect(sessionStorage.getItem('raw-studio.focus-job')).toBe('job');
  editor = new Editor(); await editor.load();
  expect(editor.getSnapshot().focusBusy).toBe(true);
  expect(editor.getSnapshot().focusJob?.status).toBe('running');
  finish(job({ status: 'succeeded', result_id: 'late' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(old.getSnapshot().selectedId).toBe('a');
  vi.mocked(api.focusJob).mockRejectedValueOnce(Object.assign(new Error('Job not found'), { status: 404 }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().focusBusy).toBe(false);
  expect(editor.getSnapshot().focusError).toMatch(/server may have restarted/i);
  expect(sessionStorage.getItem('raw-studio.focus-job')).toBeNull();
});

it('keeps sources on failure, shows errors, and permits another merge', async () => {
  await editor.load();
  vi.mocked(api.startFocus).mockRejectedValueOnce(new Error('Another Focus job is active'));
  await editor.startFocus(request);
  expect(editor.getSnapshot().focusError).toBe('Another Focus job is active');
  expect(editor.getSnapshot().focusBusy).toBe(false);
  await editor.startFocus(request);
  vi.mocked(api.focusJob).mockRejectedValueOnce(new Error('Offline'));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().focusBusy).toBe(true);
  expect(editor.getSnapshot().focusError).toContain('Retrying');
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'failed', error: 'Insufficient overlap' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().focusBusy).toBe(false);
  expect(editor.getSnapshot().focusError).toBe('Insufficient overlap');
  expect(editor.getSnapshot().images.map((image) => image.id)).toEqual(['a', 'b']);
});

it('cannot convert completed success into cancellation', async () => {
  await editor.load(); await editor.startFocus(request);
  vi.spyOn(api, 'cancelFocus').mockResolvedValue(job({ status: 'succeeded', result_id: 'result', progress: 1 }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'focus'), photo('a'), photo('b')]);
  await editor.cancelFocus();
  expect(editor.getSnapshot().focusJob?.status).toBe('succeeded');
  expect(editor.getSnapshot().selectedId).toBe('result');
});

it('ignores a result-list response after disposal', async () => {
  await editor.load(); await editor.startFocus(request);
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  let finish!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750); editor.dispose();
  finish([photo('result', 'focus')]); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().selectedId).toBe('a');
  const calls = vi.mocked(api.focusJob).mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.focusJob).toHaveBeenCalledTimes(calls);
});

it('requests cooperative cancellation and ignores the older in-flight poll', async () => {
  await editor.load(); await editor.startFocus(request);
  let finish!: (job: FocusJob) => void;
  vi.mocked(api.focusJob).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750);
  const cancel = vi.spyOn(api, 'cancelFocus').mockResolvedValue(job({ status: 'running', stage: 'Cancelling' }));
  await editor.cancelFocus();
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  expect(editor.getSnapshot().focusCancelling).toBe(true);
  expect(editor.getSnapshot().focusBusy).toBe(true);
  finish(job({ status: 'succeeded', result_id: 'stale' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().focusJob?.stage).toBe('Cancelling');
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'cancelled', stage: 'Cancelled' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().focusBusy).toBe(false);
  expect(editor.getSnapshot().focusJob?.status).toBe('cancelled');
  expect(editor.getSnapshot().selectedId).toBe('a');
});

it('stacks sources while blocking conflicting operations, then selects an ordinary editable focus result', async () => {
  await editor.load();
  const hdr = vi.spyOn(api, 'startHDR'); const remove = vi.spyOn(trashApi, 'remove');
  const importing = vi.spyOn(api, 'import'); const exporting = vi.spyOn(api, 'export');
  await editor.startFocus(request);
  expect(api.startFocus).toHaveBeenCalledExactlyOnceWith(request);
  expect(editor.getSnapshot().focusBusy).toBe(true);
  await editor.startHDR({ ...request, exposure_evs: [-2, 0], deghost: 'off' });
  await editor.startFocus(request); await editor.load(); await editor.select('b'); await editor.removeSelected();
  await editor.importFiles([new File(['data'], 'c.png')]); await editor.exportImage('png', 95);
  editor.change({ exposure: 3 }); await editor.setBefore(true); editor.undo(); editor.redo();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', before: false, adjustments: { exposure: 0 } });
  for (const call of [hdr, remove, importing, exporting]) expect(call).not.toHaveBeenCalled();
  expect(api.startFocus).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().focusJob).toMatchObject({ status: 'running', progress: 0.4 });
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'succeeded', progress: 1, result_id: 'result' }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'focus'), photo('a'), photo('b')]);
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot()).toMatchObject({ focusBusy: false, selectedId: 'result', adjustments: { tone_mapping: 'none' } });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['result', 'a', 'b']);
  expect(api.preview).toHaveBeenLastCalledWith('result', defaults('focus'), expect.any(AbortSignal));
  editor.change({ exposure: 1 });
  expect(editor.getSnapshot().adjustments?.exposure).toBe(1);
});
