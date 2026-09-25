import { trashApi } from './trash-api';
import { removalReceipt } from './test/trash';
import { afterEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api } from './api';
import { thumbnailURL } from './Library';
import { defaults, type ImageRecord } from './types';
const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 100, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults() });
let editor: Editor;
afterEach(() => { editor?.dispose(); vi.useRealTimers(); });
async function setup(images = [photo('a'), photo('b')]) {
  vi.useFakeTimers();
  vi.spyOn(api, 'list').mockResolvedValue(images);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'pixels', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  editor = new Editor(); await editor.load();
}
it('snapshots 200 ordered targets and the patch, refuses a second writer and publishes only bounded catalog updates', async () => {
  await setup();
  const images = [photo('a'), ...Array.from({ length: 199 }, (_, index) => photo(String(index)))];
  vi.mocked(api.list).mockResolvedValue(images); await editor.load();
  let finish!: (value: { id: string; review: NonNullable<ImageRecord['review']> }) => void;
  const writer = vi.spyOn(api, 'review').mockImplementation(async id => ({ id, review: { flag: 'picked', rating: 0 } }));
  writer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const listener = vi.fn(); const unsubscribe = editor.subscribe(listener);
  const ids = images.map(image => image.id); const assignment = { flag: 'picked' as 'picked' | 'rejected' };
  const batch = editor.classify(ids, assignment);
  expect(await editor.classify(['1'], { flag: 'rejected' })).toBeNull();
  ids.reverse(); assignment.flag = 'rejected';
  finish({ id: 'a', review: { flag: 'picked', rating: 0 } }); await batch;
  expect(writer.mock.calls.map(([id]) => id)).toEqual(images.map(image => image.id));
  expect(writer.mock.calls.every(([, patch]) => patch.flag === 'picked')).toBe(true);
  expect(listener.mock.calls.length).toBeLessThanOrEqual(3);
  expect(editor.getSnapshot().reviewBatch?.succeeded).toHaveLength(200);
  expect(await editor.classify([...images.map(image => image.id), 'extra'], { rating: 1 })).toBeNull();
  expect(writer).toHaveBeenCalledTimes(200);
  unsubscribe();
});

it('does not leave review protection behind when an unknown batch target is refused', async () => {
  await setup();
  expect(await editor.classify(['a', 'missing'], { flag: 'picked' })).toBeNull();
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a'), review: { flag: 'rejected', rating: 2 } }, photo('b')]);
  await editor.load();
  expect(editor.getSnapshot().images[0].review).toEqual({ flag: 'rejected', rating: 2 });
});

it('ignores a catalog response started while deletion was still pending', async () => {
  await setup();
  let finishDelete!: () => void;
  vi.spyOn(trashApi, 'remove').mockImplementation((id, request) => new Promise(resolve => { finishDelete = () => { void removalReceipt(id, request).then(resolve); }; }));
  const deleting = editor.removeSelected();
  await vi.advanceTimersByTimeAsync(0);
  const requests = vi.mocked(api.list).mock.calls.length;
  await editor.load();
  expect(api.list).toHaveBeenCalledTimes(requests);
  finishDelete(); await deleting;
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['b']);
  expect(editor.getSnapshot().loading).toBe(false);
});

it('does not treat untouched catalog records as fresh when another photo finishes saving', async () => {
  await setup();
  let finish!: (result: { id: string; review: NonNullable<ImageRecord['review']> }) => void;
  vi.spyOn(api, 'review').mockResolvedValueOnce({ id: 'b', review: { flag: 'picked', rating: 0 } })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const batch = editor.classify(['b', 'a'], { flag: 'picked' });
  await Promise.resolve();
  vi.spyOn(api, 'save').mockResolvedValue({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } });
  editor.change({ exposure: 1 }); await editor.flush();
  finish({ id: 'a', review: { flag: 'picked', rating: 0 } }); await batch;
  expect(editor.getSnapshot().images.find(image => image.id === 'b')?.review?.flag).toBe('picked');
});

it.each([false, true])('ignores an old adjustment response after a linked generation is replaced (queued edit: %s)', async queuedEdit => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', generation }, review: { flag: 'unflagged', rating: 0 } });
  await setup([linked('old'), photo('b')]);
  let finish!: (image: ImageRecord) => void;
  const writer = vi.spyOn(api, 'save').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  editor.change({ exposure: 1 }); const saving = editor.flush();
  expect(editor.getSnapshot().saveStatus).toBe('Saving…');
  if (queuedEdit) editor.change({ exposure: 2 }); // This revision must never reach the new original.
  vi.mocked(api.list).mockResolvedValue([linked('new'), photo('b')]); await editor.load();
  expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null, preview: null,
    previewBusy: false, canUndo: false, canRedo: false, before: false, saveStatus: 'Source changed — select photograph again' });
  expect(editor.getSnapshot().error).toMatch(/a.CR2.*replaced.*unsaved edits.*cleared.*Select.*again/i);
  expect(editor.hasUnsaved()).toBe(false);
  expect(await editor.flush()).toBe(true);
  finish({ ...linked('old'), review: { flag: 'picked', rating: 5 }, adjustments: { ...defaults(), exposure: 1 } });
  expect(await saving).toBe(false);
  expect(editor.getSnapshot().images[0]).toEqual(linked('new'));
  expect(editor.getSnapshot().saveStatus).toBe('Source changed — select photograph again');
  // Neither timers, reset, nor reconnect may silently reactivate the old edits.
  editor.reset(); editor.change({ exposure: 4 }); editor.undo(); editor.redo();
  await vi.advanceTimersByTimeAsync(1000);
  await editor.load();
  expect(editor.getSnapshot().selectedId).toBeNull();
  expect(await editor.flush()).toBe(true);
  expect(writer).toHaveBeenCalledTimes(1);
  // Existing selection and reset APIs provide explicit, usable recovery.
  await editor.select('a');
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: defaults(), canUndo: false, canRedo: false, error: null, saveStatus: 'Saved locally' });
  writer.mockImplementation(async (id, adjustments) => ({ ...linked('new'), id, adjustments }));
  editor.change({ exposure: 3 }); expect(await editor.flush()).toBe(true);
  editor.reset(); expect(await editor.flush()).toBe(true);
  expect(writer.mock.calls.map(([, adjustments]) => adjustments.exposure)).toEqual([1, 3, 0]);
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
});

it.each(['load', 'folder addition', 'stack browsing'] as const)('fences debounced edits when %s observes a replacement before saving starts', async request => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', generation }, adjustments: { ...defaults(), exposure: -1 } });
  await setup([linked('old'), photo('b')]);
  const writer = vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...linked('new'), id, adjustments }));
  editor.change({ exposure: 2 });
  if (request === 'folder addition') {
    vi.spyOn(api, 'folderOpen').mockResolvedValue(linked('new'));
    await editor.addFolderPhotos('folder', ['a.CR2']);
  } else {
    vi.mocked(api.list).mockResolvedValue([linked('new'), photo('b')]);
    if (request === 'stack browsing') {
      const saved = new Map([['raw-studio.hdr-job', 'job']]);
      vi.stubGlobal('sessionStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) });
      const job = { id: 'job', status: 'running' as const, result_id: null, progress: 0, stage: 'test', error: null };
      vi.spyOn(api, 'hdrJob').mockResolvedValue(job);
      vi.spyOn(api, 'cancelHDR').mockResolvedValue({ ...job, status: 'cancelled' });
      await editor.load();
      await editor.loadLibraryForBrowsing();
      await editor.cancelHDR();
    } else await editor.load();
  }
  expect(editor.getSnapshot().images[0]).toEqual(linked('new'));
  expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null, canUndo: false, canRedo: false });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await editor.flush()).toBe(true); expect(writer).not.toHaveBeenCalled();
  await editor.select('a');
  expect(editor.getSnapshot().adjustments?.exposure).toBe(-1);
  editor.reset(); expect(await editor.flush()).toBe(true);
  expect(writer.mock.calls.map(([, adjustments]) => adjustments.exposure)).toEqual([0]);
});

it.each(['resolve', 'reject'] as const)('does not let an obsolete adjustment %s clobber a newly selected session', async outcome => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', generation } });
  await setup([linked('old'), photo('b')]);
  let finish!: (image: ImageRecord) => void; let fail!: (error: Error) => void;
  const writer = vi.spyOn(api, 'save').mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  editor.change({ exposure: 1 }); const oldSaving = editor.flush();
  vi.mocked(api.list).mockResolvedValue([linked('new'), photo('b')]); await editor.load();
  await editor.select('a');
  editor.change({ exposure: 3 });
  let finishNew!: (image: ImageRecord) => void;
  writer.mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  const newSaving = editor.flush();
  const active = editor.getSnapshot();
  if (outcome === 'resolve') finish({ ...linked('old'), adjustments: { ...defaults(), exposure: 1 } });
  else fail(new Error('Old source save failed'));
  expect(await oldSaving).toBe(false);
  expect(editor.getSnapshot()).toBe(active);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 3 }, saveStatus: 'Saving…', error: null });
  finishNew({ ...linked('new'), adjustments: { ...defaults(), exposure: 3 } });
  expect(await newSaving).toBe(true);
  expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
  editor.undo(); expect(editor.getSnapshot().adjustments).toEqual(defaults());
  expect(writer.mock.calls.map(([, adjustments]) => adjustments.exposure)).toEqual([1, 3]);
});

it('settles a blocked selection after replacement and allows a fresh explicit selection', async () => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', generation } });
  await setup([linked('old'), photo('b')]);
  let finish!: (image: ImageRecord) => void;
  vi.spyOn(api, 'save').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  editor.change({ exposure: 1 });
  const switching = editor.select('b');
  vi.mocked(api.list).mockResolvedValue([linked('new'), photo('b')]); await editor.load();
  finish(linked('old')); await switching;
  expect(editor.getSnapshot()).toMatchObject({ selectedId: null, switching: false, saveStatus: 'Source changed — select photograph again' });
  await editor.select('b');
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'b', switching: false, error: null, saveStatus: 'Saved locally' });
});

it.each(['old', 'new'])('starts a fresh edit session after deletion and reindexing with generation %s', async generation => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', generation } });
  await setup([linked('old'), photo('b')]);
  let finish!: (image: ImageRecord) => void;
  const writer = vi.spyOn(api, 'save').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const remove = vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  editor.change({ exposure: 1 }); const saving = editor.flush();
  const deleting = editor.removeSelected();
  expect(remove).not.toHaveBeenCalled();
  finish({ ...linked('old'), adjustments: { ...defaults(), exposure: 1 } });
  expect(await saving).toBe(true); await deleting;
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'b', deleting: false, saveStatus: 'Saved locally' });
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['b']);
  vi.spyOn(api, 'folderOpen').mockResolvedValue(linked(generation));
  await editor.addFolderPhotos('folder', ['a.CR2']);
  await editor.select('a');
  expect(editor.getSnapshot()).toMatchObject({ adjustments: defaults(), canUndo: false, canRedo: false });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await editor.flush()).toBe(true);
  expect(writer).toHaveBeenCalledTimes(1);
  writer.mockImplementation(async (id, adjustments) => ({ ...linked(generation), id, adjustments }));
  editor.change({ exposure: 3 }); expect(await editor.flush()).toBe(true);
  expect(writer.mock.calls.map(([, adjustments]) => adjustments.exposure)).toEqual([1, 3]);
});

it.each(['deleted', 'reindexed', 'external replacement'] as const)('ignores a late review PATCH for a %s generation', async replacement => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', ...{ generation } }, review: { flag: 'unflagged', rating: 0 } });
  await setup([linked('old'), photo('b')]);
  let finish!: (result: { id: string; review: NonNullable<ImageRecord['review']> }) => void;
  vi.spyOn(api, 'review').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const batch = editor.classify(['a'], { flag: 'picked' });
  if (replacement !== 'external replacement') {
    // A separate client removes it while this review is in flight.
    vi.mocked(api.list).mockResolvedValue([photo('b')]);
    await editor.refreshCatalog();
  }
  if (replacement !== 'deleted') {
    vi.mocked(api.list).mockResolvedValue([linked('new'), photo('b')]); await editor.load();
  }
  finish({ id: 'a', review: { flag: 'picked', rating: 5 } }); await batch;
  if (replacement === 'deleted') {
    expect(editor.getSnapshot().images.some(image => image.id === 'a')).toBe(false);
    vi.spyOn(api, 'folderOpen').mockResolvedValue(linked('new'));
    await editor.addFolderPhotos('folder', ['a.CR2']);
  }
  expect(editor.getSnapshot().images.find(image => image.id === 'a')?.review).toEqual({ flag: 'unflagged', rating: 0 });
});

it('honors default review when a deleted linked image is reindexed with the same ID', async () => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', ...{ generation } }, review: { flag: 'unflagged', rating: 0 } });
  await setup([linked('old'), photo('b')]);
  vi.spyOn(api, 'review').mockResolvedValue({ id: 'a', review: { flag: 'picked', rating: 4 } });
  await editor.classify(['a'], { flag: 'picked', rating: 4 });
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  await editor.removeSelected();
  expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['b']);
  vi.spyOn(api, 'folderOpen').mockResolvedValue(linked('new'));
  await editor.addFolderPhotos('folder', ['a.CR2']);
  expect(editor.getSnapshot().images.find(image => image.id === 'a')?.review).toEqual({ flag: 'unflagged', rating: 0 });
});

it.each(['load', 'openFolder', 'stack browsing', 'hdr', 'focus', 'noise'] as const)('accepts external review edits from a fresh %s catalog request after a successful classification', async request => {
  await setup();
  vi.spyOn(api, 'review').mockResolvedValue({ id: 'b', review: { flag: 'picked', rating: 0 } });
  await editor.classify(['b'], { flag: 'picked' });
  expect(editor.getSnapshot().images[1].review?.flag).toBe('picked');
  const images: ImageRecord[] = [photo('a'), { ...photo('b'), review: { flag: 'rejected', rating: 5 } }];
  vi.mocked(api.list).mockResolvedValue(images);
  if (request === 'load') await editor.load();
  else if (request === 'openFolder') {
    vi.spyOn(api, 'folderOpen').mockResolvedValue(photo('a'));
    await editor.openFolder('folder', 'a.CR2');
  } else {
    const kind = request === 'stack browsing' ? 'hdr' : request;
    const saved = new Map([[`raw-studio.${kind}-job`, 'job']]);
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) });
    images.push({ ...photo('result'), kind });
    vi.spyOn(api, `${kind}Job`).mockResolvedValue({ id: 'job', status: request === 'stack browsing' ? 'running' : 'succeeded', result_id: 'result', progress: 100, stage: 'test', error: null });
    await editor.load();
    if (request === 'stack browsing') await editor.loadLibraryForBrowsing();
  }
  expect(editor.getSnapshot().images.find(image => image.id === 'b')?.review).toEqual({ flag: 'rejected', rating: 5 });
});

it('retains known review during a stale catalog response while a later classification fails', async () => {
  await setup();
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a'), review: { flag: 'picked', rating: 4 } }, photo('b')]);
  await editor.load();
  let finish!: (reason: Error) => void;
  vi.spyOn(api, 'review').mockImplementation(() => new Promise((_, reject) => { finish = reject; }));
  const batch = editor.classify(['a'], { flag: 'rejected' });
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b')]);
  await editor.load();
  expect(editor.getSnapshot().images[0].review).toEqual({ flag: 'picked', rating: 4 });
  finish(new Error('Disk unavailable')); await batch;
  expect(editor.getSnapshot().images[0].review).toEqual({ flag: 'picked', rating: 4 });
  expect(editor.getSnapshot().reviewBatch?.failed).toEqual([{ id: 'a', filename: 'a.CR2', message: 'Disk unavailable' }]);
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a'), review: { flag: 'unflagged', rating: 2 } }, photo('b')]);
  await editor.load();
  expect(editor.getSnapshot().images[0].review).toEqual({ flag: 'unflagged', rating: 2 });
});

it('merges only review into latest catalog while pending saves, edits and history survive stale responses', async () => {
  await setup();
  let finishSave!: (image: ImageRecord) => void;
  vi.spyOn(api, 'save').mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
  editor.change({ exposure: 1 }); const saving = editor.flush();
  editor.change({ exposure: 2 });
  let finishReview!: (result: { id: string; review: NonNullable<ImageRecord['review']> }) => void;
  vi.spyOn(api, 'review').mockImplementation(() => new Promise(resolve => { finishReview = resolve; }));
  const url = thumbnailURL(editor.getSnapshot().images[0]);
  const previewRequests = vi.mocked(api.preview).mock.calls.length;
  const batch = editor.classify(['a'], { flag: 'picked' });
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockImplementationOnce(() => new Promise(resolve => { finishList = resolve; }));
  const loading = editor.load();
  finishReview({ id: 'a', review: { flag: 'picked', rating: 3 } }); await batch;
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  expect(editor.getSnapshot().canUndo).toBe(true);
  expect(editor.getSnapshot().images[0].adjustments.exposure).toBe(0);
  expect(thumbnailURL(editor.getSnapshot().images[0])).toBe(url);
  expect(vi.mocked(api.preview).mock.calls).toHaveLength(previewRequests);
  // The drained PUT starts after PATCH completion, so its backend snapshot is fresh.
  vi.mocked(api.save).mockResolvedValue({ ...photo('a'), review: { flag: 'picked', rating: 3 }, adjustments: { ...defaults(), exposure: 2 } });
  finishSave({ ...photo('a'), adjustments: { ...defaults(), exposure: 1 } }); await saving;
  expect(editor.getSnapshot().images[0].review).toEqual({ flag: 'picked', rating: 3 });
  expect(editor.getSnapshot().images[0].adjustments.exposure).toBe(2);
  finishList([photo('a'), photo('b')]); await loading;
  expect(editor.getSnapshot().images[0].review).toEqual({ flag: 'picked', rating: 3 });
  expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(1);
});
