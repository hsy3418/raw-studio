import { trashApi } from './trash-api';
// Mocked API integration: this exercises state, not real burst processing.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { Editor } from './editor';
import { defaults, type NoiseJob, type NoiseRequest, type ImageRecord, type Preview } from './types';

const photo = (id: string, kind: ImageRecord['kind'] = 'original'): ImageRecord => ({ id, kind, filename: `${id}.${kind === 'noise' ? 'noise.tif' : 'png'}`, width: 100, height: 100, is_raw: false, created_at: '', adjustments: defaults(kind) });
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
const request: NoiseRequest = { image_ids: ['a', 'b'], reference_id: 'b', align: true };
const job = (patch: Partial<NoiseJob> = {}): NoiseJob => ({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null, ...patch });
let editor: Editor;
beforeEach(() => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue(preview);
  vi.spyOn(api, 'startNoise').mockResolvedValue(job());
  vi.spyOn(api, 'noiseJob').mockResolvedValue(job({ status: 'running', progress: 0.4, stage: 'Combining repeated exposures' }));
  editor = new Editor();
});
afterEach(() => { editor.dispose(); vi.useRealTimers(); sessionStorage.clear(); });

it.each([
  { image_ids: ['a'] }, { image_ids: ['a', 'a'] }, { image_ids: ['a', 'missing'] },
  { image_ids: ['a', 'derived'] }, { reference_id: 'missing' }, { align: undefined },
  { image_ids: ['a', 'mismatch'], reference_id: 'a' }, { image_ids: Array.from({ length: 13 }, (_, i) => String(i)) },
])('rejects invalid noise arguments before submission: %j', async patch => {
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b'), photo('derived', 'noise'), { ...photo('mismatch'), width: 200 }]);
  await editor.load(); await editor.startNoise({ ...request, ...patch } as NoiseRequest);
  expect(api.startNoise).not.toHaveBeenCalled();
  expect(editor.getSnapshot().noiseError).toBeTruthy();
});

it.each(['succeeded', 'failed', 'cancelled', 'restart404'] as const)('resumes noise before the locked library and restores editing after %s', async (status) => {
  sessionStorage.setItem('raw-studio.noise-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise(resolve => { finishList = resolve; }));
  const loading = editor.load();
  expect(editor.getSnapshot().noiseBusy).toBe(true);
  await loading;
  expect(api.noiseJob).toHaveBeenCalledExactlyOnceWith('job', expect.any(AbortSignal));
  expect(api.list).not.toHaveBeenCalled(); expect(api.preview).not.toHaveBeenCalled();
  if (status === 'restart404') vi.mocked(api.noiseJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  else vi.mocked(api.noiseJob).mockResolvedValue(job({ status, result_id: 'result', error: status === 'failed' ? 'Insufficient overlap' : null }));
  await vi.advanceTimersByTimeAsync(750);
  expect(api.list).toHaveBeenCalledOnce();
  const images = status === 'succeeded' ? [photo('result', 'noise'), photo('a'), photo('b')] : [photo('a'), photo('b')];
  finishList(images); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot()).toMatchObject({ images, selectedId: images[0].id, loading: false, noiseBusy: false, noiseCancelling: false, preview });
  expect(editor.getSnapshot().noiseError).toEqual(status === 'failed' ? 'Insufficient overlap' : status === 'restart404' ? expect.stringMatching(/server may have restarted/i) : null);
  expect(sessionStorage.getItem('raw-studio.noise-job')).toBeNull();
  await editor.select('b'); expect(editor.getSnapshot().selectedId).toBe('b');
});

it('requests cooperative cancellation and ignores the older in-flight poll', async () => {
  await editor.load(); await editor.startNoise(request);
  let finish!: (job: NoiseJob) => void;
  vi.mocked(api.noiseJob).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(750);
  const cancel = vi.spyOn(api, 'cancelNoise').mockResolvedValue(job({ status: 'running', stage: 'Cancelling' }));
  await editor.cancelNoise();
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  expect(editor.getSnapshot().noiseCancelling).toBe(true);
  expect(editor.getSnapshot().noiseBusy).toBe(true);
  finish(job({ status: 'succeeded', result_id: 'stale' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().noiseJob?.stage).toBe('Cancelling');
  vi.mocked(api.noiseJob).mockResolvedValue(job({ status: 'cancelled', stage: 'Cancelled' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().noiseBusy).toBe(false);
  expect(editor.getSnapshot().noiseJob?.status).toBe('cancelled');
  expect(editor.getSnapshot().selectedId).toBe('a');
});

it('does not select or schedule a merge response received after disposal', async () => {
  await editor.load();
  let finish!: (job: NoiseJob) => void;
  vi.mocked(api.startNoise).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const starting = editor.startNoise(request);
  await vi.advanceTimersByTimeAsync(0); editor.dispose();
  finish(job({ status: 'succeeded', result_id: 'late' })); await starting;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(api.noiseJob).not.toHaveBeenCalled();
});

it.each(['succeeded', 'failed', 'cancelled', 'restart404'] as const)('ignores resumed terminal library responses after disposal: %s', async (status) => {
  sessionStorage.setItem('raw-studio.noise-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise((resolve) => { finishList = resolve; }));
  if (status === 'restart404') {
    vi.mocked(api.noiseJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  } else {
    vi.mocked(api.noiseJob).mockResolvedValue(job({ status, result_id: 'result' }));
  }
  const loading = editor.load();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.list).toHaveBeenCalledOnce();
  editor.dispose();
  const disposed = editor.getSnapshot();
  finishList([photo('result', 'noise'), photo('a'), photo('b')]);
  await loading;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot()).toBe(disposed);
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.noiseJob).toHaveBeenCalledOnce();
});

it('ignores the initial resumed status response after disposal', async () => {
  sessionStorage.setItem('raw-studio.noise-job', 'job');
  let finish!: (job: NoiseJob) => void;
  vi.mocked(api.noiseJob).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const loading = editor.load();
  editor.dispose();
  const disposed = editor.getSnapshot();
  finish(job({ status: 'succeeded', result_id: 'result' }));
  await loading;
  await vi.advanceTimersByTimeAsync(5000);
  expect(editor.getSnapshot()).toBe(disposed);
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.noiseJob).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('raw-studio.noise-job')).toBe('job');
});

it('retries result retrieval if an immediately completed merge cannot yet be loaded', async () => {
  await editor.load();
  vi.mocked(api.startNoise).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  vi.mocked(api.list).mockRejectedValueOnce(new Error('Temporary network failure'));
  await editor.startNoise(request);
  expect(editor.getSnapshot().noiseBusy).toBe(true);
  expect(editor.getSnapshot().noiseError).toContain('Retrying');
  vi.mocked(api.noiseJob).mockResolvedValue(job({ status: 'succeeded', result_id: 'result' }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'noise'), photo('a'), photo('b')]);
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().selectedId).toBe('result');
  expect(editor.getSnapshot().noiseBusy).toBe(false);
});

it('keeps sources on failure, shows errors, and permits another merge', async () => {
  await editor.load();
  vi.mocked(api.startNoise).mockRejectedValueOnce(new Error('Another Noise job is active'));
  await editor.startNoise(request);
  expect(editor.getSnapshot().noiseError).toBe('Another Noise job is active');
  expect(editor.getSnapshot().noiseBusy).toBe(false);
  await editor.startNoise(request);
  vi.mocked(api.noiseJob).mockRejectedValueOnce(new Error('Offline'));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().noiseBusy).toBe(true);
  expect(editor.getSnapshot().noiseError).toContain('Retrying');
  vi.mocked(api.noiseJob).mockResolvedValue(job({ status: 'failed', error: 'Insufficient overlap' }));
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().noiseBusy).toBe(false);
  expect(editor.getSnapshot().noiseError).toBe('Insufficient overlap');
  expect(editor.getSnapshot().images.map((image) => image.id)).toEqual(['a', 'b']);
});

it.each([true, false])('flushes pending edits before stacking and recovers preview on save failure: %s', async success => {
  await editor.load(); editor.change({ exposure: 1 });
  const save = vi.spyOn(api, 'save');
  if (success) save.mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } });
  else save.mockRejectedValue(new Error('Disk full'));
  await editor.startNoise(request);
  expect(save).toHaveBeenCalledWith('a', expect.objectContaining({ exposure: 1 }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: defaults() });
  if (success) {
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.startNoise).mock.invocationCallOrder[0]);
  } else {
    expect(api.startNoise).not.toHaveBeenCalled();
    expect(editor.getSnapshot()).toMatchObject({ noiseBusy: false, previewBusy: false });
    expect(editor.getSnapshot().noiseError).toMatch(/Save your pending edits/);
  }
});

it('keeps tracking and allows cancellation retry when the cancel request fails', async () => {
  await editor.load(); await editor.startNoise(request);
  const cancel = vi.spyOn(api, 'cancelNoise').mockRejectedValueOnce(new Error('Offline'));
  await editor.cancelNoise();
  expect(editor.getSnapshot()).toMatchObject({ noiseBusy: true, noiseCancelling: false, noiseError: 'Cancellation not confirmed: Offline' });
  await vi.advanceTimersByTimeAsync(750);
  expect(api.noiseJob).toHaveBeenCalledOnce();
  cancel.mockResolvedValue(job({ status: 'cancelled' })); await editor.cancelNoise();
  expect(editor.getSnapshot().noiseBusy).toBe(false);
});

it.each(['noise', 'hdr', 'focus'] as const)('blocks every conflicting operation while %s is active', async mode => {
  await editor.load();
  const hdr = vi.spyOn(api, 'startHDR').mockResolvedValue(job());
  const focus = vi.spyOn(api, 'startFocus').mockResolvedValue(job());
  const remove = vi.spyOn(trashApi, 'remove'); const importing = vi.spyOn(api, 'import');
  const exporting = vi.spyOn(api, 'export');
  const hdrRequest = { ...request, exposure_evs: [-2, 0], deghost: 'off' as const };
  if (mode === 'noise') await editor.startNoise(request);
  else if (mode === 'hdr') await editor.startHDR(hdrRequest);
  else await editor.startFocus(request);
  vi.mocked(api.startNoise).mockClear(); hdr.mockClear(); focus.mockClear();
  vi.mocked(api.list).mockClear(); vi.mocked(api.preview).mockClear();
  await editor.startNoise(request); await editor.startHDR(hdrRequest); await editor.startFocus(request);
  await editor.load(); await editor.select('b'); await editor.removeSelected();
  await editor.importFiles([new File(['data'], 'c.png')]); await editor.exportImage('png', 95);
  editor.change({ exposure: 3 }); await editor.setBefore(true); editor.undo(); editor.redo(); await editor.retryPreview();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', before: false, adjustments: { exposure: 0 } });
  for (const call of [api.startNoise, hdr, focus, remove, importing, exporting, api.list, api.preview]) expect(call).not.toHaveBeenCalled();
});

it.each(['jpeg', 'png'] as const)('exports restored noise results through ordinary %s editing/export', async format => {
  const adjustments = { ...defaults('noise'), exposure: 0.75 };
  vi.mocked(api.list).mockResolvedValue([{ ...photo('result', 'noise'), adjustments }, photo('a'), photo('b')]);
  await editor.load();
  const exportImage = vi.spyOn(api, 'export').mockResolvedValue(new Blob(['mock display export']));
  const output = await editor.exportImage(format, 95);
  expect(exportImage).toHaveBeenCalledExactlyOnceWith('result', adjustments, format, 95, 'result');
  expect(output?.filename).toBe(`result.noise-edited.${format === 'jpeg' ? 'jpg' : 'png'}`);
  expect(editor.getSnapshot().images).toHaveLength(3);
});

it('stacks repeated originals with progress and selects an ordinary editable noise result', async () => {
  await editor.load(); await editor.startNoise(request);
  expect(api.startNoise).toHaveBeenCalledExactlyOnceWith(request);
  expect(editor.getSnapshot().noiseBusy).toBe(true);
  expect(sessionStorage.getItem('raw-studio.noise-job')).toBe('job');
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot().noiseJob).toMatchObject({ status: 'running', progress: 0.4 });
  vi.mocked(api.noiseJob).mockResolvedValue(job({ status: 'succeeded', progress: 1, result_id: 'result' }));
  vi.mocked(api.list).mockResolvedValue([photo('result', 'noise'), photo('a'), photo('b')]);
  await vi.advanceTimersByTimeAsync(750);
  expect(editor.getSnapshot()).toMatchObject({ noiseBusy: false, selectedId: 'result', adjustments: { tone_mapping: 'none' } });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['result', 'a', 'b']);
  expect(api.preview).toHaveBeenLastCalledWith('result', defaults('noise'), expect.any(AbortSignal));
  expect(sessionStorage.getItem('raw-studio.noise-job')).toBeNull();
  editor.change({ exposure: 1 });
  expect(editor.getSnapshot().adjustments?.exposure).toBe(1);
});
