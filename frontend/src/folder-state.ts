export interface FolderView { mode: 'catalog' | 'folders'; rootId: string; directory: string; offset: number }
export const FOLDER_STORAGE_KEY = 'raw-studio.folder-view';
function validate(raw: unknown): FolderView {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const rootId = typeof value.rootId === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(value.rootId) ? value.rootId : '';
  const path = value.directory;
  const directory = rootId && typeof path === 'string' && path.length <= 4096 && !/[\\\u0000-\u001f]/.test(path) && !path.startsWith('/') && !path.split('/').some(part => part === '..' || part === '.') ? path : '';
  const offset = rootId && typeof value.offset === 'number' && Number.isSafeInteger(value.offset) && value.offset >= 0 ? Math.floor(Math.min(value.offset, 4992) / 48) * 48 : 0;
  return { mode: value.mode === 'folders' ? 'folders' : 'catalog', rootId, directory, offset };
}
export function readFolderView(): FolderView {
  try { const raw = localStorage.getItem(FOLDER_STORAGE_KEY); return validate(raw && raw.length <= 4608 ? JSON.parse(raw) : null); }
  catch { return validate(null); }
}
export function saveFolderView(view: FolderView) {
  try { localStorage.setItem(FOLDER_STORAGE_KEY, JSON.stringify(validate(view))); }
  catch { /* Navigation still works when storage is blocked. */ }
}
