import { expect, it, vi } from 'vitest';
import { api, folderThumbnailURL } from './api';

it('uses encoded relative paths and bounded pages for listing, thumbnails and lazy open', async () => {
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetchMock);
  const signal = new AbortController().signal;
  await api.folderEntries('root/a', 'shoot & #/街', 48, signal);
  await api.folderOpen('root/a', 'shoot & #/街/a.CR2');
  expect(fetchMock.mock.calls).toEqual([
    ['/api/folders/root%2Fa/entries?directory=shoot%20%26%20%23%2F%E8%A1%97&offset=48&limit=48', { method: 'GET', cache: 'no-store', signal }],
    ['/api/folders/root%2Fa/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'shoot & #/街/a.CR2' }) }],
  ]);
  expect(folderThumbnailURL('root/a', 'shoot & #/街/a.CR2')).toBe('/api/folders/root%2Fa/thumbnail?path=shoot%20%26%20%23%2F%E8%A1%97%2Fa.CR2');
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Folder disconnected or unavailable' }), { status: 503 }));
  await expect(api.folderEntries('root/a', '', 0)).rejects.toThrow('Folder disconnected or unavailable');
});

it('uses frozen chooser JSON and abort signals without treating places as registered roots', async () => {
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetchMock);
  const signal = new AbortController().signal;
  await api.folderPlaces(signal);
  await api.folderBrowserEntries('home', 'Pictures/街 & #', 48, signal);
  await api.registerFolder('home', 'Pictures/街 & #', signal);
  expect(fetchMock.mock.calls).toEqual([
    ['/api/folder-browser/places', { method: 'GET', cache: 'no-store', signal }],
    ['/api/folder-browser/entries', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ place_id: 'home', directory: 'Pictures/街 & #', offset: 48, limit: 48 }) }],
    ['/api/folder-browser/register', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ place_id: 'home', directory: 'Pictures/街 & #' }) }],
  ]);
});

it('registers and retrieves persisted disk roots through the typed local API', async () => {
  const root = { id: 'disk', name: 'Photos', path: '/Volumes/Drive/Photos', status: 'online' };
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(root))).mockResolvedValueOnce(new Response(JSON.stringify([root])));
  vi.stubGlobal('fetch', fetchMock);
  expect(await api.addFolder(root.path)).toEqual(root);
  const signal = new AbortController().signal;
  expect(await api.folders(signal)).toEqual([root]);
  expect(fetchMock.mock.calls).toEqual([
    ['/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: root.path }) }],
    ['/api/folders', { method: 'GET', cache: 'no-store', signal }],
  ]);
});
