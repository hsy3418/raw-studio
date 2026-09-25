import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api, APIError } from './api';
import { trashApi } from './trash-api';
import { defaults, type ImageRecord } from './types';
const photo = (id: string, token = id): ImageRecord => ({ id, record_token: token, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults() });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
let editor: Editor;
beforeEach(async () => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'pixels', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
  vi.spyOn(api, 'remove').mockResolvedValue();
  vi.spyOn(trashApi, 'remove').mockImplementation(async (id, request) => ({ removal_id: request.removal_id, image_id: id, state: 'removed' }));
  vi.spyOn(trashApi, 'status').mockRejectedValue(new APIError('Not found', 404));
  editor = new Editor(); await editor.load();
});
afterEach(() => { editor.dispose(); vi.restoreAllMocks(); vi.useRealTimers(); });
it.each(['catalog', 'develop'])('persists all target edits with CAS before a recoverable %s move', async path => {
  editor.change({ exposure: 2 });
  vi.mocked(trashApi.remove).mockImplementation(async (id, request) => {
    expect(api.save).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ exposure: 2 }), expect.objectContaining({ expected_record_token: 'a', expected_generation: null, expected_adjustments: defaults() }));
    expect(sessionStorage.getItem('raw-studio.pending-removals')).toContain(request.removal_id);
    expect(request).toEqual({ removal_id: expect.stringMatching(/^[0-9a-f-]{36}$/), expected_generation: '', expected_record_token: 'a' });
    return { removal_id: request.removal_id, image_id: id, state: 'removed' };
  });
  if (path === 'catalog') await editor.removeImages([photo('a')]); else await editor.removeSelected();
  expect(trashApi.remove).toHaveBeenCalledTimes(1); expect(api.remove).not.toHaveBeenCalled();
  expect(editor.getSnapshot().images.map(i => i.id)).toEqual(['b']);
});
it.each([[507, 'receipt_capacity'], [503, 'recovery_overflow']] as const)('finishes tracking for definitive pre-admission rejection %s/%s', async (status, code) => {
  vi.mocked(trashApi.remove).mockRejectedValue(new APIError('No move admitted', status, code));
  const result = await editor.removeImages([photo('b')]);
  expect(result?.failed[0].message).not.toMatch(/unknown/i);
  expect(JSON.parse(sessionStorage.getItem('raw-studio.pending-removals')!)).toEqual([]);
  expect(trashApi.status).not.toHaveBeenCalled();
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a', 'b']);
});
it.each([true, false])('explicit successful apply clears a prior definite save failure (changed=%s)', async changed => {
  vi.mocked(api.save).mockRejectedValueOnce(new APIError('Invalid edits', 422));
  editor.change({ exposure: 2 }); await editor.flush();
  const saved = { ...photo('a'), adjustments: { ...defaults(), exposure: 2, contrast: changed ? 3 : 0 } };
  vi.spyOn(api, 'applyEdits').mockResolvedValue({ image: saved, changed });
  const batch = await editor.applyEdits(['a'], { format: 'raw-studio-edit-transfer', version: 1, categories: { light: { contrast: changed ? 3 : 0, highlights: 0, shadows: 0 } } });
  expect(batch?.results[0].status).toBe(changed ? 'succeeded' : 'unchanged');
  expect(await editor.recoverWrite('a')).toBe(true); expect(await editor.flush()).toBe(true);
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(await editor.removeImages([photo('a')])).toMatchObject({ removed: ['a'], failed: [] });
});
it.each(['a', 'b'])('allows removal after explicit recovery of a rejected apply on clean target %s', async id => {
  const apply = vi.spyOn(api, 'applyEdits').mockRejectedValueOnce(new APIError('Invalid transfer', 422));
  const batch = await editor.applyEdits([id], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 2 } } });
  expect(batch?.results[0]).toMatchObject({ id, status: 'failed', message: 'Invalid transfer' });
  expect(editor.getSnapshot()).toMatchObject({ adjustments: defaults(), saveStatus: 'Saved locally', canUndo: false, writeIssues: [] });
  await vi.advanceTimersByTimeAsync(2000);
  expect(await editor.recoverWrite(id)).toBe(true);
  expect(await editor.removeImages([photo(id)])).toMatchObject({ removed: [id], failed: [] });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(api.save).not.toHaveBeenCalled();
  expect(trashApi.remove).toHaveBeenCalledTimes(1);
});
it('keeps a rejected apply on a dirty target blocked until explicit draft recovery', async () => {
  editor.change({ exposure: 1 });
  const apply = vi.spyOn(api, 'applyEdits').mockRejectedValueOnce(new APIError('Invalid transfer', 422));
  await editor.applyEdits(['a'], { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 2 } } });
  expect((await editor.removeImages([photo('a')]))?.failed[0].message).toMatch(/recover/i);
  await vi.advanceTimersByTimeAsync(2000);
  expect(api.save).not.toHaveBeenCalled(); expect(trashApi.remove).not.toHaveBeenCalled();
  expect(editor.getSnapshot()).toMatchObject({ adjustments: { exposure: 1 }, canUndo: true });
  expect(await editor.recoverWrite('a')).toBe(true);
  expect(api.save).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ exposure: 1 }), {
    expected_record_token: 'a', expected_generation: null, expected_adjustments: defaults(),
  });
  expect(await editor.removeImages([photo('a')])).toMatchObject({ removed: ['a'], failed: [] });
  expect(apply).toHaveBeenCalledTimes(1);
});
it('keeps a confirmed removal authoritative when pending-tracking cleanup fails', async () => {
  const storage = sessionStorage;
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.getItem(key), setItem: (key: string, value: string) => {
    if (value === '[]') throw new Error('Storage write denied');
    storage.setItem(key, value);
  } });
  const result = await editor.removeImages([photo('b')]);
  expect(result).toMatchObject({ removed: ['b'], failed: [], warnings: [{ id: 'b', message: expect.stringMatching(/tracking.*operator/i) }] });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a']);
  expect(storage.getItem('raw-studio.pending-removals')).toContain('b');
  expect(trashApi.remove).toHaveBeenCalledTimes(1);
});
it('surfaces tracking cleanup warnings on the Develop removal path', async () => {
  const storage = sessionStorage;
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.getItem(key), setItem: (key: string, value: string) => {
    if (value === '[]') throw new Error('Storage write denied'); storage.setItem(key, value);
  } });
  await editor.removeSelected();
  expect(editor.getSnapshot().error).toMatch(/Removal confirmed, but tracking cleanup failed/i);
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['b']);
});
it.each(['corrupt', 'read', 'write'])('fails closed before a new move when tracking %s fails', async fault => {
  if (fault === 'corrupt') sessionStorage.setItem('raw-studio.pending-removals', 'not json');
  else vi.stubGlobal('sessionStorage', { getItem: () => { if (fault === 'read') throw new Error('Denied'); return '[]'; }, setItem: () => { throw new Error('Denied'); } });
  const result = await editor.removeImages([photo('b')]);
  expect(trashApi.remove).not.toHaveBeenCalled();
  expect(result?.failed[0].message).toMatch(/tracking.*operator/i);
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a', 'b']);
});
it.each([404, 503, 507])('keeps unstructured %s and a later missing lookup ambiguous without a resend', async status => {
  vi.mocked(trashApi.remove).mockRejectedValue(new APIError('Transport failed', status));
  const first = await editor.removeImages([photo('b')]);
  expect(first?.failed[0].message).toMatch(/unknown/i);
  const retained = JSON.parse(sessionStorage.getItem('raw-studio.pending-removals')!);
  expect(retained).toHaveLength(1);
  expect(retained[0].removal_id).toBe(vi.mocked(trashApi.remove).mock.calls[0][1].removal_id);
  expect(trashApi.status).toHaveBeenCalledExactlyOnceWith(retained[0].removal_id);
  const again = await editor.removeImages([photo('b')]);
  expect(again?.failed[0].message).toMatch(/unknown/i);
  expect(JSON.parse(sessionStorage.getItem('raw-studio.pending-removals')!)).toEqual(retained);
  expect(trashApi.status).toHaveBeenCalledTimes(2);
  expect(trashApi.status).toHaveBeenLastCalledWith(retained[0].removal_id);
  expect(trashApi.remove).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a', 'b']);
});
it('reports a partial batch without dropping the failed photograph or unrelated draft', async () => {
  editor.change({ exposure: 2 });
  vi.mocked(trashApi.remove).mockImplementation(async (id, request) => {
    if (id === 'a') throw new APIError('History full', 507, 'receipt_capacity');
    return { removal_id: request.removal_id, image_id: id, state: 'removed' };
  });
  expect(await editor.removeImages([photo('a'), photo('b')])).toMatchObject({ removed: ['b'], failed: [{ id: 'a', message: 'History full' }] });
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a']);
});
it('settles the old writer then saves the newer target draft before moving', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  editor.change({ exposure: 1 }); const saving = editor.flush(); editor.change({ contrast: 2 });
  const removing = editor.removeImages([photo('a')]);
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } }); await saving; await removing;
  expect(api.save).toHaveBeenCalledTimes(2); expect(vi.mocked(api.save).mock.calls[1][1]).toMatchObject({ exposure: 1, contrast: 2 });
  expect(trashApi.remove).toHaveBeenCalledTimes(1);
});
it.each([422, 409, 500])('never retries a failed target save or loses its draft (%s)', async status => {
  vi.spyOn(api, 'image').mockResolvedValue(photo('a'));
  vi.mocked(api.save).mockRejectedValueOnce(new APIError('Save failed', status));
  editor.change({ exposure: 2 }); await editor.flush();
  const result = await editor.removeImages([photo('a')]);
  expect(result?.failed[0].message).toMatch(/save|recover/i); expect(trashApi.remove).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000); expect(api.save).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, saveStatus: 'Save failed' });
});
it('reconciles a lost response by its retained UUID, never a fresh POST', async () => {
  vi.mocked(trashApi.remove).mockRejectedValue(new Error('Connection lost'));
  const result = await editor.removeImages([photo('b')]);
  expect(result?.failed[0].message).toMatch(/unknown/i);
  const retained = JSON.parse(sessionStorage.getItem('raw-studio.pending-removals')!);
  expect(retained).toHaveLength(1); expect(trashApi.status).toHaveBeenCalledWith(retained[0].removal_id);
  vi.mocked(trashApi.status).mockResolvedValue({ removal_id: retained[0].removal_id, image_id: 'b', state: 'removed' });
  expect(await editor.removeImages([photo('b')])).toMatchObject({ removed: ['b'] });
  expect(trashApi.remove).toHaveBeenCalledTimes(1);
});
it('refreshes authoritative catalog after restore without activating or replacing an unrelated draft', async () => {
  editor.change({ exposure: 2 });
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', 'restored')]);
  await editor.refreshCatalog();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true });
  expect(editor.getSnapshot().images[1].record_token).toBe('restored'); expect(api.save).not.toHaveBeenCalled();
});
it('authoritative absence fences the active session, pending preview and save drain', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  const preview = deferred<Awaited<ReturnType<typeof api.preview>>>(); vi.mocked(api.preview).mockReturnValueOnce(preview.promise);
  editor.change({ exposure: 2 }); await vi.advanceTimersByTimeAsync(250);
  const saving = editor.flush(); editor.change({ contrast: 3 });
  vi.mocked(api.list).mockResolvedValue([photo('b')]); await editor.refreshCatalog();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null, preview: null, previewBusy: false, canUndo: false, canRedo: false });
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); await saving;
  preview.resolve({ image: 'late', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  await vi.advanceTimersByTimeAsync(2000);
  expect(api.save).toHaveBeenCalledTimes(1); expect(editor.captureEditTargets(['a'])).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: null, preview: null });
  await editor.select('b'); expect(editor.getSnapshot().selectedId).toBe('b');
});
it('sends tokens on review/apply and fences retained edit/export captures across restoration', async () => {
  const targets = editor.captureEditTargets(['b'])!;
  const review = vi.spyOn(api, 'review').mockResolvedValue({ id: 'b', review: { rating: 2, flag: 'picked' } });
  await editor.classify(['b'], { rating: 2 }); expect(review).toHaveBeenCalledWith('b', { rating: 2 }, 'b');
  const apply = vi.spyOn(api, 'applyEdits').mockResolvedValue({ image: photo('b'), changed: false });
  const transfer = { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 1 } } } as const;
  await editor.applyEdits(['b'], transfer); expect(apply).toHaveBeenCalledWith('b', expect.any(Object), 'b');
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', 'new')]); await editor.refreshCatalog();
  expect(await editor.applyEdits(['b'], transfer, targets)).toBeNull(); expect(apply).toHaveBeenCalledTimes(1);
});
it('adopts a fresh duplicate incarnation but ignores an older response after authoritative refresh', async () => {
  const { DuplicateImport } = await import('./api');
  const importing = vi.spyOn(api, 'import').mockRejectedValueOnce(new DuplicateImport(photo('b', 'fresh')));
  await editor.importFiles([new File(['x'], 'b.CR2')], { activate: false });
  expect(editor.getSnapshot().images.find(image => image.id === 'b')?.record_token).toBe('fresh');
  const response = deferred<ImageRecord>(); importing.mockReturnValueOnce(response.promise);
  const pending = editor.importFiles([new File(['x'], 'b.CR2')], { activate: false });
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', 'newest')]); await editor.refreshCatalog();
  response.reject(new DuplicateImport(photo('b', 'fresh'))); await pending;
  expect(editor.getSnapshot().images.find(image => image.id === 'b')?.record_token).toBe('newest');
  expect(editor.captureEditTargets(['b'])?.[0].record_token).toBe('newest');
});
it('does not activate a replacement when selection waits for an unrelated save', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  editor.change({ exposure: 2 }); const selecting = editor.select('b');
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', 'new')]); await editor.refreshCatalog();
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); await selecting;
  expect(editor.getSnapshot().selectedId).toBe('a');
});
it('rejects a late exported blob after the source incarnation changes', async () => {
  const blob = deferred<Blob>(); vi.spyOn(api, 'export').mockReturnValueOnce(blob.promise);
  const exporting = editor.exportImage('png', 95);
  vi.mocked(api.list).mockResolvedValue([photo('a', 'new'), photo('b')]); await editor.refreshCatalog();
  blob.resolve(new Blob(['old pixels'])); expect(await exporting).toBeNull();
});
it.each(['hdr', 'focus', 'noise'] as const)('fences a late %s master download from a restored record', async kind => {
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a'), kind }, photo('b')]); await editor.load();
  const blob = deferred<Blob>(); vi.spyOn(api, `${kind}Master`).mockReturnValueOnce(blob.promise);
  const exporting = kind === 'hdr' ? editor.exportHDRMaster() : kind === 'focus' ? editor.exportFocusMaster() : editor.exportNoiseMaster();
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a', 'new'), kind }, photo('b')]); await editor.refreshCatalog();
  blob.resolve(new Blob(['old master'])); expect(await exporting).toBeNull();
});
it('carries incarnation tokens in captured and submitted batch export targets', async () => {
  const { exportApi } = await import('./export-api');
  const { defaultExportSettings } = await import('./export-settings');
  vi.spyOn(api, 'image').mockResolvedValue(photo('a'));
  const start = vi.spyOn(exportApi, 'start').mockRejectedValue(new APIError('Rejected', 422));
  const targets = await editor.captureExportTargets(['a']);
  expect(targets?.[0]).toHaveProperty('expected_record_token', 'a');
  await editor.startExport(defaultExportSettings(), 'current');
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ items: [expect.objectContaining({ image_id: 'a', expected_record_token: 'a' })] }));
});
it('fences a same-ID new incarnation and an old save response', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  editor.change({ exposure: 2 }); const saving = editor.flush();
  vi.mocked(api.list).mockResolvedValue([photo('a', 'restored'), photo('b')]); await editor.refreshCatalog();
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); await saving;
  expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null });
  expect(editor.getSnapshot().images[0]).toMatchObject({ record_token: 'restored', adjustments: { exposure: 0 } });
});
