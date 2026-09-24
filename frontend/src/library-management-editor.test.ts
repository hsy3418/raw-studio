import { trashApi } from './trash-api';
import { removalReceipt } from './test/trash';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api, APIError } from './api';
import { defaults, type ImageRecord } from './types';
const photo = (id: string, generation?: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults(), ...(generation ? { source: { kind: 'linked', folder_id: 'disk', relative_path: id, generation } } : {}) });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
let editor: Editor;
beforeEach(async () => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b'), photo('c')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'pixels', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  vi.spyOn(trashApi, 'status').mockRejectedValue(new APIError('Missing status', 404));
  editor = new Editor(); await editor.load();
});
afterEach(() => { editor.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
it('keeps legacy import activation and global file-error behavior', async () => {
  editor.change({ exposure: 2 });
  vi.spyOn(api, 'import').mockResolvedValueOnce(photo('d')).mockRejectedValueOnce(new APIError('Invalid image', 422));
  const result = await editor.importFiles([new File(['x'], 'd.CR2'), new File(['bad'], 'bad.CR2')]);
  expect(result).toEqual({ addedIds: ['d'], failed: [{ filename: 'bad.CR2', message: 'Invalid image' }] });
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'd', error: 'bad.CR2: Invalid image' });
});
it('reports unknown upload outcome explicitly and retains known successes without an automatic resend', async () => {
  vi.spyOn(api, 'import').mockResolvedValueOnce(photo('d')).mockRejectedValueOnce(new Error('Connection lost')).mockRejectedValueOnce(new APIError('Storage unavailable', 500));
  const files = ['d.CR2', 'lost.CR2', 'server.CR2'].map(name => new File(['x'], name));
  const result = await editor.importFiles(files, { activate: false });
  expect(result?.addedIds).toEqual(['d']);
  expect(result?.failed.map(failure => failure.filename)).toEqual(['lost.CR2', 'server.CR2']);
  expect(result?.failed.every(failure => /outcome unknown.*Check Catalog.*not be resent/.test(failure.message))).toBe(true);
  await vi.advanceTimersByTimeAsync(2000); expect(api.import).toHaveBeenCalledTimes(3);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', error: null });
});
it('preserves a same-identity draft if import returns an existing record without changing duplicate policy', async () => {
  editor.change({ exposure: 2 });
  vi.spyOn(api, 'import').mockResolvedValue(photo('a'));
  await editor.importFiles([new File(['x'], 'a.CR2')], { activate: false });
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true });
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
it('does not activate a first Catalog import into an empty Develop session', async () => {
  editor.dispose(); vi.mocked(api.list).mockResolvedValue([]); editor = new Editor(); await editor.load();
  vi.spyOn(api, 'import').mockResolvedValue(photo('d'));
  expect(await editor.importFiles([new File(['x'], 'd.CR2')], { activate: false })).toEqual({ addedIds: ['d'], failed: [] });
  expect(editor.getSnapshot().selectedId).toBeNull();
});
it('freezes import files, refuses repeats, and ignores late responses after disposal', async () => {
  const upload = deferred<ImageRecord>(); vi.spyOn(api, 'import').mockReturnValueOnce(upload.promise);
  const files = [new File(['x'], 'd.CR2')]; const pending = editor.importFiles(files, { activate: false });
  files.push(new File(['x'], 'e.CR2'));
  expect(await editor.importFiles(files, { activate: false })).toBeNull();
  editor.dispose(); const state = editor.getSnapshot(); upload.resolve(photo('d'));
  expect(await pending).toBeNull(); expect(editor.getSnapshot()).toBe(state); expect(api.import).toHaveBeenCalledTimes(1);
});
it('returns Catalog import outcomes without flushing, activating, rendering or losing a live draft', async () => {
  editor.change({ exposure: 2 });
  const before = editor.getSnapshot();
  vi.spyOn(api, 'import').mockResolvedValueOnce(photo('d')).mockRejectedValueOnce(new APIError('Damaged file', 422));
  const result = await editor.importFiles([new File(['ok'], 'd.CR2'), new File(['bad'], 'bad.CR2')], { activate: false });
  expect(result).toEqual({ addedIds: ['d'], failed: [{ filename: 'bad.CR2', message: 'Damaged file' }] });
  expect(api.save).not.toHaveBeenCalled(); expect(api.preview).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: before.adjustments, preview: before.preview, canUndo: true, error: null });
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
it('reserves deletion before awaiting writers, blocks conflicting operations, and pauses rather than drains the writer', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  const remove = deferred<void>(); vi.mocked(trashApi.remove).mockImplementationOnce(async (id, request) => { await remove.promise; return removalReceipt(id, request); });
  const review = vi.spyOn(api, 'review'); const upload = vi.spyOn(api, 'import');
  editor.change({ exposure: 1 }); const saving = editor.flush(); editor.change({ contrast: 2 });
  const pending = editor.removeImages([photo('b')]);
  expect(editor.getSnapshot().deleting).toBe(true);
  expect(await editor.removeImages([photo('c')])).toBeNull();
  expect(await editor.importFiles([new File(['x'], 'x.CR2')], { activate: false })).toBeNull();
  editor.change({ exposure: 4 }); editor.undo(); editor.redo(); await editor.setBefore(true);
  const selecting = editor.select('c');
  expect(editor.getSnapshot().switching).toBe(false);
  await selecting; await editor.classify(['c'], { rating: 2 }); await editor.load(); await editor.retryPreview();
  expect(await editor.flush()).toBe(false);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 1, contrast: 2 }, before: false });
  expect(review).not.toHaveBeenCalled(); expect(upload).not.toHaveBeenCalled(); expect(api.list).toHaveBeenCalledTimes(1);
  expect(trashApi.remove).not.toHaveBeenCalled(); expect(api.preview).toHaveBeenCalledTimes(1);
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } }); await saving;
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledTimes(1); expect(trashApi.remove).toHaveBeenCalledTimes(1);
  remove.resolve(); await pending; await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledTimes(2);
  expect(editor.getSnapshot().adjustments).toMatchObject({ exposure: 1, contrast: 2 });
});
it.each([422, 409, 500])('does not retry an unrelated active writer which fails during removal (%s)', async status => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  vi.spyOn(api, 'image').mockResolvedValue(photo('a'));
  editor.change({ exposure: 2 }); const saving = editor.flush();
  const pending = editor.removeImages([photo('b')]);
  save.reject(new APIError('Save failed', status)); await saving; await pending;
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, saveStatus: 'Save failed', canUndo: true });
});
it('reports partial deletion failures without dropping their drafts or automatically resending', async () => {
  editor.change({ exposure: 2 });
  vi.mocked(trashApi.remove).mockRejectedValueOnce(new APIError('Image in use', 409)).mockImplementationOnce(removalReceipt).mockRejectedValueOnce(new Error('Connection lost'));
  const result = await editor.removeImages([photo('a'), photo('b'), photo('c')], ['a', 'b', 'c']);
  expect(result?.removed).toEqual(['b']);
  expect(result?.failed).toEqual([{ id: 'a', filename: 'a.CR2', message: 'Image in use' }, { id: 'c', filename: 'c.CR2', message: expect.stringMatching(/outcome unknown.*Check Catalog.*not be resent/) }]);
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a', 'c']);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true });
  await vi.advanceTimersByTimeAsync(2000);
  expect(trashApi.remove).toHaveBeenCalledTimes(3); expect(api.save).toHaveBeenCalledTimes(1);
});
it.each([[], ['a'], ['a', 'b', 'c']].map(scope => ({ scope })))('restores only a surviving supplied outing after active removal: $scope', async ({ scope }) => {
  await editor.removeImages([photo('a'), photo('b')], scope);
  expect(editor.getSnapshot().selectedId).toBe(scope.includes('c') ? 'c' : null);
  if (!scope.includes('c')) {
    await editor.load(); expect(editor.getSnapshot().selectedId).toBeNull();
  }
});
it('clears honestly after last removal and does not infer a Catalog replacement without an outing', async () => {
  await editor.removeImages([photo('a')]); expect(editor.getSnapshot().selectedId).toBeNull();
  await editor.removeImages([photo('b'), photo('c')]);
  expect(editor.getSnapshot()).toMatchObject({ images: [], selectedId: null, adjustments: null, preview: null, previewBusy: false });
});
it.each(['missing', 'filename', 'generation'] as const)('rejects a frozen target with mismatched %s', async mismatch => {
  const stale = photo('b');
  if (mismatch === 'missing') stale.id = 'gone';
  if (mismatch === 'filename') stale.filename = 'other.CR2';
  if (mismatch === 'generation') stale.source = photo('b', 'obsolete').source;
  const result = await editor.removeImages([stale]);
  expect(result?.removed).toEqual([]); expect(result?.failed[0].message).toMatch(/removed or replaced/);
  expect(trashApi.remove).not.toHaveBeenCalled();
});
it.each([0, 201, 'duplicates'] as const)('refuses invalid target counts: %s', async count => {
  const targets = count === 'duplicates' ? [photo('a'), photo('a')] : Array.from({ length: count }, (_, n) => photo(String(n)));
  expect(await editor.removeImages(targets)).toBeNull(); expect(trashApi.remove).not.toHaveBeenCalled();
});
it('accepts exactly 200 frozen records with a guarded request for each', async () => {
  const photos = Array.from({ length: 200 }, (_, n) => photo(String(n), `generation-${n}`));
  vi.mocked(api.list).mockResolvedValue(photos); await editor.load();
  const result = await editor.removeImages(photos);
  expect(result?.removed).toEqual(photos.map(image => image.id)); expect(result?.failed).toEqual([]);
  expect(trashApi.remove).toHaveBeenCalledTimes(200);
  expect(trashApi.remove).toHaveBeenLastCalledWith('199', { removal_id: expect.any(String), expected_generation: 'generation-199', expected_record_token: 'generation-199' });
});
it.each(['before send', 'during request'] as const)('disposal %s fences deletion publication, later requests and resumed work', async phase => {
  const save = deferred<ImageRecord>(); const remove = deferred<void>();
  editor.change({ exposure: 2 });
  let saving: Promise<boolean> | undefined;
  if (phase === 'before send') { vi.mocked(api.save).mockReturnValueOnce(save.promise); saving = editor.flush(); }
  else vi.mocked(trashApi.remove).mockImplementationOnce(async (id, request) => { await remove.promise; return removalReceipt(id, request); });
  const pending = editor.removeImages([photo('b'), photo('c')]); await vi.advanceTimersByTimeAsync(0);
  editor.dispose(); const state = editor.getSnapshot();
  if (phase === 'before send') { save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); await saving; }
  else remove.resolve();
  expect(await pending).toBeNull(); await vi.advanceTimersByTimeAsync(2000);
  expect(editor.getSnapshot()).toBe(state); expect(trashApi.remove).toHaveBeenCalledTimes(phase === 'before send' ? 0 : 1);
});
it.each(['before send', 'during request'] as const)('replacement %s cannot delete or drop the new generation', async phase => {
  const remove = deferred<void>(); vi.mocked(trashApi.remove).mockImplementationOnce(async (id, request) => { await remove.promise; return removalReceipt(id, request); });
  const save = deferred<ImageRecord>();
  let saving: Promise<boolean> | undefined;
  if (phase === 'before send') { editor.change({ exposure: 2 }); vi.mocked(api.save).mockReturnValueOnce(save.promise); saving = editor.flush(); }
  const pending = editor.removeImages([photo('b')]); await vi.advanceTimersByTimeAsync(0);
  const replacement = photo('b', 'new');
  const controller = editor as unknown as { restoreSessions(images: ImageRecord[]): void; emit(patch: { images: ImageRecord[] }): void };
  controller.restoreSessions([replacement]); controller.emit({ images: [photo('a'), replacement] });
  if (phase === 'before send') { save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); await saving; }
  else remove.resolve();
  const result = await pending;
  expect(result?.removed).toEqual([]); expect(result?.failed).toHaveLength(1);
  expect(editor.getSnapshot().images.find(image => image.id === 'b')?.source?.generation).toBe('new');
  expect(trashApi.remove).toHaveBeenCalledTimes(phase === 'before send' ? 0 : 1);
});
it('does not publish a replacement selection after disposal during its flush await', async () => {
  let disposedState: ReturnType<Editor['getSnapshot']> | undefined;
  editor.subscribe(() => {
    if (!editor.getSnapshot().deleting && editor.getSnapshot().selectedId === null) {
      queueMicrotask(() => { editor.dispose(); disposedState = editor.getSnapshot(); });
    }
  });
  expect(await editor.removeImages([photo('a')], ['a', 'b'])).toBeNull();
  expect(editor.getSnapshot()).toBe(disposedState);
});
it('settles an active target writer and persists its newer draft before removal', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  editor.change({ exposure: 1 }); const saving = editor.flush(); editor.change({ contrast: 2 });
  const pending = editor.removeImages([photo('a')], ['a', 'b']);
  await vi.advanceTimersByTimeAsync(1000); expect(trashApi.remove).not.toHaveBeenCalled();
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } }); await saving;
  expect(await pending).toEqual({ removed: ['a'], failed: [] });
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledTimes(2); expect(editor.getSnapshot().selectedId).toBe('b');
});
it('fences an abort-ignoring preview and resumes autosave independently of a slow replacement preview', async () => {
  const initial = editor.getSnapshot().preview!;
  const old = deferred<typeof initial>(); const resumed = deferred<typeof initial>();
  vi.mocked(api.preview).mockReturnValueOnce(old.promise).mockReturnValueOnce(resumed.promise);
  editor.change({ exposure: 2 }); await vi.advanceTimersByTimeAsync(250);
  const signal = vi.mocked(api.preview).mock.calls[1][2]!;
  await editor.removeImages([photo('b')]);
  expect(signal.aborted).toBe(true); expect(api.preview).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(700); expect(api.save).toHaveBeenCalledTimes(1);
  resumed.resolve({ ...initial, image: 'current draft' }); await vi.advanceTimersByTimeAsync(0);
  old.resolve({ ...initial, image: 'obsolete' }); await vi.advanceTimersByTimeAsync(0);
  expect(editor.getSnapshot().preview?.image).toBe('current draft');
});
it.each([403, 500])('retains permission/storage removal failures and never retries DELETE (%s)', async status => {
  editor.change({ exposure: 2 });
  vi.mocked(trashApi.remove).mockRejectedValueOnce(new APIError('Removal denied', status)).mockImplementationOnce(removalReceipt);
  const result = await editor.removeImages([photo('a'), photo('b')], ['a', 'b', 'c']);
  expect(result?.removed).toEqual(['b']);
  expect(result?.failed).toEqual([{ id: 'a', filename: 'a.CR2', message: status === 500 ? expect.stringMatching(/outcome unknown.*Check Catalog/) : 'Removal denied' }]);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true });
  await vi.advanceTimersByTimeAsync(2000); expect(trashApi.remove).toHaveBeenCalledTimes(2); expect(api.save).toHaveBeenCalledTimes(1);
});
it.each([true, false])('Develop removal saves the latest target draft and preserves rejected drafts (success=%s)', async succeeds => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  if (!succeeds) vi.mocked(trashApi.remove).mockRejectedValueOnce(new APIError('Image in use', 409));
  editor.change({ exposure: 1 }); const saving = editor.flush(); editor.change({ contrast: 2 });
  const pending = editor.removeSelected(['a', 'b']);
  await vi.advanceTimersByTimeAsync(1000); expect(trashApi.remove).not.toHaveBeenCalled();
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } }); await saving; await pending;
  await vi.advanceTimersByTimeAsync(1000); expect(api.save).toHaveBeenCalledTimes(2); expect(trashApi.remove).toHaveBeenCalledExactlyOnceWith('a', { removal_id: expect.any(String), expected_generation: '', expected_record_token: 'a' });
  if (succeeds) expect(editor.getSnapshot().selectedId).toBe('b');
  else expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 1, contrast: 2 }, canUndo: true, error: 'a.CR2: Image in use' });
});
it('freezes caller arrays and records before awaiting a writer', async () => {
  const save = deferred<ImageRecord>(); vi.mocked(api.save).mockReturnValueOnce(save.promise);
  editor.change({ exposure: 2 }); const saving = editor.flush();
  const target = photo('b'); const targets = [target];
  const pending = editor.removeImages(targets);
  target.id = 'c'; targets.push(photo('a'));
  save.resolve({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); await saving;
  expect(await pending).toEqual({ removed: ['b'], failed: [] }); expect(trashApi.remove).toHaveBeenCalledExactlyOnceWith('b', { removal_id: expect.any(String), expected_generation: '', expected_record_token: 'b' });
});
it('removes frozen Catalog B without changing active Develop A or saving its draft', async () => {
  editor.change({ exposure: 2 });
  const before = editor.getSnapshot();
  const result = await editor.removeImages([photo('b')], ['a', 'c']);
  expect(result).toEqual({ removed: ['b'], failed: [] });
  expect(trashApi.remove).toHaveBeenCalledExactlyOnceWith('b', { removal_id: expect.any(String), expected_generation: '', expected_record_token: 'b' });
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: before.adjustments, preview: before.preview, canUndo: true });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a', 'c']);
  expect(api.save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.save).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ exposure: 2 }), expect.any(Object));
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
