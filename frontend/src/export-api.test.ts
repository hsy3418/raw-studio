import { afterEach, expect, it, vi } from 'vitest';
import { exportApi } from './export-api';
import { rid, jid, iid, request, job } from './test/export-fixtures';
afterEach(() => vi.unstubAllGlobals());
it.each([null, job({ cancel_requested: true })])('cancels by the original request UUID with a validated positive acknowledgment', async value => {
  const ack = { request_id: rid, cancelled: true, job: value };
  const fetcher = vi.fn(async () => new Response(JSON.stringify(ack))); vi.stubGlobal('fetch', fetcher);
  expect(await exportApi.cancelRequest(rid)).toEqual(ack);
  expect(fetcher).toHaveBeenCalledWith(`/api/export/requests/${rid}/cancel`, { method: 'POST' });
});
it.each([
  { request_id: jid, cancelled: true, job: null },
  { request_id: rid, cancelled: false, job: null },
  { request_id: rid, cancelled: true },
  { request_id: rid, cancelled: true, job: job({ client_request_id: jid, cancel_requested: true }) },
  { request_id: rid, cancelled: true, job: job() },
])('rejects missing, foreign or unconfirmed request cancellation acknowledgments', async value => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(value))));
  await expect(exportApi.cancelRequest(rid)).rejects.toThrow(/cancellation|export/i);
});
it('rejects a malformed cancellation request ID before sending', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  await expect(exportApi.cancelRequest('../jobs')).rejects.toThrow(/identifier/i);
  expect(fetcher).not.toHaveBeenCalled();
});
it('sends the exact idempotent snapshot and accepts explicit job shape', async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(job()))); vi.stubGlobal('fetch', fetcher);
  expect(await exportApi.start(request)).toEqual(job());
  expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toEqual(request);
});
it.each([
  (j: any) => { delete j.archive; },
  (j: any) => { j.id = rid; },
  (j: any) => { j.items[0].download_url = 'https://evil.test/result'; },
  (j: any) => { j.items[0].download_url = `/api/export/jobs/${rid}/files/${iid}`; },
  (j: any) => { j.items[0].bytes = -1; },
  (j: any) => { j.counts.total = 2; },
])('rejects malformed or foreign job responses', async mutate => {
  const value = job(); mutate(value); vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(value))));
  await expect(exportApi.status(jid)).rejects.toThrow(/export/i);
});
it('validates settings structurally rather than depending on JSON property order', async () => {
  const original = job();
  const { naming, metadata, profile, resize, quality, format } = original.settings;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...original, settings: { naming, metadata, profile, resize, quality, format } }))));
  expect((await exportApi.start(request)).id).toBe(jid);
});
it('rejects a terminal success containing unprocessed items', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(job({ status: 'succeeded' })))));
  await expect(exportApi.status(jid)).rejects.toThrow(/export/i);
});
it('rejects a different request or image at admission', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(job({ client_request_id: jid })))));
  await expect(exportApi.start(request)).rejects.toThrow(/export/i);
});
