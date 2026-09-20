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
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: '' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'cached', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  editor = new Editor(); await editor.load();
}
it('blocks folder open on failed flush and preserves adjustments, history, selection and pixels for retry', async () => {
  await setup(); editor.change({ exposure: 2 });
  vi.spyOn(api, 'save').mockRejectedValue(new Error('Disk full'));
  const open = vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('b'));
  expect(await editor.openFolder('disk', 'b.CR2')).toBeNull();
  expect(open).not.toHaveBeenCalled();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true, preview: { image: 'cached' }, saveStatus: 'Save failed', switching: false });
  expect(editor.hasUnsaved()).toBe(true);
  vi.mocked(api.save).mockResolvedValue(photo('a', 2));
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
