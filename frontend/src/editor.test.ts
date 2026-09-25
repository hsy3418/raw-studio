import { removalResponse } from './test/trash';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { defaults, type ImageRecord, type Preview } from './types';

export const record = (id = 'a', exposure = 0): ImageRecord => ({ id, filename: `${id}.CR2`, width: 5760, height: 3840, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: { ...defaults(), exposure } });
export const preview = (tag = 'a'): Preview => ({ image: `data:image/jpeg;base64,${tag}`, width: 1280, height: 853, histogram: { red: Array(256).fill(2), green: Array(256).fill(3), blue: Array(256).fill(4), luminance: Array(256).fill(3) }, clipping: { shadows: 0.012, highlights: 0.035 } });
const response = (value: unknown) => new Response(JSON.stringify(value));
const tick = async () => { await vi.advanceTimersByTimeAsync(0); };
function server(images = [record('a', 1), record('b', -1)]) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/health') return response({ status: 'ok', raw_supported: true, version: '0.1.0' });
    if (url === '/api/images') return response(images);
    const id = url.split('/')[3];
    if (url === `/api/images/${id}`) return response(images.find(image => image.id === id));
    if (url.endsWith('/preview')) return response(preview(id));
    if (url.endsWith('/adjustments')) return response({ ...record(id), adjustments: JSON.parse(init!.body as string).adjustments });
    throw Error(`Unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

describe('editor lifecycle', () => {
  let editor: Editor;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { editor?.dispose(); vi.useRealTimers(); });
  it('publishes frame provenance only with the accepted preview and retains it through debounce, failure and stale responses', async () => {
    const fetchMock = server(); editor = new Editor();
    expect(editor.getSnapshot().previewFrame).toBeNull();
    await editor.load();
    const original = fetchMock.getMockImplementation()!;
    const crop = { ...defaults().frame!, crop: { x: .25, y: .25, width: .5, height: .5 } };
    editor.change({ frame: crop });
    expect(editor.getSnapshot().previewFrame).toEqual(defaults().frame);
    await vi.advanceTimersByTimeAsync(250);
    expect(editor.getSnapshot().previewFrame).toEqual(crop);
    expect(editor.getSnapshot().previewBefore).toBe(false);
    let finish!: (response: Response) => void;
    fetchMock.mockImplementation((url, init) => url.endsWith('/preview')
      ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
    const pending = editor.setBefore(true);
    expect(editor.getSnapshot().previewFrame).toEqual(crop);
    expect(editor.getSnapshot().previewBefore).toBe(false);
    fetchMock.mockImplementation((url, init) => url.endsWith('/preview')
      ? Promise.reject(new Error('Preview unavailable')) : original(url, init));
    await editor.setBefore(false);
    expect(editor.getSnapshot().previewError).toBe('Preview unavailable');
    finish(response(preview('stale-before'))); await pending;
    expect(editor.getSnapshot().previewFrame).toEqual(crop);
    expect(editor.getSnapshot().previewBefore).toBe(false);
    expect(editor.getSnapshot().preview?.image).not.toBe(preview('stale-before').image);
    fetchMock.mockImplementation(original);
    await editor.setBefore(true);
    expect(editor.getSnapshot().previewFrame).toEqual(defaults().frame);
    expect(editor.getSnapshot().previewBefore).toBe(true);
    // Switching clears provenance together with the pixels, before the new fetch settles.
    fetchMock.mockImplementation((url, init) => url.endsWith('/preview')
      ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
    const switching = editor.select('b'); await tick();
    expect(editor.getSnapshot().preview).toBeNull();
    expect(editor.getSnapshot().previewFrame).toBeNull();
    finish(response(preview('b'))); await switching;
    expect(editor.getSnapshot().previewFrame).toEqual(defaults().frame);
  });
  it.each(['original', 'hdr', 'focus', 'noise'] as const)('hydrates legacy %s detail without startup writes and preserves nested history through save/reload', async kind => {
    const legacy = { ...record('a', 1), kind }; delete legacy.adjustments.detail;
    const fetchMock = server([legacy, record('b')]);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => url === '/api/images/a/adjustments'
      ? Promise.resolve(response({ ...legacy, adjustments: JSON.parse(init!.body as string).adjustments })) : original(url, init));
    editor = new Editor(); await editor.load();
    const base = editor.getSnapshot().adjustments!;
    expect(base.detail).toEqual({ luminance: 0, color: 0, sharpening: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    const detail = { luminance: 15, color: 30, sharpening: 45 };
    editor.change({ detail });
    const edited = editor.getSnapshot().adjustments!;
    editor.change({ detail: defaults().detail });
    expect(editor.getSnapshot().adjustments).toEqual({ ...base, detail: defaults().detail });
    expect(edited.detail).toEqual(detail); expect(base.detail).toEqual(defaults().detail);
    editor.undo(); expect(editor.getSnapshot().adjustments).toEqual(edited);
    editor.redo(); expect(editor.getSnapshot().adjustments?.detail).toEqual(defaults().detail);
    editor.undo(); await editor.flush();
    const save = fetchMock.mock.calls.filter(([url]) => url.endsWith('/adjustments')).at(-1)!;
    const persisted = JSON.parse(save[1]!.body as string).adjustments;
    expect(persisted).toEqual(edited);
    await editor.select('b'); await editor.select('a');
    expect(editor.getSnapshot().adjustments).toEqual(edited);
    await editor.setBefore(true);
    const before = fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)!;
    expect(JSON.parse(before[1]!.body as string)).toEqual(defaults(kind));
    await editor.setBefore(false);
    editor.dispose(); server([{ ...legacy, adjustments: persisted }]); editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().adjustments).toEqual(edited);
    expect(editor.getSnapshot().canUndo).toBe(false);
    editor.reset(); expect(editor.getSnapshot().adjustments).toEqual(defaults(kind));
    editor.undo(); expect(editor.getSnapshot().adjustments).toEqual(edited);
  });
  it('hydrates lens defaults without startup writes and restores saved lens history across selection and reload', async () => {
    const legacy = record('a', 1); delete legacy.adjustments.lens;
    const saved = record('b', -1); saved.adjustments.lens = { profile: 'saved-unavailable', distortion: true, vignetting: false, tca: true };
    const fetchMock = server([legacy, saved]); editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().adjustments?.lens).toEqual(defaults().lens);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    await editor.select('b'); expect(editor.getSnapshot().adjustments?.lens).toEqual(saved.adjustments.lens);
    editor.change({ lens: defaults().lens }); expect(editor.getSnapshot().adjustments?.exposure).toBe(-1);
    editor.undo(); expect(editor.getSnapshot().adjustments?.lens).toEqual(saved.adjustments.lens);
    editor.redo(); await vi.advanceTimersByTimeAsync(700);
    const lastSave = fetchMock.mock.calls.filter(([url]) => url.endsWith('/adjustments')).at(-1)!;
    const persisted = JSON.parse(lastSave[1]!.body as string).adjustments;
    expect(persisted.lens).toEqual(defaults().lens);
    await editor.select('a'); await editor.select('b'); expect(editor.getSnapshot().adjustments?.lens).toEqual(defaults().lens);
    editor.dispose(); server([{ ...saved, adjustments: persisted }]); editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().adjustments?.lens).toEqual(defaults().lens); expect(editor.getSnapshot().canUndo).toBe(false);
  });
  it('exports the unsaved lens snapshot after a failed save and keeps the failed-save indicator', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => url.endsWith('/adjustments') ? Promise.reject(new Error('Save unavailable')) : url.endsWith('/export') ? Promise.resolve(new Response('png')) : original(url, init));
    const lens = { profile: 'p', distortion: false, vignetting: true, tca: true };
    editor.change({ lens }); expect(await editor.flush()).toBe(false);
    expect(await editor.exportImage('png', 95)).not.toBeNull();
    const exported = fetchMock.mock.calls.find(([url]) => url.endsWith('/export'))!;
    expect(JSON.parse(exported[1]!.body as string).adjustments.lens).toEqual(lens);
    expect(editor.getSnapshot().saveStatus).toBe('Save failed');
    fetchMock.mockImplementation(original); expect(await editor.recoverWrite('a')).toBe(true);
    expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
  });
  it('hydrates legacy white balance and tonal defaults without writing saved records', async () => {
    const legacy = record('a');
    for (const key of ['white_balance_red', 'white_balance_blue', 'highlights', 'shadows']) delete (legacy.adjustments as unknown as Record<string, unknown>)[key];
    const fetchMock = server([legacy]); editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().adjustments).toMatchObject({ white_balance_red: 1, white_balance_blue: 1, highlights: 0, shadows: 0 });
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    expect(legacy.adjustments).not.toHaveProperty('white_balance_red');
  });
  it('hydrates legacy frames, persists geometry before switching and leaves Before unframed', async () => {
    const legacy = record('a'); delete legacy.adjustments.frame;
    const fetchMock = server([legacy, record('b')]); editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().adjustments?.frame).toEqual(defaults().frame);
    const frame = { ...defaults().frame!, rotation: 90 as const, crop: { x: .25, y: .25, width: .5, height: .5 } };
    editor.change({ frame });
    await editor.setBefore(true);
    const before = fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)!;
    expect(JSON.parse(before[1]!.body as string).frame).toEqual(defaults().frame);
    expect(editor.getSnapshot().adjustments?.frame).toEqual(frame);
    await editor.setBefore(false); await editor.select('b');
    const saves = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(saves[0][1]!.body as string).adjustments.frame).toEqual(frame);
    await editor.select('a'); expect(editor.getSnapshot().adjustments?.frame).toEqual(frame);
    editor.reset(); expect(editor.getSnapshot().adjustments?.frame).toEqual(defaults().frame);
    editor.undo(); expect(editor.getSnapshot().adjustments?.frame).toEqual(frame);
  });
  it('hydrates legacy fields and uses kind-specific defaults for HDR Before and reset', async () => {
    const legacy = record('legacy');
    delete (legacy.adjustments as Partial<typeof legacy.adjustments>).tone_mapping;
    delete (legacy.adjustments as Partial<typeof legacy.adjustments>).hdr_white_point;
    const hdr = { ...record('hdr'), kind: 'hdr' as const, adjustments: { ...defaults(), tone_mapping: 'none' as const, hdr_white_point: 8 } };
    const fetchMock = server([legacy, hdr]); editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().adjustments?.tone_mapping).toBe('none');
    expect(editor.getSnapshot().adjustments?.hdr_white_point).toBe(4);
    await editor.select('hdr');
    expect(editor.getSnapshot().adjustments?.tone_mapping).toBe('none');
    await editor.setBefore(true);
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1]!.body as string)).toEqual(defaults('hdr'));
    expect(defaults('hdr').tone_mapping).toBe('reinhard');
    expect(editor.getSnapshot().adjustments?.hdr_white_point).toBe(8);
    await editor.setBefore(false); editor.reset();
    expect(editor.getSnapshot().adjustments).toEqual(defaults('hdr'));
  });
  it('restores saved adjustments and renders a real preview without saving on startup', async () => {
    const fetchMock = server();
    editor = new Editor();
    await editor.load();
    await tick();
    const state = editor.getSnapshot();
    expect(state.images).toHaveLength(2);
    expect(state.selectedId).toBe('a');
    expect(state.adjustments?.exposure).toBe(1);
    expect(state.preview?.image).toBe(preview().image);
    expect(state.saveStatus).toBe('Saved locally');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });
  it('debounces adjustments, persists the last edit, and keeps undo/redo/reset history', async () => {
    const fetchMock = server();
    editor = new Editor();
    await editor.load();
    editor.change({ exposure: 2 });
    editor.change({ exposure: 3 });
    expect(editor.getSnapshot().canUndo).toBe(true);
    expect(editor.getSnapshot().saveStatus).toBe('Unsaved changes');
    await vi.advanceTimersByTimeAsync(249);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(751);
    const saves = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(saves).toHaveLength(1);
    expect(JSON.parse(saves[0][1]!.body as string).adjustments.exposure).toBe(3);
    expect(editor.getSnapshot().saveStatus).toBe('Saved locally');
    editor.undo();
    expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
    editor.redo();
    expect(editor.getSnapshot().adjustments?.exposure).toBe(3);
    editor.reset();
    expect(editor.getSnapshot().adjustments).toEqual(defaults());
    editor.undo();
    expect(editor.getSnapshot().adjustments?.exposure).toBe(3);
    editor.change({ contrast: 10 });
    expect(editor.getSnapshot().canRedo).toBe(false);
  });
  it('serializes saves and flushes the final version before switching images', async () => {
    const fetchMock = server();
    editor = new Editor(); await editor.load();
    const original = fetchMock.getMockImplementation()!;
    let finishSave!: (value: Response) => void;
    fetchMock.mockImplementation((url, init) => url === '/api/images/a/adjustments'
      ? new Promise<Response>((resolve) => { finishSave = resolve; }) : original(url, init));
    editor.change({ exposure: 2 });
    await vi.advanceTimersByTimeAsync(701);
    editor.change({ exposure: 3 });
    const switching = editor.select('b');
    expect(editor.getSnapshot().selectedId).toBe('a');
    expect(editor.getSnapshot().switching).toBe(true);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
    fetchMock.mockImplementation(original);
    finishSave(response(record('a', 2)));
    await switching;
    const saves = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(saves.map(([, init]) => JSON.parse(init!.body as string).adjustments.exposure)).toEqual([2, 3]);
    expect(saves.every(([url]) => url === '/api/images/a/adjustments')).toBe(true);
    expect(editor.getSnapshot().selectedId).toBe('b');
    expect(editor.getSnapshot().adjustments?.exposure).toBe(-1);
    expect(editor.getSnapshot().canUndo).toBe(false);
    await editor.select('a');
    expect(editor.getSnapshot().adjustments?.exposure).toBe(3);
    expect(editor.getSnapshot().canUndo).toBe(true);
  });
  it('ignores stale previews across image switches and immediately invalidates old edits', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load();
    const original = fetchMock.getMockImplementation()!;
    let finishPreview!: (value: Response) => void;
    fetchMock.mockImplementation((url, init) => url === '/api/images/a/preview'
      ? new Promise<Response>((resolve) => { finishPreview = resolve; }) : original(url, init));
    editor.change({ exposure: 2 }); await vi.advanceTimersByTimeAsync(251);
    await editor.select('b');
    expect(editor.getSnapshot().preview?.image).toBe(preview('b').image);
    finishPreview(response(preview('stale-a'))); await tick();
    expect(editor.getSnapshot().preview?.image).toBe(preview('b').image);
    // A response for an earlier edit is also stale during the next debounce window.
    fetchMock.mockImplementation((url, init) => url.endsWith('/preview')
      ? new Promise<Response>((resolve) => { finishPreview = resolve; }) : original(url, init));
    editor.change({ exposure: 0 }); await vi.advanceTimersByTimeAsync(251);
    editor.change({ exposure: 1 });
    finishPreview(response(preview('stale-edit'))); await tick();
    expect(editor.getSnapshot().preview?.image).toBe(preview('b').image);
  });
  it('rejects stale lists and preserves selected edits and preview through reconnect failures', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load(); await editor.select('b');
    editor.change({ exposure: 2 });
    let finishList!: (value: Response) => void;
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finishList = resolve; }));
    const stale = editor.load();
    await editor.load();
    finishList(response([record('old')])); await stale;
    expect(editor.getSnapshot().images.map((item) => item.id)).toEqual(['a', 'b']);
    expect(editor.getSnapshot().selectedId).toBe('b');
    expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
    fetchMock.mockImplementation((url, init) => url === '/api/images' ? Promise.reject(Error('Offline')) : original(url, init));
    await editor.load();
    expect(editor.getSnapshot().error).toBe('Offline');
    expect(editor.getSnapshot().preview?.image).toBe(preview('b').image);
    expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  });
  it('compares identity settings without modifying edits or autosaving the before view', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load();
    await editor.setBefore(true);
    expect(editor.getSnapshot().before).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1]!.body as string)).toEqual(defaults());
    expect(editor.getSnapshot().adjustments?.exposure).toBe(1);
    await editor.setBefore(false);
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1]!.body as string).exposure).toBe(1);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });
  it('retains unsaved edits on save failure and allows retry before leaving', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => url.endsWith('/adjustments') ? Promise.reject(Error('Disk full')) : original(url, init));
    editor.change({ exposure: 2 });
    await editor.select('b');
    expect(editor.getSnapshot().selectedId).toBe('a');
    expect(editor.getSnapshot().saveStatus).toBe('Save failed');
    expect(editor.hasUnsaved()).toBe(true);
    fetchMock.mockImplementation(original);
    expect(await editor.recoverWrite('a')).toBe(true);
    expect(editor.hasUnsaved()).toBe(false);
    await editor.select('b');
    expect(editor.getSnapshot().selectedId).toBe('b');
  });
  it('imports files serially, selects the first success, and rejects oversize files locally', async () => {
    const fetchMock = server([]); editor = new Editor(); await editor.load();
    const original = fetchMock.getMockImplementation()!;
    let active = 0; let maxActive = 0; let index = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/images' && init?.method === 'POST') {
        active++; maxActive = Math.max(maxActive, active);
        await Promise.resolve(); active--;
        return new Response(JSON.stringify(record(`import-${++index}`)), { status: 201 });
      }
      return original(url, init);
    });
    const huge = new File(['a'], 'huge.CR2'); Object.defineProperty(huge, 'size', { value: 65 * 1024 * 1024 });
    await editor.importFiles([new File(['a'], 'a.CR2'), huge, new File(['b'], 'b.png')]);
    expect(maxActive).toBe(1);
    expect(editor.getSnapshot().images).toHaveLength(2);
    expect(editor.getSnapshot().selectedId).toBe('import-1');
    expect(editor.getSnapshot().error).toContain('64 MiB');
    expect(editor.getSnapshot().importing).toBeNull();
  });
  it('retries an unavailable preview when reconnecting without overwriting edits', async () => {
    const fetchMock = server();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => url.endsWith('/preview') ? Promise.reject(Error('Render interrupted')) : original(url, init));
    editor = new Editor(); await editor.load();
    expect(editor.getSnapshot().preview).toBeNull();
    editor.change({ exposure: 2 });
    fetchMock.mockImplementation(original);
    await editor.load();
    expect(editor.getSnapshot().preview?.image).toBe(preview('a').image);
    expect(editor.getSnapshot().adjustments?.exposure).toBe(2);
  });
  it('labels the displayed preview truthfully while a before render is pending', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load();
    let finish!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const comparing = editor.setBefore(true);
    expect(editor.getSnapshot().previewBefore).toBe(false);
    expect(editor.getSnapshot().previewBusy).toBe(true);
    finish(response(preview('before'))); await comparing;
    expect(editor.getSnapshot().previewBefore).toBe(true);
    expect(editor.getSnapshot().thumbnails['a']).toBe(preview('a').image);
  });
  it('exports the current edit snapshot and removes only the selected local copy', async () => {
    const fetchMock = server(); editor = new Editor(); await editor.load();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith('/export')) return Promise.resolve(new Response('PNG bytes', { headers: { 'content-type': 'image/png' } }));
      if (url.endsWith('/remove')) return Promise.resolve(removalResponse(url, init));
      return original(url, init);
    });
    editor.change({ exposure: 2 });
    const result = await editor.exportImage('png', 90);
    expect(result?.blob.size).toBe(9);
    expect(result?.filename).toBe('a-edited.png');
    const request = fetchMock.mock.calls.find(([url]) => url.endsWith('/export'))!;
    expect(JSON.parse(request[1]!.body as string)).toEqual({ adjustments: { ...defaults(), exposure: 2 }, format: 'png', quality: 90 });
    await editor.removeSelected();
    expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/images/a/remove' && init?.method === 'POST')).toBe(true);
    expect(editor.getSnapshot().images.map((item) => item.id)).toEqual(['b']);
    expect(editor.getSnapshot().selectedId).toBe('b');
    expect(editor.getSnapshot().adjustments?.exposure).toBe(-1);
    expect(editor.getSnapshot().exporting).toBe(false);
    expect(editor.getSnapshot().deleting).toBe(false);
  });
});
