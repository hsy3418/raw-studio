export interface LibraryView {
  workspace: 'library' | 'develop'; browseId: string | null; developId: string | null;
  page: number; size: 'small' | 'medium' | 'large'; scroll: number;
}
export const LIBRARY_STORAGE_KEY = 'raw-studio.library-view';
const initial: LibraryView = { workspace: 'develop', browseId: null, developId: null, page: 0, size: 'medium', scroll: 0 };
export function readLibraryView(): LibraryView {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw || raw.length > 2048) return { ...initial };
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...initial };
    const id = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(value) ? value : null;
    const integer = (value: unknown, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, max) : 0;
    return {
      workspace: value.workspace === 'library' ? 'library' : 'develop',
      browseId: id(value.browseId), developId: id(value.developId),
      page: integer(value.page, 1000000), scroll: integer(value.scroll, 1000000),
      size: value.size === 'small' || value.size === 'large' ? value.size : 'medium',
    };
  }
  catch { return { ...initial }; }
}
export function saveLibraryView(view: LibraryView) {
  try { localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(view)); }
  catch { /* Browsing still works when browser storage is unavailable. */ }
}
