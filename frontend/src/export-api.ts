import { APIError } from './api';
import type { ExportJob, ExportRequest, ExportSettings, ExportRequestCancellation } from './export-types';

export const exportUUID = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const keys = (v: unknown, names: string) => object(v) && Object.keys(v).sort().join(',') === names.split(' ').sort().join(',');
const integer = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
const text = (v: unknown) => typeof v === 'string' && v.length <= 2048;
const nullableText = (v: unknown) => v === null || text(v);
const timestamp = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
export function validExportSettings(v: unknown): v is ExportSettings {
  if (!keys(v, 'format quality resize profile metadata naming') || !object(v)) return false;
  if (!['jpeg', 'png'].includes(v.format) || !integer(v.quality, 1, 100) || v.profile !== 'srgb' || v.metadata !== 'strip' || v.naming !== 'source-edited') return false;
  const r = v.resize;
  return object(r) && (r.mode === 'original' && keys(r, 'mode') || r.mode === 'long_edge' && keys(r, 'mode long_edge') && integer(r.long_edge, 1, 32768)
    || r.mode === 'fit_box' && keys(r, 'mode width height') && integer(r.width, 1, 32768) && integer(r.height, 1, 32768));
}
function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!object(a) || !object(b)) return false;
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && sameJSON(a[key], b[key]));
}
export function validateExportJob(value: unknown, expected: { id?: string; requestId?: string; request?: ExportRequest } = {}): ExportJob {
  const fail = (): never => { throw new Error('Invalid export response; status is unconfirmed.'); };
  if (!keys(value, 'id client_request_id status stage current_item_id cancel_requested created_at expires_at settings counts items archive') || !object(value)) return fail();
  const j = value;
  if (!exportUUID(j.id) || !exportUUID(j.client_request_id) || expected.id && j.id !== expected.id || expected.requestId && j.client_request_id !== expected.requestId
    || !['queued','running','succeeded','partial','failed','cancelled'].includes(j.status) || !text(j.stage) || typeof j.cancel_requested !== 'boolean'
    || !timestamp(j.created_at) || j.expires_at !== null && !timestamp(j.expires_at) || !validExportSettings(j.settings)
    || !Array.isArray(j.items) || j.items.length < 1 || j.items.length > 200) return fail();
  const counts = { total: j.items.length, completed: 0, succeeded: 0, failed: 0, cancelled: 0, skipped: 0 };
  const ids = new Set<string>(); const images = new Set<string>();
  for (const i of j.items) {
    if (!keys(i, 'id image_id filename output_name width height edit_source status error bytes download_url') || !object(i)
      || !exportUUID(i.id) || !exportUUID(i.image_id) || ids.has(i.id) || images.has(i.image_id) || !text(i.filename)
      || typeof i.output_name !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.(jpg|png)$/.test(i.output_name) || i.output_name.length > 255
      || i.width !== null && !integer(i.width, 1, 32768) || i.height !== null && !integer(i.height, 1, 32768)
      || !['current','saved'].includes(i.edit_source) || !['pending','running','succeeded','failed','cancelled','skipped'].includes(i.status)
      || !nullableText(i.error) || i.bytes !== null && !integer(i.bytes) || i.download_url !== null && i.download_url !== `/api/export/jobs/${j.id}/files/${i.id}`) return fail();
    ids.add(i.id); images.add(i.image_id);
    if (['succeeded','failed','cancelled','skipped'].includes(i.status)) { counts.completed++; counts[i.status as 'succeeded']++; }
    if (i.status === 'succeeded' && (!i.download_url || !i.width || !i.height || !integer(i.bytes, 1))) return fail();
    if (i.status !== 'succeeded' && i.download_url !== null) return fail();
  }
  if (j.current_item_id !== null && !ids.has(j.current_item_id) || !keys(j.counts, 'total completed succeeded failed cancelled skipped')
    || Object.entries(counts).some(([k,v]) => j.counts[k] !== v)) return fail();
  if (!['queued', 'running'].includes(j.status) && counts.completed !== counts.total
    || j.status === 'succeeded' && counts.succeeded !== counts.total
    || j.status === 'partial' && (counts.succeeded === 0 || counts.succeeded === counts.total)
    || j.status === 'failed' && counts.succeeded !== 0) return fail();
  const a = j.archive;
  if (!keys(a, 'status url bytes error') || !object(a) || !['not_needed','pending','running','ready','failed','cancelled'].includes(a.status)
    || a.url !== null && a.url !== `/api/export/jobs/${j.id}/archive` || !nullableText(a.error) || a.bytes !== null && !integer(a.bytes)
    || a.status === 'ready' && (!a.url || !integer(a.bytes, 1)) || a.status !== 'ready' && a.url !== null) return fail();
  if (expected.request && (j.client_request_id !== expected.request.client_request_id || !sameJSON(j.settings, expected.request.settings)
    || j.items.length !== expected.request.items.length || j.items.some((i: any, n: number) => i.image_id !== expected.request!.items[n].image_id || i.edit_source !== expected.request!.items[n].edit_source))) return fail();
  return structuredClone(j) as ExportJob;
}
export function validateRequestCancellation(value: unknown, requestId: string): ExportRequestCancellation {
  if (!keys(value, 'request_id cancelled job') || !object(value) || value.request_id !== requestId || value.cancelled !== true) throw new Error('Invalid export cancellation acknowledgment.');
  const job = value.job === null ? null : validateExportJob(value.job, { requestId });
  if (job && (['queued', 'running'].includes(job.status) || ['pending', 'running'].includes(job.archive.status)) && !job.cancel_requested) throw new Error('Export cancellation is unconfirmed.');
  return { request_id: requestId, cancelled: true, job };
}
async function send(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(`/api/export/${path}`, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), ...(signal ? { signal } : {}) });
  if (!response.ok) {
    let detail = `Export request failed (${response.status}).`;
    try { const data = await response.json(); if (typeof data.detail === 'string') detail = data.detail; } catch { /* Honest fallback for proxy failures. */ }
    throw new APIError(detail, response.status);
  }
  return response.status === 204 ? null : response.json();
}
const idPath = (id: string) => { if (!exportUUID(id)) throw new Error('Invalid export identifier.'); return `jobs/${id}`; };
export const exportApi = {
  start: async (request: ExportRequest) => validateExportJob(await send('jobs', 'POST', request), { request }),
  status: async (id: string, signal?: AbortSignal) => validateExportJob(await send(idPath(id), 'GET', undefined, signal), { id }),
  byRequest: async (requestId: string, signal?: AbortSignal) => { if (!exportUUID(requestId)) throw new Error('Invalid export request identifier.'); return validateExportJob(await send(`requests/${requestId}`, 'GET', undefined, signal), { requestId }); },
  cancelRequest: async (requestId: string) => {
    if (!exportUUID(requestId)) throw new Error('Invalid export request identifier.');
    return validateRequestCancellation(await send(`requests/${requestId}/cancel`, 'POST'), requestId);
  },
  cancel: async (id: string) => validateExportJob(await send(`${idPath(id)}/cancel`, 'POST'), { id }),
  retryArchive: async (id: string) => validateExportJob(await send(`${idPath(id)}/archive`, 'POST'), { id }),
  discard: async (id: string) => { await send(idPath(id), 'DELETE'); },
};
