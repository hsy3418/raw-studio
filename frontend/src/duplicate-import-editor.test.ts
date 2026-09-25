import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api, APIError, DuplicateImport, ImportCheckIncomplete } from './api';
import { defaults, type ImageRecord } from './types';
const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults() });
it.each([true, false])('retains a known incomplete check separately for explicit copy (activate=%s)', async activate => {
  const file = new File(['same'], 'renamed.CR2');
  vi.spyOn(api, 'import').mockRejectedValue(new ImportCheckIncomplete('Candidate unreadable'));
  const result = await editor.importFiles([file], { activate });
  expect(result).toEqual({ addedIds: [], failed: [], checkIncomplete: [{ file, message: 'Candidate unreadable' }] });
  expect(editor.getSnapshot().images).toHaveLength(1);
  expect(api.import).toHaveBeenCalledTimes(1);
});
it.each([true, false])('never retains or resends unknown uploads (activate=%s)', async activate => {
  vi.spyOn(api, 'import').mockRejectedValueOnce(new APIError('Storage unavailable', 503)).mockRejectedValueOnce(new Error('Connection lost'));
  const result = await editor.importFiles([new File(['a'], 'a.CR2'), new File(['b'], 'b.CR2')], { activate });
  expect(result).toEqual({ addedIds: [], failed: [
    { filename: 'a.CR2', message: expect.stringMatching(/outcome unknown.*Check Catalog.*not be resent automatically/) },
    { filename: 'b.CR2', message: expect.stringMatching(/outcome unknown.*Check Catalog.*not be resent automatically/) },
  ] });
  expect(api.import).toHaveBeenCalledTimes(2);
});
it('creates an explicit independent copy without changing the existing draft', async () => {
  editor.change({ exposure: 2 });
  const file = new File(['same'], 'renamed.CR2');
  vi.spyOn(api, 'import').mockResolvedValue(photo('copy'));
  expect(await editor.importFiles([file], { activate: false, duplicatePolicy: 'copy' })).toEqual({ addedIds: ['copy'], failed: [] });
  expect(api.import).toHaveBeenCalledExactlyOnceWith(file, 'copy');
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: { exposure: 2 }, canUndo: true });
  await editor.select('copy'); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
it('makes a duplicate absent from the loaded Catalog revealable without activation or additions', async () => {
  const file = new File(['same'], 'renamed.CR2');
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(photo('external')));
  expect((await editor.importFiles([file], { activate: false }))?.addedIds).toEqual([]);
  expect(editor.getSnapshot().images.map(image => image.id)).toContain('external');
  expect(editor.getSnapshot().selectedId).toBe('a');
});
it('bounds retained File references by rejecting oversized batches before any upload', async () => {
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(photo('a')));
  const files = Array.from({ length: 201 }, (_, n) => new File(['same'], `${n}.CR2`));
  expect(await editor.importFiles(files, { activate: false })).toBeNull();
  expect(editor.getSnapshot().error).toMatch(/1–200.*photographs/);
  expect(api.import).not.toHaveBeenCalled();
});
it('accepts 200 files and distinguishes same-batch duplicates and failures from additions', async () => {
  const files = Array.from({ length: 200 }, (_, n) => new File(['same'], `${n}.CR2`));
  vi.spyOn(api, 'import').mockResolvedValueOnce(photo('new')).mockRejectedValueOnce(new APIError('Invalid image', 422)).mockRejectedValue(new DuplicateImport(photo('new')));
  const outcome = await editor.importFiles(files, { activate: false });
  expect(outcome?.addedIds).toEqual(['new']); expect(outcome?.failed).toEqual([{ filename: '1.CR2', message: 'Invalid image' }]);
  expect(outcome?.duplicates).toHaveLength(198);
  expect(editor.getSnapshot().images.filter(image => image.id === 'new')).toHaveLength(1);
});
it('disposal drops a late duplicate and never sends the next queued file', async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(api, 'import').mockReturnValue(new Promise((_, no) => { reject = no; }));
  const pending = editor.importFiles([new File(['x'], 'first.CR2'), new File(['x'], 'second.CR2')], { activate: false });
  editor.dispose(); const before = editor.getSnapshot(); reject(new DuplicateImport(photo('a')));
  expect(await pending).toBeNull(); expect(editor.getSnapshot()).toBe(before); expect(api.import).toHaveBeenCalledTimes(1);
});
let editor: Editor;
beforeEach(async () => {
  vi.useFakeTimers(); sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'pixels', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
  editor = new Editor(); await editor.load();
});
afterEach(() => { editor.dispose(); vi.restoreAllMocks(); vi.useRealTimers(); });
it.each(['g1', 'g2'])('reconciles arriving linked duplicates by generation (%s)', async generation => {
  const linked = (generation: string): ImageRecord => ({ ...photo('linked'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.CR2', generation } });
  vi.mocked(api.list).mockResolvedValue([linked('g1')]);
  await editor.load(); await editor.select('linked');
  editor.change({ exposure: 2 });
  const before = editor.getSnapshot();
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(linked(generation)));
  const outcome = await editor.importFiles([new File(['same'], 'renamed.CR2')], { activate: false });
  expect(outcome?.duplicates?.[0].image.source?.generation).toBe(generation);
  expect(editor.getSnapshot().images.find(image => image.id === 'linked')?.source?.generation).toBe(generation);
  if (generation === 'g1') {
    expect(editor.getSnapshot()).toMatchObject({ selectedId: 'linked', adjustments: before.adjustments, canUndo: true });
    expect(editor.getSnapshot().images[0]).toBe(before.images[0]);
  } else {
    expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null, preview: null, canUndo: false, saveStatus: 'Source changed — select photograph again' });
    expect(editor.getSnapshot().error).toMatch(/was replaced.*unsaved edits were cleared/);
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.save).not.toHaveBeenCalled();
    await editor.select('linked');
    expect(editor.getSnapshot()).toMatchObject({ adjustments: { exposure: 0 }, canUndo: false });
  }
});
it('reports renamed duplicates separately without replacing the existing record, live draft or history', async () => {
  editor.change({ exposure: 2 });
  const before = editor.getSnapshot(); const file = new File(['same'], 'renamed.CR2');
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(photo('a')));
  expect(await editor.importFiles([file], { activate: false })).toEqual({ addedIds: [], failed: [], duplicates: [{ file, image: photo('a') }] });
  expect(api.import).toHaveBeenCalledExactlyOnceWith(file);
  expect(editor.getSnapshot().images[0]).toBe(before.images[0]);
  expect(editor.getSnapshot()).toMatchObject({ selectedId: 'a', adjustments: before.adjustments, preview: before.preview, error: null, canUndo: true });
  expect(api.save).not.toHaveBeenCalled(); expect(api.preview).toHaveBeenCalledTimes(1);
  editor.undo(); expect(editor.getSnapshot().adjustments?.exposure).toBe(0);
});
