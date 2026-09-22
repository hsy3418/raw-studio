import { expect, it, vi } from 'vitest';
import { parsePresetFile, presetApi } from './preset-api';
import type { PortablePreset } from './edit-transfer';
const portable: PortablePreset = { format: 'raw-studio-preset', version: 1, name: 'Look', transfer: { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 1 } } } };

it('bounds files before reading; parses portable JSON and rejects invalid/unsupported envelopes before any request', async () => {
  const text = vi.fn().mockResolvedValue(JSON.stringify(portable));
  await expect(parsePresetFile({ size: 65537, text } as unknown as File)).rejects.toThrow(/64 KiB/); expect(text).not.toHaveBeenCalled();
  await expect(parsePresetFile({ size: 65536, text } as unknown as File)).resolves.toEqual(portable);
  for (const value of ['{', 'null', '[]', JSON.stringify({ ...portable, version: 2 }), JSON.stringify({ ...portable, transfer: { ...portable.transfer, version: 2 } }), JSON.stringify({ ...portable, id: '../x' })]) {
    await expect(parsePresetFile({ size: value.length, text: async () => value } as File)).rejects.toThrow(/JSON|preset|version|fields/i);
  }
});

const id = '12345678-1234-4234-8234-123456789abc';
const record = { ...portable, id, revision: 1, created_at: '2026-01-01', updated_at: '2026-01-01' };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
it.each(['../name', 'Landscape', '', '12345678123442348234123456789abc'])('rejects non-UUID identifiers before network: %s', async invalid => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(presetApi.export(invalid)).rejects.toThrow(/ID/i);
  await expect(presetApi.rename(invalid, 'Name', 1)).rejects.toThrow(/ID/i);
  await expect(presetApi.remove(invalid, 1)).rejects.toThrow(/ID/i);
  expect(fetch).not.toHaveBeenCalled();
});
it.each([0, -1, 1.1, NaN, Infinity])('requires explicit positive safe-integer revision: %s', async revision => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(presetApi.rename(id, 'Name', revision)).rejects.toThrow(/revision/i);
  await expect(presetApi.remove(id, revision)).rejects.toThrow(/revision/i);
  expect(fetch).not.toHaveBeenCalled();
});
it.each([null, {}, { ...record, id: '../x' }, { ...record, revision: 0 }, { ...record, transfer: null }])('rejects malformed mutation records instead of reporting success: %j', async invalid => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(invalid)));
  await expect(presetApi.create(portable)).rejects.toThrow(/preset|revision|ID/i);
});
it('retains good records and reports malformed list entries as corruption', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ presets: [record, { ...record, id: '../bad' }], errors: [{ id: 'broken', message: 'Cannot read' }] })));
  const listing = await presetApi.list(); expect(listing.presets).toEqual([record]); expect(listing.errors).toHaveLength(2);
});
it.each([response({ detail: 'Revision conflict' }, 409), response({ detail: [{ loc: ['body', 'name'], msg: 'Invalid name' }] }, 422), new Response('proxy failure', { status: 503 }), new Response('not JSON')])('surfaces HTTP/JSON failures', async failure => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failure)); await expect(presetApi.list()).rejects.toThrow(/conflict|Invalid name|503|JSON/);
});
it('rejects rename responses for a different identity and deletion responses without the required acknowledgement', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ ...record, id: '22345678-1234-4234-8234-123456789abc' })).mockResolvedValueOnce(response({})));
  await expect(presetApi.rename(id, 'Name', 1)).rejects.toThrow(/identity/i);
  await expect(presetApi.remove(id, 1)).rejects.toThrow(/acknowledg/i);
});
