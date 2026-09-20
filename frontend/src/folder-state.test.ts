import { expect, it, vi } from 'vitest';
import { readFolderView, saveFolderView, FOLDER_STORAGE_KEY } from './folder-state';
it('persists only bounded source navigation, never paths to roots, catalogs or previews', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  const view = { mode: 'folders' as const, rootId: 'root-1', directory: 'shoot #1/街', offset: 48 };
  saveFolderView({ ...view, entries: ['not saved'], preview: 'data:image...', path: '/Volumes/Private' } as typeof view);
  expect(JSON.parse(storage.get(FOLDER_STORAGE_KEY)!)).toEqual(view);
  expect(readFolderView()).toEqual(view);
  for (const directory of ['/absolute', '../escape', 'a/../escape', 'a\\escape', 'a\u0000b', 'a'.repeat(4097)]) {
    storage.set(FOLDER_STORAGE_KEY, JSON.stringify({ ...view, directory, offset: Infinity, rootId: '../invalid' }));
    expect(readFolderView()).toEqual({ mode: 'folders', rootId: '', directory: '', offset: 0 });
  }
  storage.set(FOLDER_STORAGE_KEY, 'x'.repeat(5000));
  expect(readFolderView()).toEqual({ mode: 'catalog', rootId: '', directory: '', offset: 0 });
  storage.set(FOLDER_STORAGE_KEY, JSON.stringify({ ...view, offset: 999999999 }));
  expect(readFolderView().offset).toBe(4992);
});
it('works when browser storage is blocked', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('blocked'); } });
  expect(readFolderView().mode).toBe('catalog');
  expect(() => saveFolderView(readFolderView())).not.toThrow();
});
