import { trashApi } from './trash-api';
import { afterEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api } from './api';
import { defaults, type ImageRecord } from './types';
const photo = (id: string, exposure = 0): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '', adjustments: { ...defaults(), exposure } });
let editor: Editor;
afterEach(() => { editor?.dispose(); vi.useRealTimers(); });
async function setup() {
  vi.useFakeTimers();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a')]);
  vi.spyOn(api, 'image').mockResolvedValue(photo('a'));
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: '' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'cached', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  editor = new Editor(); await editor.load();
}
it('adds an immutable ordered folder snapshot sequentially into Catalog without selecting or reloading and preserves live edits', async () => {
  await setup(); editor.change({ exposure: 2 });
  let finish!: (record: ImageRecord) => void;
  const open = vi.spyOn(api, 'folderOpen').mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(photo('b', -1));
  const paths = ['a.CR2', 'b.CR2'];
  const adding = editor.addFolderPhotos('disk', paths);
  paths[1] = 'wrong.CR2'; paths.push('extra.CR2');
  expect(open.mock.calls).toEqual([['disk', 'a.CR2']]);
  expect(editor.getSnapshot().folderBatch).toMatchObject({ status: 'running', total: 2, completed: 0, currentPath: 'a.CR2' });
  finish(photo('a')); await adding;
  expect(open.mock.calls).toEqual([['disk', 'a.CR2'], ['disk', 'b.CR2']]);
  expect(api.list).toHaveBeenCalledTimes(1);
  expect(api.preview).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, saveStatus: 'Unsaved changes', folderRevisions: { [JSON.stringify(['disk', 'a.CR2'])]: 1, [JSON.stringify(['disk', 'b.CR2'])]: 1 },
    folderBatch: { status: 'completed', total: 2, completed: 2, addedIds: ['a', 'b'], errors: [], currentPath: null } });
  expect(editor.getSnapshot().images.map(image => image.id).sort()).toEqual(['a', 'b']);
  expect(editor.hasUnsaved()).toBe(true);

  const firstRevisions = editor.getSnapshot().folderRevisions;
  open.mockImplementation(async (_folder, path) => photo(path === 'a.CR2' ? 'a' : 'b', -1));
  for (let repeat = 0; repeat < 3; repeat++) await editor.addFolderPhotos('disk', ['a.CR2', 'a.CR2']);
  // Repeated additions replace one scalar; they never append per-success metadata.
  expect(editor.getSnapshot().folderRevisions).toEqual({ [JSON.stringify(['disk', 'a.CR2'])]: 4, [JSON.stringify(['disk', 'b.CR2'])]: 1 });
  expect(firstRevisions).toEqual({ [JSON.stringify(['disk', 'a.CR2'])]: 1, [JSON.stringify(['disk', 'b.CR2'])]: 1 });
  expect(editor.getSnapshot().images.map(image => image.id).sort()).toEqual(['a', 'b']);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, saveStatus: 'Unsaved changes' });
  expect(editor.hasUnsaved()).toBe(true);
});

it('reports per-file failures and stops only after the current preparation when cancelled', async () => {
  await setup();
  let finish!: (record: ImageRecord) => void;
  const open = vi.spyOn(api, 'folderOpen').mockRejectedValueOnce(new Error('Source changed')).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const adding = editor.addFolderPhotos('disk', ['bad.CR2', 'good.CR2', 'skipped.CR2']);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  editor.cancelFolderBatch();
  expect(editor.getSnapshot().folderBatch).toMatchObject({ status: 'running', cancelling: true, currentPath: 'good.CR2' });
  finish(photo('good')); await adding;
  expect(open).toHaveBeenCalledTimes(2);
  expect(editor.getSnapshot().folderBatch).toMatchObject({ status: 'cancelled', total: 3, completed: 1, addedIds: ['good'], currentPath: null, errors: [{ path: 'bad.CR2', message: 'Source changed' }] });
  expect(editor.getSnapshot().selectedId).toBe('a');
});

it.each(['resolve', 'reject'])('stops batch publication and subsequent preparations on disposal during %s', async outcome => {
  await setup();
  let resolve!: (record: ImageRecord) => void; let reject!: (error: Error) => void;
  const open = vi.spyOn(api, 'folderOpen').mockReturnValue(new Promise((yes, no) => { resolve = yes; reject = no; }));
  const adding = editor.addFolderPhotos('disk', ['b.CR2', 'c.CR2']);
  editor.dispose(); const snapshot = editor.getSnapshot();
  if (outcome === 'resolve') resolve(photo('b')); else reject(new Error('Late failure'));
  await adding;
  expect(editor.getSnapshot()).toBe(snapshot);
  expect(open).toHaveBeenCalledTimes(1);
});

it('guards conflicting mutations during a batch and rejects over-limit batches without partial implicit selection', async () => {
  await setup();
  const open = vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  await editor.addFolderPhotos('disk', Array.from({ length: 201 }, (_, i) => `${i}.CR2`));
  expect(open).not.toHaveBeenCalled();
  expect(editor.getSnapshot().error).toMatch(/200/);
  let finish!: (record: ImageRecord) => void;
  open.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const importing = vi.spyOn(api, 'import'); const removing = vi.spyOn(trashApi, 'remove');
  const hdr = vi.spyOn(api, 'startHDR'); const focus = vi.spyOn(api, 'startFocus'); const noise = vi.spyOn(api, 'startNoise');
  const adding = editor.addFolderPhotos('disk', ['b.CR2']);
  await editor.addFolderPhotos('disk', ['other.CR2']);
  expect(await editor.openFolder('disk', 'other.CR2')).toBeNull();
  await editor.importFiles([new File(['a'], 'a.jpg')]); await editor.removeSelected();
  await editor.startHDR({} as never); await editor.startFocus({} as never); await editor.startNoise({} as never);
  expect(importing).not.toHaveBeenCalled(); expect(removing).not.toHaveBeenCalled();
  expect(hdr).not.toHaveBeenCalled(); expect(focus).not.toHaveBeenCalled(); expect(noise).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledTimes(1);
  finish(photo('b')); await adding;
});

it('develops only the successful added set explicitly, after flushing edits, without preparing or reloading again', async () => {
  await setup();
  vi.spyOn(api, 'folderOpen').mockResolvedValueOnce(photo('b', -1)).mockRejectedValueOnce(new Error('Bad file')).mockResolvedValueOnce(photo('c'));
  await editor.addFolderPhotos('disk', ['b.CR2', 'bad.CR2', 'c.CR2']);
  editor.change({ exposure: 2 });
  vi.spyOn(api, 'save').mockRejectedValueOnce(new Error('Disk full')).mockResolvedValue(photo('a', 2));
  expect(await editor.developFolderBatch()).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, saveStatus: 'Save failed' });
  expect(await editor.recoverWrite('a')).toBe(true);
  expect(await editor.developFolderBatch()).toEqual(['b', 'c']);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'b', adjustments: { exposure: -1 }, switching: false });
  expect(api.folderOpen).toHaveBeenCalledTimes(3); expect(api.list).toHaveBeenCalledTimes(1);
  await editor.select('a'); expect(editor.getSnapshot().canUndo).toBe(true);
});

it.each(['navigation', 'disposal'])('aborts added-photo preview activation on %s and ignores responses even when abort is ignored', async action => {
  await setup(); vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  await editor.addFolderPhotos('disk', ['b.CR2']);
  let finish!: (preview: Awaited<ReturnType<typeof api.preview>>) => void;
  vi.mocked(api.preview).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const opening = editor.developFolderBatch();
  await vi.waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
  const signal = vi.mocked(api.preview).mock.calls.at(-1)![2];
  expect(signal).toBeInstanceOf(AbortSignal);
  if (action === 'navigation') editor.cancelFolderOpen(); else editor.dispose();
  expect(signal!.aborted).toBe(true);
  finish({ image: 'late', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  expect(await opening).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', preview: { image: 'cached' } });
});
it('keeps the previous edit session on an added-preview error and can retry the same successful set', async () => {
  await setup(); vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  await editor.addFolderPhotos('disk', ['b.CR2']);
  vi.mocked(api.preview).mockRejectedValueOnce(new Error('Source changed'));
  expect(await editor.developFolderBatch()).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', preview: { image: 'cached' }, error: 'Source changed', switching: false });
  expect(await editor.developFolderBatch()).toEqual(['b']);
});
it('cancels explicit added-photo activation while save is pending without suppressing a newer activation', async () => {
  await setup(); vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  await editor.addFolderPhotos('disk', ['b.CR2']);
  let finish!: (value: boolean) => void;
  vi.spyOn(editor, 'flush').mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(true);
  const old = editor.developFolderBatch();
  editor.cancelFolderOpen();
  const current = editor.developFolderBatch();
  finish(true);
  expect(await old).toBeNull(); expect(await current).toEqual(['b']);
  expect(api.preview).toHaveBeenCalledTimes(2);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'b', switching: false, error: null });
});

it.each(['resolve', 'reject'])('does not publish a pending real save or added activation after disposal during %s', async outcome => {
  await setup(); vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  await editor.addFolderPhotos('disk', ['b.CR2']);
  editor.change({ exposure: 2 });
  let finish!: (record: ImageRecord) => void; let fail!: (error: Error) => void;
  vi.spyOn(api, 'save').mockReturnValue(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  const opening = editor.developFolderBatch();
  expect(api.save).toHaveBeenCalledOnce();
  editor.dispose(); const snapshot = editor.getSnapshot();
  if (outcome === 'resolve') finish(photo('a', 2)); else fail(new Error('Late save failure'));
  expect(await opening).toBeNull();
  expect(editor.getSnapshot()).toBe(snapshot);
});

it('blocks folder open on failed flush and preserves adjustments, history, selection and pixels for retry', async () => {
  await setup(); editor.change({ exposure: 2 });
  vi.spyOn(api, 'save').mockRejectedValue(new Error('Disk full'));
  const open = vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  expect(await editor.openFolder('disk', 'b.CR2')).toBeNull();
  expect(open).not.toHaveBeenCalled();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, preview: { image: 'cached' }, saveStatus: 'Save failed', switching: false });
  expect(editor.hasUnsaved()).toBe(true);
  vi.mocked(api.save).mockResolvedValue(photo('a', 2));
  expect(await editor.recoverWrite('a')).toBe(true);
  vi.mocked(api.list).mockResolvedValue([photo('a', 2), photo('b', -1)]);
  open.mockResolvedValue(photo('b', -1));
  expect(await editor.openFolder('disk', 'b.CR2')).toBe('b');
  expect(editor.getSnapshot().adjustments?.exposure).toBe(-1);
  await editor.select('a');
  expect(editor.getSnapshot()).toMatchObject({ adjustments: { exposure: 2 }, canUndo: true });
});
it.each(['open', 'catalog'])('ignores disposal during pending folder %s without changing the old edit session', async phase => {
  await setup();
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(api, 'folderOpen').mockImplementation(async () => { if (phase === 'open') await delayed; return photo('b'); });
  vi.mocked(api.list).mockImplementation(async () => { if (phase === 'catalog') await delayed; return [photo('a'), photo('b')]; });
  const opening = editor.openFolder('disk', 'b.CR2');
  await vi.waitFor(() => expect(phase === 'open' ? api.folderOpen : api.list).toHaveBeenCalledTimes(phase === 'open' ? 1 : 2));
  editor.dispose(); finish();
  expect(await opening).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', preview: { image: 'cached' } });
});

it('does not release a newer open or report an obsolete error when a canceled open fails last', async () => {
  await setup();
  let failOld!: (error: Error) => void;
  let finishNew!: (image: ImageRecord) => void;
  vi.spyOn(api, 'folderOpen')
    .mockReturnValueOnce(new Promise((_resolve, reject) => { failOld = reject; }))
    .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve; }));
  const obsolete = editor.openFolder('disk', 'b.CR2');
  await vi.waitFor(() => expect(api.folderOpen).toHaveBeenCalledTimes(1));
  editor.cancelFolderOpen();
  const current = editor.openFolder('disk', 'c.CR2');
  await vi.waitFor(() => expect(api.folderOpen).toHaveBeenCalledTimes(2));
  failOld(new Error('obsolete offline error'));
  expect(await obsolete).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', switching: true, error: null });
  finishNew(photo('c'));
  expect(await current).toBe('c');
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'c', switching: false, error: null });
});

it('does not cancel a newer catalog reload when navigation cancels an already superseded folder open', async () => {
  await setup();
  let finishOpen!: (image: ImageRecord) => void;
  let finishLoad!: (images: ImageRecord[]) => void;
  vi.spyOn(api, 'folderOpen').mockReturnValue(new Promise(resolve => { finishOpen = resolve; }));
  const opening = editor.openFolder('disk', 'b.CR2');
  await vi.waitFor(() => expect(api.folderOpen).toHaveBeenCalledTimes(1));
  vi.mocked(api.list).mockReturnValue(new Promise(resolve => { finishLoad = resolve; }));
  const loading = editor.load();
  editor.cancelFolderOpen();
  finishOpen(photo('b')); finishLoad([photo('a'), photo('c')]);
  await loading; await opening;
  expect(editor.getSnapshot()).toMatchObject({ loading: false, selectedId: 'a' });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['a', 'c']);
});

it('does not select an obsolete folder photograph when cancellation occurs during selection flush', async () => {
  await setup();
  vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  let finish!: (saved: boolean) => void;
  const saving = new Promise<boolean>(resolve => { finish = resolve; });
  vi.spyOn(editor, 'flush').mockResolvedValueOnce(true).mockReturnValueOnce(saving);
  const opening = editor.openFolder('disk', 'b.CR2');
  await vi.waitFor(() => expect(editor.flush).toHaveBeenCalledTimes(2));
  editor.cancelFolderOpen();
  finish(true);
  expect(await opening).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', switching: false, preview: { image: 'cached' } });
});

it('does not complete a folder activation after disposal while its preview is pending', async () => {
  await setup();
  vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  let finish!: (value: Awaited<ReturnType<typeof api.preview>>) => void;
  const pendingPreview = new Promise<Awaited<ReturnType<typeof api.preview>>>(resolve => { finish = resolve; });
  vi.mocked(api.preview).mockReturnValue(pendingPreview);
  const opening = editor.openFolder('disk', 'b.CR2');
  await vi.waitFor(() => expect(editor.getSnapshot().selectedId).toBe('b'));
  editor.dispose();
  finish({ image: 'late', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  expect(await opening).toBeNull();
  expect(editor.getSnapshot().preview).toBeNull();
});

it('marks retained pixels stale if reopening their own disk source fails', async () => {
  await setup();
  const linked = { ...photo('b'), source: { kind: 'linked' as const, folder_id: 'disk', relative_path: 'b.CR2' } };
  vi.spyOn(api, 'folderOpen').mockResolvedValue(linked);
  await editor.openFolder('disk', 'b.CR2');
  vi.mocked(api.folderOpen).mockRejectedValue(new Error('Folder disconnected or unavailable'));
  expect(await editor.openFolder('disk', 'b.CR2')).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'b', preview: { image: 'cached' }, previewError: 'Folder disconnected or unavailable' });
  vi.mocked(api.folderOpen).mockResolvedValue(linked);
  vi.mocked(api.preview).mockClear();
  expect(await editor.openFolder('disk', 'b.CR2')).toBe('b');
  expect(api.preview).toHaveBeenCalledTimes(1);
  expect(editor.getSnapshot().previewError).toBeNull();
});
it('keeps the active edit session on failed source open or catalog refresh, without loading stale edits', async () => {
  await setup(); editor.change({ exposure: 2 });
  vi.spyOn(api, 'save').mockResolvedValue(photo('a', 2));
  const open = vi.spyOn(api, 'folderOpen').mockRejectedValue(new Error('Folder disconnected or unavailable'));
  expect(await editor.openFolder('disk', 'b.CR2')).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, preview: { image: 'cached' }, error: 'Folder disconnected or unavailable' });
  open.mockResolvedValue(photo('b'));
  vi.mocked(api.list).mockRejectedValue(new Error('Catalog unavailable'));
  expect(await editor.openFolder('disk', 'b.CR2')).toBeNull();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, switching: false });
});
