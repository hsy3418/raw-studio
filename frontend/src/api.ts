import type { WhiteBalanceRequest, WhiteBalanceSample, Adjustments, DetailRegion, DetailRequest, NoiseJob, NoiseRequest, FocusJob, FocusRequest, HDRJob, HDRRequest, ImageRecord, Preview } from './types';

export class APIError extends Error {
  constructor(message: string, public status: number, public code?: string, public headers = new Headers()) { super(message); }
}

// Only the marked 503 establishes that publication did not happen.
export class ImportCheckIncomplete extends APIError {
  constructor(message: string) { super(message, 503); this.name = 'ImportCheckIncomplete'; }
}

export class DuplicateImport extends Error {
  constructor(public image: ImageRecord) { super('This photograph is already in the library.'); this.name = 'DuplicateImport'; }
}

export async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  let message = `Request failed (${response.status}). Please try again.`;
  let code: string | undefined;
  try {
    const body = await response.json();
    const detail = body.detail ?? body;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      if (typeof detail.message === 'string') message = detail.message;
      if (typeof detail.code === 'string') code = detail.code;
    }
    if (typeof detail === 'string') message = detail;
    else if (Array.isArray(detail)) message = detail.map((item) => `${item.loc?.at(-1) ?? 'Request'}: ${item.msg}`).join('; ');
  } catch { /* Proxy errors are not necessarily JSON. */ }
  throw new APIError(message, response.status, code, response.headers);
}

async function json<T>(path: string, method: string, body?: unknown, signal?: AbortSignal, token?: string): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, ...(method === 'GET' ? { cache: 'no-store' as const } : {}), ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json', ...(token === undefined ? {} : { 'X-Record-Token': token }) }, body: JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });
  return (await checked(response)).json();
}
const imagePath = (id: string) => `/images/${encodeURIComponent(id)}`;
const folderPath = (id: string) => `/folders/${encodeURIComponent(id)}`;
export const folderThumbnailURL = (id: string, path: string) => `/api${folderPath(id)}/thumbnail?path=${encodeURIComponent(path)}`;
export const api = {
  image: (id: string) => json<ImageRecord>(imagePath(id), 'GET'),
  applyEdits: (id: string, body: import('./edit-transfer').ApplyEditsRequest, token?: string) => {
    const { expected_record_token, ...payload } = body;
    return json<import('./edit-transfer').ApplyEditsResponse>(`${imagePath(id)}/apply-edits`, 'POST', payload, undefined, token ?? expected_record_token);
  },
  review: (id: string, patch: import('./types').ReviewPatch, token?: string) => json<{ id: string; review: import('./types').Review }>(`${imagePath(id)}/review`, 'PATCH', patch, undefined, token),
  folderPlaces: (signal?: AbortSignal) => json<{ places: import('./types').FolderPlace[] }>('/folder-browser/places', 'GET', undefined, signal),
  folderBrowserEntries: (placeId: string, directory = '', offset = 0, signal?: AbortSignal) => json<import('./types').FolderBrowserListing>('/folder-browser/entries', 'POST', { place_id: placeId, directory, offset, limit: 48 }, signal),
  registerFolder: (placeId: string, directory: string, signal?: AbortSignal) => json<import('./types').FolderRoot>('/folder-browser/register', 'POST', { place_id: placeId, directory }, signal),
  folderEntries: (id: string, directory = '', offset = 0, signal?: AbortSignal) => json<import('./types').FolderListing>(`${folderPath(id)}/entries?directory=${encodeURIComponent(directory)}&offset=${offset}&limit=48`, 'GET', undefined, signal),
  folderOpen: (id: string, path: string) => json<ImageRecord>(`${folderPath(id)}/open`, 'POST', { path }),
  folders: (signal?: AbortSignal) => json<import('./types').FolderRoot[]>('/folders', 'GET', undefined, signal),
  addFolder: (path: string, signal?: AbortSignal) => json<import('./types').FolderRoot>('/folders', 'POST', { path }, signal),
  lensProfiles: (id: string, signal?: AbortSignal) => json<import('./types').LensProfiles>(`${imagePath(id)}/lens-profiles`, 'GET', undefined, signal),
  whiteBalance: (id: string, body: WhiteBalanceRequest, signal?: AbortSignal) => json<WhiteBalanceSample>(`${imagePath(id)}/white-balance`, 'POST', body, signal),
  startNoise: (body: NoiseRequest) => json<NoiseJob>('/noise/jobs', 'POST', body),
  noiseJob: (id: string, signal?: AbortSignal) => json<NoiseJob>(`/noise/jobs/${encodeURIComponent(id)}`, 'GET', undefined, signal),
  cancelNoise: (id: string) => json<NoiseJob>(`/noise/jobs/${encodeURIComponent(id)}/cancel`, 'POST'),
  async noiseMaster(id: string): Promise<Blob> {
    return (await checked(await fetch(`/api${imagePath(id)}/noise-master`, { method: 'GET' }))).blob();
  },
  startFocus: (body: FocusRequest) => json<FocusJob>('/focus/jobs', 'POST', body),
  focusJob: (id: string, signal?: AbortSignal) => json<FocusJob>(`/focus/jobs/${encodeURIComponent(id)}`, 'GET', undefined, signal),
  cancelFocus: (id: string) => json<FocusJob>(`/focus/jobs/${encodeURIComponent(id)}/cancel`, 'POST'),
  async focusMaster(id: string): Promise<Blob> {
    return (await checked(await fetch(`/api${imagePath(id)}/focus-master`, { method: 'GET' }))).blob();
  },
  startHDR: (body: HDRRequest) => json<HDRJob>('/hdr/jobs', 'POST', body),
  hdrJob: (id: string, signal?: AbortSignal) => json<HDRJob>(`/hdr/jobs/${encodeURIComponent(id)}`, 'GET', undefined, signal),
  cancelHDR: (id: string) => json<HDRJob>(`/hdr/jobs/${encodeURIComponent(id)}/cancel`, 'POST'),
  async hdrMaster(id: string): Promise<Blob> {
    return (await checked(await fetch(`/api${imagePath(id)}/hdr-master`, { method: 'GET' }))).blob();
  },
  health: () => json<import('./types').Health>('/health', 'GET'),
  async import(file: File, policy: 'skip' | 'copy' = 'skip'): Promise<ImageRecord> {
    const body = new FormData();
    body.append('file', file);
    const response = await fetch('/api/images', { method: 'POST', headers: { 'X-Import-Duplicate-Policy': policy }, body });
    try { await checked(response); } catch (error) {
      if (response.status === 503 && response.headers.get('X-Import-Outcome') === 'check-incomplete' && error instanceof APIError) {
        throw new ImportCheckIncomplete(error.message);
      }
      throw error;
    }
    const invalid = () => new APIError('Import outcome could not be verified. Check Catalog before retrying.', response.status);
    const image = await response.json().catch(() => { throw invalid(); });
    if (response.status === 201) return image;
    if (response.status === 200 && response.headers.get('X-Import-Outcome') === 'duplicate'
      && image && typeof image.id === 'string' && image.id.length > 0
      && typeof image.filename === 'string' && image.filename.length > 0
      && Number.isInteger(image.width) && image.width > 0 && Number.isInteger(image.height) && image.height > 0
      && typeof image.is_raw === 'boolean' && typeof image.created_at === 'string'
      && image.adjustments && typeof image.adjustments === 'object' && !Array.isArray(image.adjustments)) throw new DuplicateImport(image);
    throw invalid();
  },
  async export(id: string, adjustments: Adjustments, format: 'jpeg' | 'png', quality = 95, token?: string): Promise<Blob> {
    const response = await fetch(`/api${imagePath(id)}/export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(token === undefined ? {} : { 'X-Record-Token': token }) },
      body: JSON.stringify({ adjustments, format, quality }),
    });
    return (await checked(response)).blob();
  },
  async remove(id: string, expectedGeneration?: string): Promise<void> {
    const guard = expectedGeneration === undefined ? '' : `?expected_generation=${encodeURIComponent(expectedGeneration)}`;
    await checked(await fetch(`/api${imagePath(id)}${guard}`, { method: 'DELETE' }));
  },
  list: () => json<ImageRecord[]>('/images', 'GET'),
  preview: (id: string, adjustments: Adjustments, signal?: AbortSignal) => json<Preview>(`${imagePath(id)}/preview`, 'POST', adjustments, signal),
  detail: (id: string, body: DetailRequest, signal?: AbortSignal) => json<DetailRegion>(`${imagePath(id)}/detail`, 'POST', body, signal),
  save: (id: string, adjustments: Adjustments, guard?: import('./edit-transfer').SaveGuard) => {
    const { expected_record_token, ...cas } = guard ?? {};
    return json<ImageRecord>(`${imagePath(id)}/adjustments`, 'PUT', guard ? { adjustments, ...cas } : adjustments, undefined, expected_record_token);
  },
};
