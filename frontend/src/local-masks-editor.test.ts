import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Editor } from './editor';
import { api } from './api';
import { exportApi } from './export-api';
import { imageId, settings, completedExport } from './test/export-fixtures';
import { transferFromAdjustments } from './edit-transfer';
import { hasSavedEdits } from './library-query';
import { defaults, identityLocalMasks, type ImageRecord, type LocalMasks, type Scalar } from './types';

const masks = (): LocalMasks => ({ version: 1, items: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Sky', kind: 'linear', enabled: true, inverted: false, start: { x: 0.5, y: 0.65 }, end: { x: 0.5, y: 0.35 }, exposure: -1 }] });
const photo = (id = 'a'): ImageRecord => ({ id, record_token: `token-${id}`, filename: `${id}.CR2`, width: 5760, height: 3840, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults() });

it('excludes mask metadata from Scalar controls', () => {
  expectTypeOf<'local_masks'>().not.toExtend<Scalar>();
});

it('does not classify fresh or legacy defaults as Edited, but counts saved inactive masks', () => {
  for (const kind of ['original', 'hdr', 'focus', 'noise'] as const) {
    const image = { ...photo(), kind, adjustments: defaults(kind) };
    expect(hasSavedEdits(image)).toBe(false);
    delete image.adjustments.local_masks;
    expect(hasSavedEdits(image)).toBe(false);
    image.adjustments.local_masks = masks();
    image.adjustments.local_masks.items[0].enabled = false;
    image.adjustments.local_masks.items[0].exposure = 0;
    expect(hasSavedEdits(image)).toBe(true);
  }
});

describe('local mask defaults', () => {
  it('creates an independent version-one empty group for each photograph kind', () => {
    for (const kind of [undefined, 'original', 'hdr', 'focus', 'noise'] as const) {
      const first = defaults(kind), second = defaults(kind);
      expect(first.local_masks).toEqual({ version: 1, items: [] });
      expect(first.local_masks).not.toBe(second.local_masks);
      expect(first.local_masks!.items).not.toBe(second.local_masks!.items);
    }
    expect(identityLocalMasks()).toEqual({ version: 1, items: [] });
  });
});


describe.each(['linear', 'brush'] as const)('local mask editor lifecycle: %s', kind => {
  const masks = (): LocalMasks => ({ version: 1, items: [kind === 'brush' ? { id: '11111111-1111-4111-8111-111111111111', name: 'Sky', kind: 'brush', enabled: true, inverted: false, exposure: -1, strokes: [{ operation: 'add', radius: .05, feather: .5, points: [{ x: 300000, y: 500000 }, { x: 700000, y: 500000 }] }, { operation: 'erase', radius: .02, feather: .4, points: [{ x: 500000, y: 500000 }] }] } : { id: '11111111-1111-4111-8111-111111111111', name: 'Sky', kind: 'linear', enabled: true, inverted: false, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, exposure: -1 }] });
  let editor: Editor;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { editor?.dispose(); vi.useRealTimers(); sessionStorage.clear(); });
  async function load(images = [photo()]) {
    vi.spyOn(api, 'list').mockResolvedValue(images);
    vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
    vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 720, height: 480, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
    vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...images.find(image => image.id === id)!, adjustments: structuredClone(adjustments) }));
    editor = new Editor(); await editor.load();
  }
  it('freezes local masks independently in comparison snapshots', async () => {
    const image = photo(); image.adjustments.local_masks = masks(); await load([image, photo('b')]);
    const comparison = editor.comparisonSnapshot(['a', 'b']);
    expect(comparison?.[0].adjustments.local_masks).toEqual(masks());
    expect(comparison?.[1].adjustments.local_masks).toEqual(identityLocalMasks());
    editor.change({ local_masks: identityLocalMasks() });
    expect(comparison?.[0].adjustments.local_masks).toEqual(masks());
    comparison![0].adjustments.local_masks!.items[0].name = 'Comparison mutation';
    editor.undo(); expect(editor.getSnapshot().adjustments?.local_masks).toEqual(masks());
  });
  it.each(['current', 'saved'] as const)('exports frozen %s masks rather than the Before surface after a failed save', async source => {
    const image = photo(imageId); image.adjustments.local_masks = masks();
    await load([image]);
    const changed = masks(); changed.items[0].exposure = -3;
    editor.change({ local_masks: changed });
    vi.mocked(api.save).mockRejectedValue(new Error('Save unavailable'));
    expect(await editor.flush()).toBe(false);
    await editor.setBefore(true);
    vi.spyOn(api, 'image').mockResolvedValue(image);
    const start = vi.spyOn(exportApi, 'start').mockImplementation(async request => completedExport(request, [image]));
    const targets = await editor.captureExportTargets([imageId]);
    expect(targets?.[0].current_adjustments.local_masks).toEqual(changed);
    expect(targets?.[0].saved_adjustments.local_masks).toEqual(masks());
    expect(targets?.[0].current_unsaved).toBe(true);
    targets![0].current_adjustments.local_masks!.items[0].name = 'External mutation';
    targets![0].saved_adjustments.local_masks!.items.length = 0;
    await editor.startExport(settings, source);
    expect(start.mock.calls[0][0].items[0]).toMatchObject({ image_id: imageId, adjustments: { local_masks: source === 'current' ? changed : masks() }, edit_source: source });
    expect(editor.getSnapshot().adjustments?.local_masks).toEqual(changed);
    expect(editor.getSnapshot().saveStatus).toBe('Save failed');
    expect(api.save).toHaveBeenCalledTimes(1);
  });
  it('captures a pending unsaved mask snapshot without forced save and blocks mutation until capture closes', async () => {
    const image = photo(imageId); await load([image]);
    editor.change({ local_masks: masks() });
    vi.spyOn(api, 'image').mockResolvedValue(image);
    const targets = await editor.captureExportTargets([imageId]);
    expect(targets?.[0].current_adjustments.local_masks).toEqual(masks());
    expect(targets?.[0].saved_adjustments.local_masks).toEqual(identityLocalMasks());
    expect(api.save).not.toHaveBeenCalled();
    editor.change({ local_masks: identityLocalMasks() }); editor.undo();
    expect(editor.getSnapshot().adjustments?.local_masks).toEqual(masks());
    editor.closeExportCapture(); editor.undo();
    expect(editor.getSnapshot().adjustments?.local_masks).toEqual(identityLocalMasks());
  });
  it.each(['original', 'hdr', 'focus', 'noise'] as const)('hydrates legacy %s without writes, persists and reopens masks with isolated reset', async kind => {
    const image = { ...photo(), kind, adjustments: { ...defaults(kind), exposure: 1, white_balance_red: 1.5 } };
    delete image.adjustments.local_masks;
    await load([image]); await vi.advanceTimersByTimeAsync(1000);
    expect(api.save).not.toHaveBeenCalled();
    expect(editor.getSnapshot().adjustments?.local_masks).toEqual(identityLocalMasks());
    editor.change({ local_masks: masks() });
    const expected = structuredClone(editor.getSnapshot().adjustments!);
    editor.change({ local_masks: identityLocalMasks() });
    expect(editor.getSnapshot().adjustments).toEqual({ ...expected, local_masks: identityLocalMasks() });
    editor.undo(); await editor.flush();
    expect(api.save).toHaveBeenLastCalledWith('a', expected, expect.objectContaining({ expected_record_token: 'token-a', expected_adjustments: { ...defaults(kind), ...image.adjustments } }));
    await editor.setBefore(true);
    expect(vi.mocked(api.preview).mock.calls.at(-1)?.[1]).toEqual(defaults(kind));
    await editor.setBefore(false);
    expect(vi.mocked(api.preview).mock.calls.at(-1)?.[1]).toEqual(expected);
    editor.dispose(); await load([{ ...image, adjustments: expected }]);
    expect(editor.getSnapshot().adjustments).toEqual(expected);
    expect(editor.getSnapshot().canUndo).toBe(false);
    editor.reset(); expect(editor.getSnapshot().adjustments).toEqual(defaults(kind));
    editor.undo(); expect(editor.getSnapshot().adjustments).toEqual(expected);
  });
  it('keeps global reuse category allowlists unchanged and preserves exact target masks in apply and history', async () => {
    const image = photo(); image.adjustments.local_masks = masks();
    await load([image]);
    const source = { ...defaults(), exposure: 2, local_masks: masks() };
    source.local_masks.items[0].name = 'Other photo';
    const transfer = transferFromAdjustments(source);
    expect(Object.keys(transfer.categories).sort()).toEqual(['color', 'curve', 'detail', 'exposure', 'frame', 'lens', 'levels', 'light', 'white_balance']);
    expect(JSON.stringify(transfer)).not.toContain('local_masks');
    const apply = vi.spyOn(api, 'applyEdits').mockImplementation(async (id, body) => ({ image: { ...image, id, adjustments: Object.assign(structuredClone(body.base_adjustments), ...Object.values(body.transfer.categories)) }, changed: true }));
    const batch = await editor.applyEdits(['a'], transfer);
    expect(batch?.results[0].status).toBe('succeeded');
    expect(apply.mock.calls[0][1].base_adjustments.local_masks).toEqual(masks());
    expect(apply.mock.calls[0][1].expected_adjustments.local_masks).toEqual(masks());
    expect(apply.mock.calls[0][2]).toBe('token-a');
    expect(editor.getSnapshot().adjustments?.local_masks).toEqual(masks());
    expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
    editor.undo(); expect(editor.getSnapshot().adjustments).toEqual(image.adjustments);
    editor.redo(); expect(editor.getSnapshot().adjustments?.local_masks).toEqual(masks());
  });
  it.each(['change', 'undo', 'redo'] as const)('does not permit mask %s while viewing Before', async action => {
    await load(); editor.change({ local_masks: masks() });
    if (action === 'redo') editor.undo();
    const expected = structuredClone(editor.getSnapshot().adjustments);
    await editor.setBefore(true);
    if (action === 'change') editor.change({ local_masks: identityLocalMasks() });
    else editor[action]();
    expect(editor.getSnapshot().adjustments).toEqual(expected);
    expect(vi.mocked(api.preview).mock.calls.at(-1)?.[1]).toEqual(defaults());
  });
  it('isolates hydrated mask history from catalog metadata objects', async () => {
    const image = photo(); image.adjustments.local_masks = masks();
    const expected = structuredClone(image.adjustments);
    await load([image]);
    editor.change({ exposure: 1 });
    const item = image.adjustments.local_masks.items[0];
    if (item.kind === 'brush') item.strokes[0].points[0].y = 900000; else item.start.y = .9;
    editor.undo();
    expect(editor.getSnapshot().adjustments).toEqual(expected);
  });
  it('owns nested mask values at the change boundary, preserving a one-step gesture history', async () => {
    await load();
    const group = masks(); const expected = structuredClone(group);
    editor.change({ local_masks: group });
    const item = group.items[0];
    if (item.kind === 'brush') item.strokes[0].points[0].x = 200000; else item.start.x = .2;
    group.items[0].name = 'Changed outside editor';
    expect(editor.getSnapshot().adjustments?.local_masks).toEqual(expected);
    editor.undo(); expect(editor.getSnapshot().adjustments?.local_masks).toEqual(identityLocalMasks());
    expect(editor.getSnapshot().canUndo).toBe(false);
    editor.redo(); expect(editor.getSnapshot().adjustments?.local_masks).toEqual(expected);
    await editor.flush();
    expect(vi.mocked(api.save).mock.calls.at(-1)?.[1].local_masks).toEqual(expected);
  });
});
