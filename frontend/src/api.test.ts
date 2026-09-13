import { describe, it, expect, vi } from 'vitest';
import { api } from './api';

describe('local API', () => {
  it('restores image records from the API without a startup write', async () => {
    const records = [{ id: 'image-a', filename: 'first.cr2' }];
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(records)));
    vi.stubGlobal('fetch', fetchMock);
    expect(await api.list()).toEqual(records);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/images', expect.objectContaining({ method: 'GET' }));
  });
  it('sends direct adjustment bodies for preview and durable save', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ image: 'data:image/jpeg;base64,AA==' }))));
    vi.stubGlobal('fetch', fetchMock);
    const adjustments = { exposure: 1 } as any;
    const signal = new AbortController().signal;
    await api.preview('image-a', adjustments, signal);
    await api.save('image-a', adjustments);
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/images/image-a/preview', expect.objectContaining({ method: 'POST', body: JSON.stringify(adjustments), signal }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/images/image-a/adjustments', expect.objectContaining({ method: 'PUT', body: JSON.stringify(adjustments) }));
  });
  it('surfaces JSON and validation errors instead of treating failures as photos', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Unsupported RAW file' }), { status: 415 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: [{ loc: ['body', 'gamma'], msg: 'out of range' }] }), { status: 422 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 })));
    await expect(api.list()).rejects.toThrow('Unsupported RAW file');
    await expect(api.list()).rejects.toThrow('gamma: out of range');
    await expect(api.list()).rejects.toThrow('502');
  });
  it('imports multipart bytes, exports binary, checks health, and accepts empty deletion', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'uploaded' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok', raw_supported: true, version: '0.1.0' })))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['raw'], 'test.CR2');
    expect(await api.import(file)).toEqual({ id: 'uploaded' });
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('file')).toBe(file);
    expect(fetchMock.mock.calls[0][1].headers).toBeUndefined();
    const result = await api.export('uploaded', { exposure: 2 } as any, 'png', 95);
    expect(result.size).toBe(4);
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ adjustments: { exposure: 2 }, format: 'png', quality: 95 }));
    expect((await api.health()).raw_supported).toBe(true);
    await expect(api.remove('uploaded')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[3]).toEqual(['/api/images/uploaded', { method: 'DELETE' }]);
  });
});
