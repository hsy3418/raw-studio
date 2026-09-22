import { beforeEach, expect, it, vi } from 'vitest';
import { LIBRARY_STORAGE_KEY, readLibraryView, saveLibraryView } from './library-state';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
});

it.each(['rating', 'flag'] as const)('persists %s sorting and strictly validated culling filters', sort => {
  saveLibraryView({ ...readLibraryView(), sort, flag: 'picked', rating: '4' });
  expect(readLibraryView()).toMatchObject({ sort, flag: 'picked', rating: '4' });
  for (const invalid of [null, [], {}, true, 4, '0', '6', 'bad']) {
    localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ flag: invalid, rating: invalid }));
    expect(readLibraryView()).toMatchObject({ flag: 'all', rating: 'all' });
  }
});

it('restores legacy navigation with default query controls', () => {
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library', page: 2, scroll: 50, size: 'large', browseId: 'a', developId: 'b' }));
  expect(readLibraryView()).toEqual({ workspace: 'library', page: 2, scroll: 50, size: 'large', browseId: 'a', developId: 'b', query: '', sort: 'import', direction: 'desc', kinds: [], editedOnly: false, flag: 'all', rating: 'all' });
});

it('persists validated bounded query controls and excludes unowned data', () => {
  const view = { ...readLibraryView(), query: 'x'.repeat(500), sort: 'capture' as const, direction: 'asc' as const, kinds: ['noise', 'hdr', 'noise', 'bad'], editedOnly: true, page: 9e9, scroll: 9e9, images: ['not navigation'] };
  saveLibraryView(view as Parameters<typeof saveLibraryView>[0]);
  const stored = JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY)!);
  expect(stored).toMatchObject({ query: 'x'.repeat(200), sort: 'capture', direction: 'asc', kinds: ['hdr', 'noise'], editedOnly: true, page: 1000000, scroll: 1000000 });
  expect(stored).not.toHaveProperty('images');
  expect(readLibraryView()).toEqual(stored);
});

it.each([
  { query: 4, sort: 'size', direction: 'sideways', kinds: 'hdr', editedOnly: 'true' },
  { query: null, sort: null, direction: [], kinds: [null, {}, 'unknown'], editedOnly: 1 },
])('rejects invalid query fields without discarding valid navigation: %j', patch => {
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library', page: 1, ...patch }));
  expect(readLibraryView()).toMatchObject({ workspace: 'library', page: 1, query: '', sort: 'import', direction: 'desc', kinds: [], editedOnly: false, flag: 'all', rating: 'all' });
});

it.each(['null', '[]', '{broken', '"text"', 'x'.repeat(2049)])('ignores corrupt or oversized storage', value => {
  const initial = readLibraryView();
  localStorage.setItem(LIBRARY_STORAGE_KEY, value);
  expect(readLibraryView()).toEqual(initial);
});

it('works without browser storage', () => {
  const initial = readLibraryView();
  vi.stubGlobal('localStorage', { getItem: () => { throw Error('Blocked'); }, setItem: () => { throw Error('Blocked'); } });
  expect(readLibraryView()).toEqual(initial);
  expect(() => saveLibraryView(initial)).not.toThrow();
});
