import { afterEach, expect, it, vi } from 'vitest';
import { ComparisonController, type ComparisonRequest } from './comparison-controller';
import { defaults, type Preview } from './types';

const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 1200, height: 800,
  histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
const request = (id: string): ComparisonRequest => ({ kind: 'preview', id, before: false, adjustments: defaults(), generation: '1' });
const detailRequest = (id = 'left'): ComparisonRequest => ({ ...request(id), kind: 'detail', x: 100, y: 200, width: 512, height: 384, sourceWidth: 6000, sourceHeight: 4000, outputWidth: 6000, outputHeight: 4000, viewportWidth: 512, viewportHeight: 384, zoom: 1 });
const region = { image: 'data:image/png;base64,YQ==', x: 100, y: 200, width: 512, height: 384, source_width: 6000, source_height: 4000, output_width: 6000, output_height: 4000, representation: 'edited' as const };

it('shares the fetch slot across preview/detail and aborts identity or representation changes without releasing the slot early', async () => {
  vi.useFakeTimers();
  const first = deferred<Preview>();
  const fetchPreview = vi.fn().mockReturnValue(first.promise);
  const fetchDetail = vi.fn().mockResolvedValue(region);
  const controller = new ComparisonController({ preview: fetchPreview, detail: fetchDetail });
  controller.request(0, request('left'));
  await vi.advanceTimersByTimeAsync(180);
  controller.request(0, detailRequest());
  expect(fetchPreview.mock.calls[0][2].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchDetail).not.toHaveBeenCalled();
  first.resolve(preview);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchDetail).toHaveBeenCalledOnce();
  expect(controller.getSnapshot()[0]).toMatchObject({ preview: null, region });
  controller.cancel();
});

it('bounds 409 retries to three, permits the other pane to progress, then requires explicit retry', async () => {
  vi.useFakeTimers();
  const busy = Object.assign(new Error('Busy'), { status: 409 });
  const fetchDetail = vi.fn().mockRejectedValue(busy);
  const fetchPreview = vi.fn().mockResolvedValue(preview);
  const controller = new ComparisonController({ preview: fetchPreview, detail: fetchDetail });
  controller.request(0, detailRequest()); controller.request(1, request('right'));
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchDetail).toHaveBeenCalledTimes(4);
  expect(fetchPreview).toHaveBeenCalledOnce();
  expect(controller.getSnapshot()[0]).toMatchObject({ loading: false, error: 'Busy', region: null });
  await vi.advanceTimersByTimeAsync(10000);
  expect(fetchDetail).toHaveBeenCalledTimes(4);
  fetchDetail.mockResolvedValue(region); controller.retry(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(controller.getSnapshot()[0]).toMatchObject({ loading: false, error: null, region });
  controller.cancel();
});

it.each([
  preview, null, { ...region, x: 101 }, { ...region, width: 1280 }, { ...region, representation: 'before' },
  { ...region, output_width: 1200 }, { ...region, source_width: 1200 }, { ...region, height: NaN },
  { ...region, image: '' }, { ...region, image: 'data:image/jpeg;base64,YQ==' },
])('rejects malformed or preview-shaped detail without showing pixels: %j', async (result) => {
  vi.useFakeTimers();
  const controller = new ComparisonController({ preview: vi.fn(), detail: vi.fn().mockResolvedValue(result) });
  controller.request(0, detailRequest());
  await vi.advanceTimersByTimeAsync(180);
  expect(controller.getSnapshot()[0]).toMatchObject({ region: null, preview: null, loading: false });
  expect(controller.getSnapshot()[0].error).toMatch(/invalid.*detail/i);
  controller.cancel();
});

it.each([null, {}, { ...preview, width: 0 }, { ...preview, height: Infinity }, { ...preview, image: '' }])('rejects malformed previews with an explicit retryable error: %j', async result => {
  vi.useFakeTimers();
  const controller = new ComparisonController({ preview: vi.fn().mockResolvedValue(result), detail: vi.fn() });
  controller.request(0, request('left')); await vi.advanceTimersByTimeAsync(180);
  expect(controller.getSnapshot()[0]).toMatchObject({ preview: null, region: null, loading: false });
  expect(controller.getSnapshot()[0].error).toMatch(/invalid.*preview/i);
  controller.cancel();
});

it('cancels pending and active work and ignores late responses even if a new pair is requested', async () => {
  vi.useFakeTimers();
  const old = deferred<Preview>();
  const fetchPreview = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(preview);
  const controller = new ComparisonController({ preview: fetchPreview, detail: vi.fn() });
  controller.request(0, request('old')); controller.request(1, request('old-right'));
  await vi.advanceTimersByTimeAsync(180);
  controller.cancel();
  expect(fetchPreview.mock.calls[0][2].aborted).toBe(true);
  expect(controller.getSnapshot().every(s => !s.loading && !s.preview && !s.requestKey)).toBe(true);
  controller.request(0, request('new'));
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchPreview).toHaveBeenCalledOnce();
  old.resolve({ ...preview, image: 'old' });
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchPreview.mock.calls.map(c => c[0])).toEqual(['old', 'new']);
  expect(controller.getSnapshot()[0].preview).toEqual(preview);
  controller.cancel();
});

it('snapshots nested edits, clears pixels immediately for viewport/edit/generation changes, and drains rather than aborts pan work', async () => {
  vi.useFakeTimers();
  const edits = defaults();
  const waiting = deferred<typeof region>();
  const fetchDetail = vi.fn().mockResolvedValueOnce(region).mockReturnValue(waiting.promise);
  const controller = new ComparisonController({ preview: vi.fn(), detail: fetchDetail });
  controller.request(0, { ...detailRequest(), adjustments: edits });
  edits.curve[0].y = .2;
  await vi.advanceTimersByTimeAsync(180);
  expect(fetchDetail.mock.calls[0][1].adjustments.curve[0].y).toBe(0);
  controller.request(0, { ...detailRequest(), viewportWidth: 600 } as ComparisonRequest);
  expect(controller.getSnapshot()[0].region).toBeNull();
  await vi.advanceTimersByTimeAsync(180);
  controller.request(0, { ...detailRequest(), x: 200 } as ComparisonRequest);
  expect(fetchDetail.mock.calls[1][2].aborted).toBe(false);
  controller.request(0, { ...detailRequest(), generation: '2' });
  expect(fetchDetail.mock.calls[1][2].aborted).toBe(true);
  controller.cancel(); waiting.resolve(region);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchDetail).toHaveBeenCalledTimes(2);
});

const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
afterEach(() => vi.useRealTimers());

it('serializes the entire pair, debounces 180ms, bounds pending work to the latest per pane, and fairly services the other pane', async () => {
  vi.useFakeTimers();
  const first = deferred<Preview>();
  const fetchPreview = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(preview);
  const controller = new ComparisonController({ preview: fetchPreview, detail: vi.fn() });
  controller.request(0, request('left'));
  controller.request(1, request('right'));
  await vi.advanceTimersByTimeAsync(179);
  expect(fetchPreview).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchPreview.mock.calls.map(c => c[0])).toEqual(['left']);
  for (let n = 1; n <= 20; n++) controller.request(0, { ...request('left'), adjustments: { ...defaults(), exposure: n / 10 } });
  await vi.advanceTimersByTimeAsync(180);
  expect(fetchPreview).toHaveBeenCalledTimes(1);
  first.resolve(preview);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchPreview.mock.calls.map(c => c[0])).toEqual(['left', 'right', 'left']);
  expect(fetchPreview.mock.calls[2][1].exposure).toBe(2);
  expect(controller.getSnapshot()[0].preview).toEqual(preview);
  controller.request(0, { ...request('left'), adjustments: { ...defaults(), exposure: 2 } });
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchPreview).toHaveBeenCalledTimes(3);
  controller.cancel();
});
