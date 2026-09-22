import type { CatalogQuery } from './library-query';

export interface LibraryView extends CatalogQuery {
  workspace: 'library' | 'develop'; browseId: string | null; developId: string | null;
  page: number; size: 'small' | 'medium' | 'large'; scroll: number;
}
export const LIBRARY_STORAGE_KEY = 'raw-studio.library-view';
export const MAX_QUERY_LENGTH = 200;
export const IMAGE_KINDS = ['original', 'hdr', 'focus', 'noise'] as const;

function validateView(raw: unknown): LibraryView {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const id = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(value) ? value : null;
  const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 1000000) : 0;
  return {
    workspace: value.workspace === 'library' ? 'library' : 'develop',
    browseId: id(value.browseId), developId: id(value.developId),
    page: integer(value.page), scroll: integer(value.scroll),
    size: value.size === 'small' || value.size === 'large' ? value.size : 'medium',
    query: typeof value.query === 'string' ? value.query.slice(0, MAX_QUERY_LENGTH) : '',
    sort: value.sort === 'capture' || value.sort === 'filename' || value.sort === 'rating' || value.sort === 'flag' ? value.sort : 'import',
    direction: value.direction === 'asc' ? 'asc' : 'desc',
    kinds: IMAGE_KINDS.filter(kind => Array.isArray(value.kinds) && value.kinds.includes(kind)),
    editedOnly: value.editedOnly === true,
    flag: value.flag === 'unflagged' || value.flag === 'picked' || value.flag === 'rejected' ? value.flag : 'all',
    rating: typeof value.rating === 'string' && ['unrated', '1', '2', '3', '4', '5'].includes(value.rating) ? value.rating as LibraryView['rating'] : 'all',
  };
}
export function readLibraryView(): LibraryView {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    return validateView(raw && raw.length <= 2048 ? JSON.parse(raw) : null);
  }
  catch { return validateView(null); }
}
export function saveLibraryView(view: LibraryView) {
  try { localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(validateView(view))); }
  catch { /* Browsing still works when browser storage is unavailable. */ }
}
