import type { PortablePreset, PresetRecord } from './edit-transfer';
export interface PresetListing { presets: PresetRecord[]; errors: { id: string; message: string }[] }
async function request(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(`/api/presets${path}`, { method, ...(signal ? { signal } : {}), ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!response.ok) {
    let message = `Preset request failed (${response.status}). Reload the collection before retrying an uncertain change.`;
    try { const data = await response.json(); if (typeof data.detail === 'string') message = data.detail; else if (Array.isArray(data.detail)) message = data.detail.map((item: { loc?: unknown[]; msg?: string }) => `${item.loc?.join('.') ?? 'Preset'}: ${item.msg ?? 'Invalid value'}`).join('; '); } catch { /* Keep useful status for non-JSON proxy failures. */ }
    throw new Error(message);
  }
  if (response.status === 204) return undefined;
  try { return await response.json(); } catch { throw new Error('Invalid JSON in preset response. Reload the collection before retrying.'); }
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function portablePreset(value: unknown): PortablePreset {
  if (!object(value) || value.format !== 'raw-studio-preset') throw new Error('Invalid preset format.');
  if (value.version !== 1) throw new Error('Unsupported preset version. Only version 1 is supported.');
  if (Object.keys(value).sort().join(',') !== 'format,name,transfer,version') throw new Error('Invalid preset fields. Import portable exports, not server records.');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(value.name)) throw new Error('Invalid preset name. Use 1–80 characters without controls.');
  if (!object(value.transfer) || value.transfer.format !== 'raw-studio-edit-transfer') throw new Error('Invalid preset transfer.');
  if (value.transfer.version !== 1) throw new Error('Unsupported transfer version. Only version 1 is supported.');
  if (!object(value.transfer.categories) || !Object.keys(value.transfer.categories).length) throw new Error('Invalid preset categories.');
  // The backend validates the complete category schema and adjustment ranges before creating any record.
  return value as unknown as PortablePreset;
}
export async function parsePresetFile(file: File): Promise<PortablePreset> {
  if (!Number.isFinite(file.size) || file.size > 64 * 1024 || file.size < 0) throw new Error('Preset file must be at most 64 KiB.');
  let value: unknown;
  const text = await file.text();
  try { value = JSON.parse(text); } catch { throw new Error('Invalid JSON in preset file.'); }
  return portablePreset(value);
}
function presetPath(id: unknown): string {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid preset ID.');
  return `/${id}`;
}
function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('Invalid preset revision.');
  return value;
}
function presetRecord(value: unknown): PresetRecord {
  if (!object(value)) throw new Error('Invalid preset record.');
  const { id, revision: rev, created_at, updated_at, ...portable } = value;
  presetPath(id); revision(rev); portablePreset(portable);
  if (typeof created_at !== 'string' || typeof updated_at !== 'string' || !created_at || !updated_at) throw new Error('Invalid preset timestamps.');
  return value as unknown as PresetRecord;
}
export const presetApi = {
  async export(id: string, signal?: AbortSignal): Promise<PortablePreset> { return portablePreset(await request(`${presetPath(id)}/export`, 'GET', undefined, signal)); },
  async rename(id: string, name: string, expected_revision: number, signal?: AbortSignal): Promise<PresetRecord> {
    const record = presetRecord(await request(presetPath(id), 'PATCH', { name, expected_revision: revision(expected_revision) }, signal));
    if (record.id !== id) throw new Error('Preset response identity does not match the requested preset.');
    return record;
  },
  async remove(id: string, expected_revision: number, signal?: AbortSignal): Promise<void> {
    const result = await request(`${presetPath(id)}?expected_revision=${revision(expected_revision)}`, 'DELETE', undefined, signal);
    if (result !== undefined) throw new Error('Missing preset deletion acknowledgement. Reload before retrying.');
  },
  async create(preset: PortablePreset, signal?: AbortSignal): Promise<PresetRecord> { return presetRecord(await request('', 'POST', portablePreset(preset), signal)); },
  async list(signal?: AbortSignal): Promise<PresetListing> {
    const data = await request('', 'GET', undefined, signal);
    if (!object(data) || !Array.isArray(data.presets) || !Array.isArray(data.errors)) throw new Error('Invalid preset collection response.');
    const result: PresetListing = { presets: [], errors: data.errors.map(item => {
      if (!object(item) || typeof item.id !== 'string' || typeof item.message !== 'string') throw new Error('Invalid preset corruption diagnostic.');
      return { id: item.id, message: item.message };
    }) };
    for (const value of data.presets) {
      try { const record = presetRecord(value); if (result.presets.some(item => item.id === record.id)) throw new Error('Duplicate preset ID.'); result.presets.push(record); }
      catch (error) { result.errors.push({ id: object(value) && typeof value.id === 'string' ? value.id : 'Unknown preset', message: error instanceof Error ? error.message : 'Corrupted preset record.' }); }
    }
    return result;
  },
};
