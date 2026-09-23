import { afterEach, expect, it, vi } from 'vitest';
import { api, APIError, DuplicateImport } from './api';
import { defaults } from './types';
const image = { id: 'existing', filename: 'original.CR2', width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults() };
const file = new File(['same bytes'], 'renamed.CR2');
afterEach(() => vi.unstubAllGlobals());
it.each(['skip', 'copy'] as const)('returns an ordinary record on 201 with explicit %s policy', async policy => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(image), { status: 201, headers: { 'X-Import-Outcome': 'added' } }));
  vi.stubGlobal('fetch', fetcher);
  expect(await api.import(file, policy)).toEqual(image);
  expect(fetcher.mock.calls[0][1].headers).toEqual({ 'X-Import-Duplicate-Policy': policy });
});
it.each([
  [200, undefined, image], [200, 'added', image], [202, 'duplicate', image],
  [200, 'duplicate', {}], [200, 'duplicate', null], [200, 'duplicate', { ...image, id: '' }],
  [200, 'duplicate', { ...image, filename: 42 }],
])('rejects unverified import outcomes (%s/%s) as API errors', async (status, marker, body) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: status as number, headers: marker ? { 'X-Import-Outcome': marker as string } : {} })));
  await expect(api.import(file)).rejects.toBeInstanceOf(APIError);
});
it.each([
  [503, 'check-incomplete', true], [503, undefined, false], [503, 'duplicate', false],
  [502, 'check-incomplete', false], [422, 'check-incomplete', false],
])('only recognizes the exact prepublication rejection (%s/%s)', async (status, marker, known) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Could not finish checking duplicates' }), {
    status: status as number, headers: marker ? { 'X-Import-Outcome': marker as string } : {},
  })));
  const error = await api.import(file).catch(error => error);
  expect(error).toBeInstanceOf(APIError);
  expect(error).not.toBeInstanceOf(DuplicateImport);
  expect(error.message).toBe('Could not finish checking duplicates');
  expect(error.name === 'ImportCheckIncomplete').toBe(known);
});
it('retains server error detail without treating it as a duplicate', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Invalid image' }), { status: 422, headers: { 'X-Import-Outcome': 'duplicate' } })));
  await expect(api.import(file)).rejects.toMatchObject({ status: 422, message: 'Invalid image' });
});
it('sends skip by default and exposes a verified duplicate as its existing ordinary record', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(image), { status: 200, headers: { 'X-Import-Outcome': 'duplicate' } }));
  vi.stubGlobal('fetch', fetcher);
  const error = await api.import(file).catch(error => error);
  expect(error).toBeInstanceOf(DuplicateImport);
  expect(error.image).toEqual(image);
  expect(fetcher).toHaveBeenCalledWith('/api/images', expect.objectContaining({ method: 'POST', headers: { 'X-Import-Duplicate-Policy': 'skip' } }));
  expect(fetcher.mock.calls[0][1].body.get('file')).toBe(file);
});
