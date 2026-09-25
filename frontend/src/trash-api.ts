import { checked } from './api';
import type { RemovedListing, RemovalStatus, RemoveRequest } from './trash-types';
const path = (id: string) => `/api/removed-images/${encodeURIComponent(id)}`;
async function request<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await checked(await fetch(url, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }));
  return response.status === 204 ? undefined as T : response.json();
}
export const trashApi = {
  async list(offset = 0, limit = 48): Promise<RemovedListing> {
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Invalid removed listing offset or limit (1–200).');
    return request(`/api/removed-images?offset=${offset}&limit=${limit}`, 'GET');
  },
  status: (id: string) => request<RemovalStatus>(path(id), 'GET'),
  reconcile: (id: string) => request<RemovalStatus>(`${path(id)}/reconcile`, 'POST'),
  remove: (id: string, body: RemoveRequest) => request<RemovalStatus>(`/api/images/${encodeURIComponent(id)}/remove`, 'POST', body),
  restore: (id: string) => request<RemovalStatus>(`${path(id)}/restore`, 'POST'),
  purge: (id: string) => request<void>(path(id), 'DELETE'),
};
