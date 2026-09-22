import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { api } from './api';
import { defaults, type ImageRecord } from './types';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults() });
let editor: Editor;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
  editor = new Editor(); await editor.load();
});
afterEach(() => { editor.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('pauses pending Develop preview work while comparing without changing edits, saving, or discarding the display snapshot', async () => {
  editor.change({ exposure: 2 });
  const state = editor.getSnapshot();
  const resume = editor.pausePreview();
  expect(editor.getSnapshot()).toBe(state);
  await vi.advanceTimersByTimeAsync(300);
  expect(api.preview).toHaveBeenCalledTimes(1);
  expect(api.save).not.toHaveBeenCalled();
  resume(); await vi.advanceTimersByTimeAsync(0);
  expect(api.preview).toHaveBeenCalledTimes(2);
  expect(editor.getSnapshot().adjustments!.exposure).toBe(2);
  resume(); await vi.advanceTimersByTimeAsync(0);
  expect(api.preview).toHaveBeenCalledTimes(2);
});

it('checks the activation guard again after a pending save before changing the Develop photograph', async () => {
  editor.change({ exposure: 2 });
  let finish!: (value: ImageRecord) => void;
  vi.mocked(api.save).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  let current = true;
  const selecting = editor.select('b', undefined, () => current);
  current = false;
  finish({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } });
  await selecting;
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(editor.getSnapshot().switching).toBe(false);
  expect(api.preview).toHaveBeenCalledTimes(1);
});

it('copies both local sessions rather than stale server adjustments and retains accurate saved/unsaved labels', async () => {
  editor.change({ exposure: 1 }); await editor.flush(); await editor.select('b');
  editor.change({ exposure: -2 });
  // Non-active recoverable sessions are part of the snapshot contract, even if
  // the ordinary switch path normally drains them before leaving Develop.
  const previous = editor['sessions'].get('a')!;
  previous.present = { ...previous.present, exposure: 3 }; ++previous.version;
  const pair = editor.comparisonSnapshot(['a', 'b'])!;
  expect(pair.map(item => item.adjustments.exposure)).toEqual([3, -2]);
  expect(pair.map(item => item.editState)).toEqual(['unsaved', 'unsaved']);
  expect(Object.isFrozen(pair)).toBe(true);
  await editor.flush();
  expect(editor.comparisonSnapshot(['a', 'b'])!.map(item => item.editState)).toEqual(['unsaved', 'saved']);
  expect(pair.map(item => item.editState)).toEqual(['unsaved', 'unsaved']);
  editor.undo();
  expect(pair[1].adjustments.exposure).toBe(-2);
});

it('hydrates saved kind defaults if a record has no in-memory session and rejects mismatched generations', () => {
  editor['sessions'].delete('b');
  const pair = editor.comparisonSnapshot(['a', 'b'])!;
  expect(pair[1].editState).toBe('saved');
  expect(pair[1].adjustments).toEqual(defaults());
  pair[1].adjustments.frame!.crop.width = .5;
  expect(editor.getSnapshot().images[1].adjustments.frame!.crop.width).toBe(1);
  editor['sessions'].get('a')!.generation = 'obsolete';
  expect(editor.comparisonSnapshot(['a', 'b'])).toBeNull();
  editor.dispose(); expect(editor.comparisonSnapshot(['a', 'b'])).toBeNull();
});

it('snapshots exactly two distinct existing records in supplied order without saving or mutating sessions', () => {
  editor.change({ exposure: 2, frame: { ...defaults().frame!, crop: { x: .1, y: .2, width: .7, height: .6 } } });
  const state = editor.getSnapshot();
  const notify = vi.fn(); editor.subscribe(notify);
  const pair = editor.comparisonSnapshot(['b', 'a']);
  expect(pair?.map(item => item.image.id)).toEqual(['b', 'a']);
  expect(pair?.map(item => item.editState)).toEqual(['saved', 'unsaved']);
  expect(pair?.[1].adjustments.exposure).toBe(2);
  expect(editor.getSnapshot()).toBe(state);
  expect(notify).not.toHaveBeenCalled(); expect(api.save).not.toHaveBeenCalled();
  for (const ids of [[], ['a'], ['a', 'a'], ['a', 'missing'], ['a', 'b', 'missing']]) expect(editor.comparisonSnapshot(ids)).toBeNull();
  pair![1].adjustments.frame!.crop.x = .9;
  pair![1].adjustments.curve[0].y = .8;
  pair![1].adjustments.lens!.distortion = true;
  pair![1].adjustments.detail!.color = 80;
  pair![0].image.adjustments.curve[0].y = .9;
  pair![0].image.filename = 'changed';
  expect(editor.getSnapshot()).toBe(state);
  expect(state.adjustments!.frame!.crop.x).toBe(.1);
  expect(state.adjustments!.curve[0].y).toBe(0);
  expect(state.adjustments!.lens!.distortion).toBe(false);
  expect(state.adjustments!.detail!.color).toBe(0);
  expect(editor.comparisonSnapshot(['b', 'a'])![0].image).toEqual(photo('b'));
  editor.undo(); expect(editor.getSnapshot().adjustments!.exposure).toBe(0);
});
