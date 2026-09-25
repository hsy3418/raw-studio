import { trashApi } from './trash-api';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api } from './api';
import { defaults, type ImageRecord } from './types';
const photo = (id: string, generation?: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults(), ...(generation ? { source: { kind: 'linked', folder_id: 'disk', relative_path: id, generation } } : {}) });
let editor: Editor;
beforeEach(async () => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b'), photo('c')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'pixels', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
  editor = new Editor(); await editor.load();
});
afterEach(() => { editor.dispose(); vi.restoreAllMocks(); vi.useRealTimers(); });
it.each(['unrelated', 'cancelled', 'identical'] as const)('resumes interrupted debounce work after an %s apply without extra history or target previews', async outcome => {
  vi.mocked(api.preview).mockImplementation(async (_id, adjustments) => ({ image: `exposure:${adjustments.exposure}`, width: 100, height: 80,
    histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } }));
  await editor.retryPreview();
  vi.mocked(api.preview).mockClear();
  editor.change({ exposure: 2 });
  const apply = vi.spyOn(api, 'applyEdits').mockImplementation(async (id, body) => ({ image: { ...photo(id), adjustments: { ...body.base_adjustments, exposure: 2 } }, changed: true }));
  const pending = editor.applyEdits(outcome === 'unrelated' ? ['b', 'c'] : ['a'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 2 } } });
  if (outcome === 'cancelled') editor.cancelEditApply();
  await pending;
  await vi.advanceTimersByTimeAsync(1000);
  expect.soft(editor.getSnapshot().preview?.image).toBe('exposure:2');
  expect.soft(editor.getSnapshot().previewBusy).toBe(false);
  expect.soft(api.preview).toHaveBeenCalledTimes(1);
  expect.soft(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual(['a']);
  expect.soft(api.save).toHaveBeenCalledTimes(outcome === 'identical' ? 0 : 1);
  expect.soft(editor.getSnapshot().saveStatus).toBe('Saved locally');
  expect(apply).toHaveBeenCalledTimes(outcome === 'cancelled' ? 0 : outcome === 'unrelated' ? 2 : 1);
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
  expect(editor.getSnapshot().canUndo).toBe(false);
});
it('aborts an in-flight active preview during apply and ignores its late result after resuming only the active draft', async () => {
  const initial = editor.getSnapshot().preview!;
  let finishOld!: (value: typeof initial) => void;
  let finishNew!: (value: typeof initial) => void;
  vi.mocked(api.preview).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  editor.change({ exposure: 2 });
  await vi.advanceTimersByTimeAsync(250);
  const oldSignal = vi.mocked(api.preview).mock.calls[1][2]!;
  let finishApply!: (value: { image: ImageRecord; changed: boolean }) => void;
  vi.spyOn(api, 'applyEdits').mockImplementationOnce(() => new Promise(resolve => { finishApply = resolve; }));
  const pending = editor.applyEdits(['b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 3 } } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(oldSignal.aborted).toBe(true);
  expect(api.preview).toHaveBeenCalledTimes(2);
  expect(api.save).not.toHaveBeenCalled();
  finishApply({ image: { ...photo('b'), adjustments: { ...defaults(), exposure: 3 } }, changed: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(api.preview).toHaveBeenCalledTimes(3);
  expect(api.preview).toHaveBeenLastCalledWith('a', expect.objectContaining({ exposure: 2 }), expect.any(AbortSignal));
  // A slow resumed render must not postpone the unrelated interrupted autosave.
  await vi.advanceTimersByTimeAsync(700);
  expect(api.save).toHaveBeenCalledTimes(1);
  finishNew({ ...initial, image: 'current exposure:2' }); await pending;
  finishOld({ ...initial, image: 'obsolete response' }); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().preview?.image).toBe('current exposure:2');
  expect(editor.getSnapshot().previewBusy).toBe(false);
});
it.each(['replacement', 'deletion', 'disposal'] as const)('does not resume interrupted work for an obsolete active session after %s', async transition => {
  editor.change({ exposure: 2 });
  let finish!: (value: { image: ImageRecord; changed: boolean }) => void;
  vi.spyOn(api, 'applyEdits').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = editor.applyEdits(['b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 3 } } });
  await vi.advanceTimersByTimeAsync(0);
  const controller = editor as unknown as { restoreSessions(images: ImageRecord[]): void; emit(patch: { images: ImageRecord[] }): void };
  if (transition === 'replacement') { const replacement = photo('a', 'replacement'); controller.restoreSessions([replacement]); controller.emit({ images: [replacement, photo('b')] }); }
  else if (transition === 'deletion') controller.emit({ images: [photo('b')] });
  else editor.dispose();
  const state = editor.getSnapshot();
  finish({ image: { ...photo('b'), adjustments: { ...defaults(), exposure: 3 } }, changed: true }); await pending;
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.preview).toHaveBeenCalledTimes(1);
  expect(api.save).not.toHaveBeenCalled();
  if (transition === 'disposal') expect(editor.getSnapshot()).toBe(state);
});
it.each((['replacement', 'deletion', 'disposal'] as const).flatMap(transition => [false, true].map(reject => ({ transition, reject }))))('fences resumed preview publication and autosave after $transition during the render await (reject=$reject)', async ({ transition, reject }) => {
  const initial = editor.getSnapshot().preview!;
  let finish!: (value: typeof initial) => void;
  let fail!: (error: Error) => void;
  vi.mocked(api.preview).mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  editor.change({ exposure: 2 });
  vi.spyOn(api, 'applyEdits').mockResolvedValue({ image: { ...photo('b'), adjustments: { ...defaults(), exposure: 3 } }, changed: true });
  const pending = editor.applyEdits(['b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 3 } } });
  await vi.advanceTimersByTimeAsync(0);
  expect(api.preview).toHaveBeenCalledTimes(2);
  const controller = editor as unknown as { emit(patch: { images: ImageRecord[] }): void };
  // A catalog publication can precede session restoration: check the generation itself.
  if (transition === 'replacement') controller.emit({ images: [photo('a', 'replacement'), photo('b')] });
  else if (transition === 'deletion') controller.emit({ images: [photo('b')] });
  else editor.dispose();
  const state = editor.getSnapshot();
  if (reject) fail(new Error('Obsolete preview failure')); else finish({ ...initial, image: 'obsolete resumed preview' });
  await pending;
  await vi.advanceTimersByTimeAsync(1000);
  expect(editor.getSnapshot()).toBe(state);
  expect(api.save).not.toHaveBeenCalled();
});
it.each(['blocked unrelated', 'failed target', 'settled failed save'] as const)('does not turn interrupted work into an automatic retry of a %s write', async outcome => {
  editor.change({ exposure: 2 });
  if (outcome !== 'failed target') {
    vi.mocked(api.save).mockRejectedValueOnce(Object.assign(new Error('Save rejected'), { status: outcome === 'blocked unrelated' ? 409 : 422 }));
    expect(await editor.flush()).toBe(false);
    if (outcome === 'blocked unrelated') editor.change({ contrast: 4 });
  }
  const apply = vi.spyOn(api, 'applyEdits');
  if (outcome === 'failed target') apply.mockRejectedValueOnce(Object.assign(new Error('Cannot apply'), { status: 422 }));
  else apply.mockResolvedValueOnce({ image: { ...photo('b'), adjustments: { ...defaults(), exposure: 3 } }, changed: true });
  await editor.applyEdits([outcome === 'failed target' ? 'a' : 'b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 3 } } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledTimes(outcome === 'failed target' ? 0 : 1);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  expect(editor.getSnapshot().previewBusy).toBe(false);
  if (outcome === 'blocked unrelated') {
    expect(await editor.flush()).toBe(false);
    expect(editor.getSnapshot().saveStatus).toBe('Save failed');
  }
});
it.each(['succeeded', 'cancelled', 'unchanged'] as const)('does not retry an active writer rejected while an unrelated apply waits (%s)', async outcome => {
  let rejectSave!: (error: Error) => void;
  vi.mocked(api.save).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
  editor.change({ exposure: 2 });
  const saving = editor.flush();
  const exposure = outcome === 'unchanged' ? 0 : 3;
  const apply = vi.spyOn(api, 'applyEdits').mockResolvedValue({ image: { ...photo('b'), adjustments: { ...defaults(), exposure } }, changed: outcome !== 'unchanged' });
  const pending = editor.applyEdits(['b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure } } });
  await vi.advanceTimersByTimeAsync(0);
  expect(apply).not.toHaveBeenCalled();
  if (outcome === 'cancelled') editor.cancelEditApply();
  rejectSave(Object.assign(new Error('Save rejected'), { status: 422 }));
  expect(await saving).toBe(false);
  expect((await pending)?.results.map(result => result.status)).toEqual([outcome === 'cancelled' ? 'skipped' : outcome]);
  expect(apply).toHaveBeenCalledTimes(outcome === 'cancelled' ? 0 : 1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  expect(editor.getSnapshot().saveStatus).toBe('Save failed');
  expect(editor.hasUnsaved()).toBe(true);
  expect(editor.getSnapshot().writeIssues).toEqual([]);
  // A definite rejection keeps the draft/history and still permits an explicit save.
  expect(await editor.flush()).toBe(true);
  expect(api.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ exposure: 2 }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: defaults() });
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
  expect(editor.getSnapshot().canUndo).toBe(false);
});
it('guards ordinary frontend saves with the last persisted snapshot, draining delayed writes in order', async () => {
  vi.mocked(api.save).mockRestore();
  let finish!: (r: Response) => void;
  const fetchMock = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockImplementation(async (_url: string, init: RequestInit) => new Response(JSON.stringify({ ...photo('a'), adjustments: JSON.parse(init.body as string).adjustments })));
  vi.stubGlobal('fetch', fetchMock);
  editor.change({ exposure: 1 });
  const saving = editor.flush();
  editor.change({ contrast: 12 });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ adjustments: { ...defaults(), exposure: 1 }, expected_generation: null, expected_adjustments: defaults() });
  finish(new Response(JSON.stringify({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } })));
  expect(await saving).toBe(true);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ expected_adjustments: { exposure: 1, contrast: 0 }, adjustments: { exposure: 1, contrast: 12 } });
});
it('applies explicit targets sequentially from dirty live bases, records one undo, and leaves no-op history alone', async () => {
  editor.change({ exposure: 2 });
  const apply = vi.spyOn(api, 'applyEdits').mockImplementation(async (id, body) => ({ image: { ...photo(id), adjustments: { ...body.base_adjustments, ...body.transfer.categories.light } }, changed: body.base_adjustments.contrast !== 20 }));
  const transfer = { format: 'raw-studio-edit-transfer' as const, version: 1 as const, categories: { light: { contrast: 20, highlights: 0, shadows: 0 } } };
  const result = await editor.applyEdits(['a', 'b'], transfer);
  expect(result?.results.map(item => item.status)).toEqual(['succeeded', 'succeeded']);
  expect(apply.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
  expect(apply.mock.calls[0][1]).toMatchObject({ expected_generation: null, expected_adjustments: { exposure: 0 }, base_adjustments: { exposure: 2 } });
  expect(api.save).not.toHaveBeenCalled();
  expect(editor.getSnapshot().adjustments).toMatchObject({ exposure: 2, contrast: 20 });
  await editor.applyEdits(['a'], transfer);
  expect(editor.getSnapshot().editBatch?.results[0].status).toBe('unchanged');
  editor.undo(); expect(editor.getSnapshot().adjustments).toMatchObject({ exposure: 2, contrast: 0 });
  editor.redo(); expect(editor.getSnapshot().adjustments?.contrast).toBe(20);
  expect(api.preview).toHaveBeenCalledTimes(2);
});
it('reserves before awaiting writers, blocks competing mutations, freezes input and cancels after the current request', async () => {
  let finishSave!: (image: ImageRecord) => void;
  vi.mocked(api.save).mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
  editor.change({ exposure: 1 }); const saving = editor.flush();
  const transfer = { format: 'raw-studio-edit-transfer' as const, version: 1 as const, categories: { exposure: { exposure: 3 } } };
  let finishApply!: (result: { image: ImageRecord; changed: boolean }) => void;
  const apply = vi.spyOn(api, 'applyEdits').mockImplementationOnce(() => new Promise(resolve => { finishApply = resolve; }));
  const remove = vi.spyOn(trashApi, 'remove'); const importing = vi.spyOn(api, 'import'); const stack = vi.spyOn(api, 'startHDR');
  const pending = editor.applyEdits(['a', 'b'], transfer);
  transfer.categories.exposure.exposure = 9;
  editor.change({ exposure: 4 }); editor.undo(); editor.redo();
  await editor.select('b'); await editor.removeSelected(); await editor.importFiles([new File(['x'], 'x.jpg')]);
  await editor.startHDR({ image_ids: ['a', 'b'], reference_id: 'a', exposure_evs: [-1, 1], align: false, deghost: 'off' });
  expect(editor.getSnapshot().adjustments?.exposure).toBe(1);
  expect(remove).not.toHaveBeenCalled(); expect(importing).not.toHaveBeenCalled(); expect(stack).not.toHaveBeenCalled();
  expect(await editor.flush()).toBe(false);
  expect(apply).not.toHaveBeenCalled();
  finishSave({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } }); await saving; await vi.advanceTimersByTimeAsync(0);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0][1]).toMatchObject({ expected_adjustments: { exposure: 1 }, transfer: { categories: { exposure: { exposure: 3 } } } });
  editor.cancelEditApply();
  finishApply({ image: { ...photo('a'), adjustments: { ...defaults(), exposure: 3 } }, changed: true });
  expect((await pending)?.results.map(item => item.status)).toEqual(['succeeded', 'skipped']);
  expect(apply).toHaveBeenCalledTimes(1);
});
it('retains dirty bases on partial failure and reconciles unknown writes without pretending visible means durable', async () => {
  editor.change({ exposure: 2 });
  const transfer = { format: 'raw-studio-edit-transfer' as const, version: 1 as const, categories: { light: { contrast: 20, highlights: 0, shadows: 0 } } };
  const apply = vi.spyOn(api, 'applyEdits').mockRejectedValueOnce(new Error('Connection lost after publish'))
    .mockRejectedValueOnce(Object.assign(new Error('Lens does not apply to b'), { status: 422 }))
    .mockResolvedValueOnce({ image: { ...photo('c'), adjustments: { ...defaults(), contrast: 20 } }, changed: true });
  const read = vi.spyOn(api, 'image').mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 2, contrast: 20 } });
  const batch = await editor.applyEdits(['a', 'b', 'c'], transfer);
  expect(batch?.results.map(item => item.status)).toEqual(['uncertain', 'failed', 'succeeded']);
  expect(batch?.results[1].message).toBe('Lens does not apply to b');
  expect(read).toHaveBeenCalledWith('a');
  expect(editor.getSnapshot().adjustments).toMatchObject({ exposure: 2, contrast: 0 });
  expect(editor.hasUnsaved()).toBe(true);
  expect(await editor.flush()).toBe(false);
  await editor.applyEdits(['a'], transfer);
  expect(apply).toHaveBeenCalledTimes(3);
  expect(api.save).not.toHaveBeenCalled();
  expect(await editor.recoverWrite('a')).toBe(true);
  expect(api.save).toHaveBeenCalledWith('a', expect.objectContaining({ exposure: 2, contrast: 0 }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: expect.objectContaining({ exposure: 2, contrast: 20 }) });
  expect(editor.getSnapshot().editBatch?.results[0]).toMatchObject({ status: 'uncertain', message: expect.stringContaining('preserved draft was saved') });
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
it.each(['select', 'folder batch', 'startup', 'browsing'] as const)('keeps a clean unresolved target honestly labelled through %s activation, copy and comparison', async activation => {
  const apply = vi.spyOn(api, 'applyEdits').mockRejectedValueOnce(new Error('Apply acknowledgement lost'));
  const read = vi.spyOn(api, 'image').mockResolvedValue({ ...photo('b'), adjustments: { ...defaults(), exposure: 3 } });
  await editor.applyEdits(['b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 3 } } });
  expect.soft(editor.copyCandidate(['b'])?.sourceLabel).toBe('b.CR2 · Save failed');
  expect.soft(editor.comparisonSnapshot(['a', 'b'])?.[1].editState).toBe('unsaved');
  expect(editor.comparisonSnapshot(['a', 'b'])?.[1].adjustments).toEqual(defaults());
  if (activation === 'select') await editor.select('b');
  else if (activation === 'folder batch') {
    vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
    await editor.addFolderPhotos('disk', ['b']); await editor.developFolderBatch();
  } else {
    // Recreate startup/catalog restoration with an already retained unresolved session.
    vi.mocked(api.list).mockResolvedValue([photo('b'), photo('a'), photo('c')]);
    const controller = editor as unknown as { emit(patch: { selectedId?: null; loading?: boolean; hdrBusy?: boolean }): void };
    controller.emit({ selectedId: null, loading: true, hdrBusy: activation === 'browsing' });
    if (activation === 'browsing') await editor.loadLibraryForBrowsing(); else await editor.load();
    controller.emit({ hdrBusy: false });
  }
  expect(editor.getSnapshot().selectedId).toBe('b');
  expect.soft(editor.getSnapshot().saveStatus).toBe('Save failed');
  expect(editor.getSnapshot().adjustments).toEqual(defaults());
  expect(editor.getSnapshot().canUndo).toBe(false); expect(editor.getSnapshot().canRedo).toBe(false);
  expect(editor.getSnapshot().writeIssues).toEqual([expect.objectContaining({ id: 'b', kind: 'uncertain' })]);
  expect(await editor.flush()).toBe(false);
  await vi.advanceTimersByTimeAsync(1000); expect(api.save).not.toHaveBeenCalled();
  // Subsequent edits and undo retain the unresolved marker and the live history.
  editor.change({ exposure: 2 }); editor.change({ contrast: 4 }); editor.undo();
  expect.soft(editor.getSnapshot().saveStatus).toBe('Save failed');
  const draft = structuredClone(editor.getSnapshot().adjustments);
  await vi.advanceTimersByTimeAsync(1000); expect(api.save).not.toHaveBeenCalled();
  expect(editor.getSnapshot().canUndo).toBe(true); expect(editor.getSnapshot().canRedo).toBe(true);
  let finish!: (value: ImageRecord) => void;
  vi.mocked(api.save).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const recovering = editor.recoverWrite('b'); await vi.advanceTimersByTimeAsync(0);
  expect.soft(editor.getSnapshot().saveStatus).toBe('Save failed');
  expect(editor.getSnapshot().writeIssues).toHaveLength(1);
  finish({ ...photo('b'), adjustments: draft! }); expect(await recovering).toBe(true);
  expect(api.save).toHaveBeenCalledWith('b', draft, { expected_record_token: 'b', expected_generation: null, expected_adjustments: expect.objectContaining({ exposure: 3 }) });
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
  expect(editor.copyCandidate(['b'])?.sourceLabel).toBe('b.CR2 · Saved edits');
  expect(editor.comparisonSnapshot(['a', 'b'])?.[1].editState).toBe('saved');
  expect(editor.getSnapshot().writeIssues).toEqual([]);
  expect(editor.getSnapshot().canUndo).toBe(true); expect(editor.getSnapshot().canRedo).toBe(true);
  expect(read).toHaveBeenCalledTimes(2); expect(apply).toHaveBeenCalledTimes(1);
});
it('keeps ordinary 503 saves failed and blocks automatic retries until explicit guarded recovery', async () => {
  vi.mocked(api.save).mockRejectedValueOnce(Object.assign(new Error('fsync failed'), { status: 503 }));
  vi.spyOn(api, 'image').mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } });
  editor.change({ exposure: 2 });
  expect(await editor.flush()).toBe(false);
  expect(editor.getSnapshot().saveStatus).toBe('Save failed');
  expect(editor.getSnapshot().writeIssues[0].kind).toBe('uncertain');
  await vi.advanceTimersByTimeAsync(1000); expect(await editor.flush()).toBe(false);
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(await editor.recoverWrite('a')).toBe(true);
  expect(editor.getSnapshot().writeIssues).toEqual([]);
  expect(api.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ exposure: 2 }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: expect.objectContaining({ exposure: 2 }) });
});
it('does not add a history step for a live no-op even when publishing the dirty base changes persisted metadata', async () => {
  editor.change({ exposure: 2 }); editor.change({ contrast: 3 }); editor.undo();
  vi.spyOn(api, 'applyEdits').mockResolvedValue({ image: { ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }, changed: true });
  const batch = await editor.applyEdits(['a'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 2 } } });
  expect(batch?.results[0].status).toBe('unchanged');
  expect(editor.getSnapshot().canRedo).toBe(true);
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
it('rejects a save acknowledgement from a replaced generation instead of blessing the old draft', async () => {
  vi.mocked(api.save).mockResolvedValueOnce(photo('a', 'replacement'));
  vi.spyOn(api, 'image').mockResolvedValue(photo('a', 'replacement'));
  editor.change({ exposure: 2 });
  expect(await editor.flush()).toBe(false);
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  expect(editor.getSnapshot().images[0].source).toBeUndefined();
  expect(editor.hasUnsaved()).toBe(true);
});
it('settles an unrelated active writer before applying Library targets and resumes its newer dirty draft afterward', async () => {
  let finish!: (value: ImageRecord) => void;
  vi.mocked(api.save).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  editor.change({ exposure: 1 }); const saving = editor.flush(); editor.change({ exposure: 2 });
  const concurrentWaiter = editor.flush();
  const apply = vi.spyOn(api, 'applyEdits').mockResolvedValue({ image: { ...photo('b'), adjustments: { ...defaults(), exposure: 3 } }, changed: true });
  const pending = editor.applyEdits(['b'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 3 } } });
  await vi.advanceTimersByTimeAsync(0);
  expect(apply).not.toHaveBeenCalled();
  finish({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } });
  expect(await saving).toBe(false); expect(await concurrentWaiter).toBe(false); await pending;
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  expect(editor.getSnapshot().saveStatus).toBe('Unsaved changes');
  expect(apply).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(700);
  expect(api.save).toHaveBeenCalledTimes(2);
  expect(api.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ exposure: 2 }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: expect.objectContaining({ exposure: 1 }) });
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
});
it('keeps a failed recovery unresolved and reads back that new uncertain attempt, including generation replacement', async () => {
  vi.mocked(api.save).mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
  const read = vi.spyOn(api, 'image').mockResolvedValue(photo('a'));
  editor.change({ exposure: 2 }); await editor.flush();
  vi.mocked(api.save).mockRejectedValueOnce(new Error('Recovery acknowledgement lost'));
  expect(await editor.recoverWrite('a')).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
  expect(editor.getSnapshot().writeIssues[0].kind).toBe('uncertain');
  expect(editor.getSnapshot().saveStatus).toBe('Save failed');
  read.mockResolvedValue(photo('a', 'new-generation'));
  expect(await editor.recoverWrite('a', true)).toBe(false);
  expect(api.save).toHaveBeenCalledTimes(2);
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
});
it.each(['replacement', 'deletion', 'disposal'] as const)('fences delayed apply after %s without installing edits or history into a different session', async transition => {
  const transfer = { format: 'raw-studio-edit-transfer' as const, version: 1 as const, categories: { exposure: { exposure: 3 } } };
  let finish!: (value: { image: ImageRecord; changed: boolean }) => void;
  vi.spyOn(api, 'applyEdits').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const pending = editor.applyEdits(['b'], transfer); await vi.advanceTimersByTimeAsync(0);
  // Simulate a concurrent catalog publisher at the controller's publication seam.
  const controller = editor as unknown as { restoreSessions(images: ImageRecord[]): void; emit(patch: { images: ImageRecord[] }): void };
  if (transition === 'replacement') { const replacement = photo('b', 'new-generation'); controller.restoreSessions([replacement]); controller.emit({ images: [photo('a'), replacement] }); }
  else if (transition === 'deletion') controller.emit({ images: [photo('a')] });
  else editor.dispose();
  const state = editor.getSnapshot();
  finish({ image: { ...photo('b'), adjustments: { ...defaults(), exposure: 3 } }, changed: true });
  await pending;
  expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
  if (transition === 'disposal') expect(editor.getSnapshot()).toBe(state);
  else {
    expect(editor.getSnapshot().editBatch?.results[0].status).not.toBe('succeeded');
    expect(editor.getSnapshot().images.find(image => image.id === 'b')?.adjustments.exposure ?? 0).toBe(0);
  }
  expect(api.preview).toHaveBeenCalledTimes(1);
});
it('enforces 1–200 unique current target IDs and revalidates captured generation before admission', async () => {
  const transfer = { format: 'raw-studio-edit-transfer' as const, version: 1 as const, categories: { exposure: { exposure: 1 } } };
  const apply = vi.spyOn(api, 'applyEdits').mockImplementation(async (id, body) => ({ image: { ...photo(id), adjustments: { ...body.base_adjustments, exposure: 1 } }, changed: true }));
  for (const ids of [[], ['a', 'a'], ['missing'], Array.from({ length: 201 }, (_, index) => String(index))]) expect(await editor.applyEdits(ids, transfer)).toBeNull();
  const targets = editor.captureEditTargets(['a'])!; targets[0].generation = 'stale';
  expect(await editor.applyEdits(['a'], transfer, targets)).toBeNull(); expect(apply).not.toHaveBeenCalled();
  const images = Array.from({ length: 200 }, (_, index) => photo(String(index)));
  editor.dispose(); vi.mocked(api.list).mockResolvedValue(images); editor = new Editor(); await editor.load();
  const batch = await editor.applyEdits(images.map(image => image.id), transfer);
  expect(batch?.results).toHaveLength(200); expect(apply.mock.calls.map(([id]) => id)).toEqual(images.map(image => image.id));
  expect(api.preview).toHaveBeenCalledTimes(3);
});
it('preserves review fields across apply and retains conflict drafts through refresh without an automatic overwrite', async () => {
  const review = { flag: 'picked' as const, rating: 4 as const };
  vi.spyOn(api, 'review').mockResolvedValue({ id: 'b', review }); await editor.classify(['b'], review);
  vi.spyOn(api, 'applyEdits').mockResolvedValueOnce({ image: { ...photo('b'), review, adjustments: { ...defaults(), exposure: 1 } }, changed: true })
    .mockRejectedValueOnce(Object.assign(new Error('Concurrent saved settings'), { status: 409 }));
  const transfer = { format: 'raw-studio-edit-transfer' as const, version: 1 as const, categories: { exposure: { exposure: 1 } } };
  await editor.applyEdits(['b'], transfer);
  expect(editor.getSnapshot().images.find(image => image.id === 'b')!.review).toEqual(review);
  editor.change({ contrast: 12 }); await editor.applyEdits(['a'], transfer);
  expect(editor.getSnapshot().adjustments).toMatchObject({ exposure: 0, contrast: 12 });
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a'), adjustments: { ...defaults(), exposure: 3 } }, photo('b')]); await editor.load();
  expect(editor.getSnapshot().adjustments).toMatchObject({ exposure: 0, contrast: 12 });
  expect(await editor.flush()).toBe(false); expect(api.save).not.toHaveBeenCalled();
  vi.spyOn(api, 'image').mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 3 } });
  expect(await editor.recoverWrite('a')).toBe(false);
  expect(api.save).not.toHaveBeenCalled();
  expect(await editor.recoverWrite('a', true)).toBe(true);
  expect(api.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ exposure: 0, contrast: 12 }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: expect.objectContaining({ exposure: 3 }) });
});
it('captures deep-cloned live edits without saving and requires one explicit current source', () => {
  editor.change({ exposure: 2, curve: [{ x: 0, y: .1 }, { x: 1, y: 1 }] });
  const captured = editor.copyCandidate(['a'])!;
  expect(captured.sourceLabel).toBe('a.CR2 · Unsaved changes');
  expect(captured.transfer.categories.exposure).toEqual({ exposure: 2 });
  captured.transfer.categories.curve!.curve[0].y = .8;
  expect(editor.getSnapshot().adjustments!.curve[0].y).toBe(.1);
  expect(editor.copyCandidate([])).toBeNull();
  expect(editor.copyCandidate(['a', 'b'])).toBeNull();
  expect(editor.copyCandidate(['missing'])).toBeNull();
  expect(api.save).not.toHaveBeenCalled();
});
