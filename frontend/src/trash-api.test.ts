import { afterEach, expect, it, vi } from 'vitest';
import { api, APIError } from './api';
import * as types from './types';
afterEach(() => vi.unstubAllGlobals());
it('uses frozen trash routes, no-store reads, bounded pages and exact status receipts', async () => {
  const { trashApi } = await import('./trash-api');
  const status = { removal_id: 'rid', image_id: 'a', state: 'removed' };
  const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify(status))); vi.stubGlobal('fetch', fetcher);
  const request = { removal_id: crypto.randomUUID(), expected_generation: '', expected_record_token: 'a' };
  expect(await trashApi.remove('a/b', request)).toEqual(status);
  expect(fetcher).toHaveBeenLastCalledWith('/api/images/a%2Fb/remove', expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }));
  await trashApi.list(); expect(fetcher).toHaveBeenLastCalledWith('/api/removed-images?offset=0&limit=48', expect.objectContaining({ cache: 'no-store' }));
  await expect(trashApi.list(0, 201)).rejects.toThrow(/limit/i);
  await trashApi.status('r/id'); expect(fetcher).toHaveBeenLastCalledWith('/api/removed-images/r%2Fid', expect.objectContaining({ method: 'GET', cache: 'no-store' }));
  expect(await trashApi.reconcile('r/id')).toEqual(status);
  expect(fetcher).toHaveBeenLastCalledWith('/api/removed-images/r%2Fid/reconcile', expect.objectContaining({ method: 'POST', cache: 'no-store' }));
  await trashApi.restore('rid'); expect(fetcher).toHaveBeenLastCalledWith('/api/removed-images/rid/restore', expect.objectContaining({ method: 'POST' }));
  fetcher.mockResolvedValue(new Response(null, { status: 204 })); await trashApi.purge('rid');
  expect(fetcher).toHaveBeenLastCalledWith('/api/removed-images/rid', expect.objectContaining({ method: 'DELETE' }));
});
it('bypasses cached Catalog metadata when refreshing after recovery', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('[]')); vi.stubGlobal('fetch', fetcher);
  await api.list(); expect(fetcher).toHaveBeenCalledWith('/api/images', expect.objectContaining({ cache: 'no-store' }));
});
it('guards legacy single export with the record token header while retaining its body', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('pixels')); vi.stubGlobal('fetch', fetcher);
  await api.export('a', types.defaults(), 'png', 95, 'fresh');
  expect(fetcher.mock.calls[0][1].headers).toMatchObject({ 'X-Record-Token': 'fresh' });
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ adjustments: types.defaults(), format: 'png', quality: 95 });
});
it('derives an incarnation token without mutating legacy records', () => {
  const image = { id: 'a', source: { generation: 'g' } } as types.ImageRecord;
  expect(types.recordToken(image)).toBe('g');
  expect(types.recordToken({ ...image, record_token: 'restored' })).toBe('restored');
  expect(types.recordToken({ id: 'a' } as types.ImageRecord)).toBe('a');
});
it('sends guarded mutation tokens in headers, not unsupported CAS body fields', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{}')); vi.stubGlobal('fetch', fetcher);
  const guard = { expected_generation: null, expected_adjustments: types.defaults(), expected_record_token: 'new' };
  await api.save('a', types.defaults(), guard);
  expect(fetcher.mock.calls[0][1].headers).toMatchObject({ 'X-Record-Token': 'new' });
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ adjustments: types.defaults(), expected_generation: null, expected_adjustments: types.defaults() });
  fetcher.mockResolvedValue(new Response('{}')); await api.review('a', { rating: 2 }, 'new');
  expect(fetcher.mock.calls[1][1].headers).toMatchObject({ 'X-Record-Token': 'new' });
  fetcher.mockResolvedValue(new Response('{}')); await api.applyEdits('a', { ...guard, base_adjustments: types.defaults(), transfer: { format: 'raw-studio-edit-transfer', version: 1, categories: {} } }, 'new');
  expect(fetcher.mock.calls[2][1].headers).toMatchObject({ 'X-Record-Token': 'new' });
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).not.toHaveProperty('expected_record_token');
});
it('retains structured error codes and response headers', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: { code: 'destination_exists', message: 'Already occupied' } }), { status: 409, headers: { 'X-Removal-State': 'removed' } })));
  const error = await api.image('a').catch(e => e);
  expect(error).toBeInstanceOf(APIError); expect(error).toMatchObject({ message: 'Already occupied', code: 'destination_exists', status: 409 });
  expect(error.headers.get('X-Removal-State')).toBe('removed');
});
