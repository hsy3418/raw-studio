import { afterEach, expect, it, vi } from 'vitest';
import { api } from './api';
afterEach(() => vi.unstubAllGlobals());
it('encodes guarded generations and keeps omitted legacy removal distinct from empty unlinked identity', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 })); vi.stubGlobal('fetch', fetch);
  await api.remove('photo/id'); await api.remove('photo/id', ''); await api.remove('photo/id', 'new+/generation');
  expect(fetch.mock.calls).toEqual([
    ['/api/images/photo%2Fid', { method: 'DELETE' }],
    ['/api/images/photo%2Fid?expected_generation=', { method: 'DELETE' }],
    ['/api/images/photo%2Fid?expected_generation=new%2B%2Fgeneration', { method: 'DELETE' }],
  ]);
});
