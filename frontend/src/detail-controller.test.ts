import { afterEach, expect, it, vi } from 'vitest';
import { BUSY_RETRIES, DetailController, DETAIL_DEBOUNCE } from './detail-controller';
import { defaults, type DetailRegion, type DetailRequest } from './types';

afterEach(() => vi.useRealTimers());

const region = (patch: Partial<DetailRegion> = {}): DetailRegion => ({
  image: 'data:image/png;base64,AA==', x: 0, y: 0, width: 256, height: 256,
  output_width: 5760, output_height: 3840, source_width: 5760, source_height: 3840,
  representation: 'edited', ...patch,
});
const plan = (x = 0, y = 0) => ({ x, y, width: 256, height: 256 });

it('coalesces a burst of pan updates into a single request for the latest rectangle', async () => {
  vi.useFakeTimers();
  const detail = vi.fn(async (_id: string, _body: DetailRequest) => region({ x: 90 }));
  const controller = new DetailController(detail);
  const key = { id: 'a', before: false, adjustments: defaults() };
  controller.request(key, plan(10));
  controller.request(key, plan(50));
  controller.request(key, plan(90));
  expect(detail).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  expect(detail).toHaveBeenCalledOnce();
  expect(detail.mock.calls[0][1]).toMatchObject({ x: 90, y: 0, width: 256, height: 256, before: false });
  expect(controller.getSnapshot().region).toMatchObject({ x: 90 });
});

it('holds new requests until the in-flight fetch settles, then sends only the latest', async () => {
  vi.useFakeTimers();
  let release: (value: DetailRegion) => void = () => {};
  const detail = vi.fn()
    .mockImplementationOnce(() => new Promise<DetailRegion>(resolve => { release = resolve; }))
    .mockImplementation(async () => region({ x: 700 }));
  const controller = new DetailController(detail);
  const key = { id: 'a', before: false, adjustments: defaults() };
  controller.request(key, plan(100));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  expect(detail).toHaveBeenCalledOnce();
  for (const x of [300, 500, 700]) {
    controller.request(key, plan(x));
    await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  }
  expect(detail).toHaveBeenCalledOnce();
  release(region({ x: 100 }));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE * 2);
  expect(detail).toHaveBeenCalledTimes(2);
  expect(detail.mock.calls[1][1]).toMatchObject({ x: 700 });
  expect(controller.getSnapshot().region).toMatchObject({ x: 700 });
});

it('preserves the latest edit debounce deadline when an aborted fetch settles', async () => {
  vi.useFakeTimers();
  const detail = vi.fn((_id: string, _body: DetailRequest, signal?: AbortSignal) => new Promise<DetailRegion>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  const controller = new DetailController(detail);
  const key = { id: 'a', before: false, adjustments: defaults() };
  controller.request(key, plan());
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  for (const exposure of [0.1, 0.2, 0.3, 0.4, 0.5]) {
    controller.request({ ...key, adjustments: { ...defaults(), exposure } }, plan());
    await vi.advanceTimersByTimeAsync(20);
  }
  expect(detail).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE - 21);
  expect(detail).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(detail).toHaveBeenCalledTimes(2);
  expect(detail.mock.calls[1][1].adjustments.exposure).toBe(0.5);
  controller.cancel();
});

it.each([20, DETAIL_DEBOUNCE + 20])('drains a completed pan slot after the latest deadline (completion at %sms)', async completion => {
  vi.useFakeTimers();
  let release!: (value: DetailRegion) => void;
  const detail = vi.fn().mockImplementationOnce(() => new Promise<DetailRegion>(resolve => { release = resolve; }))
    .mockResolvedValue(region({ x: 700 }));
  const controller = new DetailController(detail);
  const key = { id: 'a', before: false, adjustments: defaults() };
  controller.request(key, plan(100));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  controller.request(key, plan(700));
  await vi.advanceTimersByTimeAsync(completion);
  expect(detail).toHaveBeenCalledOnce();
  release(region({ x: 100 }));
  await Promise.resolve(); await Promise.resolve();
  expect(controller.getSnapshot().region).toBeNull();
  if (completion < DETAIL_DEBOUNCE) {
    await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE - completion - 1);
    expect(detail).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
  } else {
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(detail).toHaveBeenCalledTimes(2);
  expect(detail.mock.calls[1][1].x).toBe(700);
});

it('explicit retry is immediate, while a following edit still uses its own deadline', async () => {
  vi.useFakeTimers();
  const detail = vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(region());
  const controller = new DetailController(detail);
  const key = { id: 'a', before: false, adjustments: defaults() };
  controller.request(key, plan());
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  expect(controller.getSnapshot().retryable).toBe(true);
  controller.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(detail).toHaveBeenCalledTimes(2);
  controller.request({ ...key, adjustments: { ...defaults(), exposure: 1 } }, plan());
  expect(controller.getSnapshot().region).toBeNull();
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE - 1);
  expect(detail).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(detail).toHaveBeenCalledTimes(3);
});

it('aborts and drops the displayed region when the representation key changes', async () => {
  vi.useFakeTimers();
  const signals: (AbortSignal | undefined)[] = [];
  const detail = vi.fn(async (_id: string, _body: unknown, signal?: AbortSignal) => {
    signals.push(signal);
    return new Promise<DetailRegion>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      setTimeout(() => resolve(region({ x: 10 })), 1000);
    });
  });
  const controller = new DetailController(detail);
  controller.request({ id: 'a', before: false, adjustments: defaults() }, plan(10));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE + 1000);
  expect(controller.getSnapshot().region).toMatchObject({ x: 10 });
  // Switching to Before must not keep showing the Edited region as detail.
  controller.request({ id: 'a', before: true, adjustments: defaults() }, plan(10));
  expect(signals[0]!.aborted).toBe(true);
  expect(controller.getSnapshot().region).toBeNull();
  expect(controller.getSnapshot().error).toBeNull();
});

it('discards a response that arrives after its key was superseded', async () => {
  vi.useFakeTimers();
  const detail = vi.fn()
    .mockImplementationOnce(() => new Promise<DetailRegion>(resolve => setTimeout(() => resolve(region({ x: 1, representation: 'edited' })), 500)))
    .mockImplementationOnce(async () => region({ x: 2, representation: 'before' }));
  const controller = new DetailController(detail);
  controller.request({ id: 'a', before: false, adjustments: defaults() }, plan(1));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  controller.request({ id: 'a', before: true, adjustments: defaults() }, plan(2));
  await vi.advanceTimersByTimeAsync(2000);
  expect(controller.getSnapshot().region).toMatchObject({ x: 2, representation: 'before' });
});

it('invalidates a region immediately on pan and ignores a late response for the old rectangle', async () => {
  vi.useFakeTimers();
  let release!: (value: DetailRegion) => void;
  const detail = vi.fn().mockResolvedValueOnce(region())
    .mockImplementationOnce(() => new Promise<DetailRegion>(resolve => { release = resolve; }))
    .mockResolvedValueOnce(region({ x: 300 }));
  const controller = new DetailController(detail);
  const key = { id: 'a', before: false, adjustments: defaults() };
  controller.request(key, plan());
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  expect(controller.getSnapshot().region).not.toBeNull();
  controller.request(key, plan(100));
  expect(controller.getSnapshot().region).toBeNull();
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  controller.request(key, plan(300));
  release(region({ x: 100 }));
  await Promise.resolve(); await Promise.resolve();
  expect(controller.getSnapshot().region).toBeNull();
  expect(detail).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  expect(controller.getSnapshot().region).toMatchObject({ x: 300 });
});

it('retries a busy 409 a bounded number of times and then exposes an explicit retry', async () => {
  vi.useFakeTimers();
  const busy = Object.assign(new Error('Another detail request is running.'), { status: 409 });
  const detail = vi.fn().mockRejectedValue(busy);
  const controller = new DetailController(detail);
  controller.request({ id: 'a', before: false, adjustments: defaults() }, plan(0));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(detail.mock.calls.length).toBe(BUSY_RETRIES + 1);
  expect(controller.getSnapshot()).toMatchObject({ loading: false, retryable: true });
  expect(controller.getSnapshot().error).toContain('Another detail request is running.');
  // No infinite polling: waiting longer must not add requests.
  await vi.advanceTimersByTimeAsync(120_000);
  expect(detail.mock.calls.length).toBe(BUSY_RETRIES + 1);
  detail.mockResolvedValue(region({ x: 5 }));
  controller.retry();
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  expect(controller.getSnapshot().region).toMatchObject({ x: 5 });
  expect(controller.getSnapshot().retryable).toBe(false);
});

it('cancels in-flight work and clears state when inspection is left', async () => {
  vi.useFakeTimers();
  let aborted = false;
  const detail = vi.fn((_id: string, _body: unknown, signal?: AbortSignal) => new Promise<DetailRegion>((_resolve, reject) => {
    signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
  }));
  const controller = new DetailController(detail);
  controller.request({ id: 'a', before: false, adjustments: defaults() }, plan(0));
  await vi.advanceTimersByTimeAsync(DETAIL_DEBOUNCE);
  controller.cancel();
  expect(aborted).toBe(true);
  expect(controller.getSnapshot()).toEqual({ requestKey: null, region: null, loading: false, error: null, retryable: false });
  // A pending debounced request must not fire after cancellation either.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(detail).toHaveBeenCalledOnce();
});
