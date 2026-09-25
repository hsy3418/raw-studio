import { describe, it, expect, vi } from 'vitest';
import { api } from './api';
import { identityFrame } from './types';

it('samples base white balance with explicit framed coordinates and cancellation, without saving', async () => {
  const result = { white_balance_red: 1.5, white_balance_blue: 1.2, sample_rgb: [.2, .3, .25], sample_count: 81, basis: 'decoded-linear-srgb' };
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(result)));
  vi.stubGlobal('fetch', fetchMock);
  const body = { frame: { ...identityFrame(), rotation: 90 as const }, x: .25, y: .75 };
  const signal = new AbortController().signal;
  expect(await api.whiteBalance('image/a', body, signal)).toEqual(result);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/images/image%2Fa/white-balance', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
});

it('looks up lens profiles with the public schema and an abortable encoded image URL', async () => {
  const profiles = { status: 'ready', reason: null, camera: 'Canon EOS 5D Mark III', lens: 'EF17-40mm f/4L USM', focal_length: 29, aperture: 4, matched_profile: 'p', profiles: [{ id: 'p', label: '17–40', distortion: true, vignetting: false, tca: false }] };
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(profiles)));
  vi.stubGlobal('fetch', fetchMock);
  const signal = new AbortController().signal;
  expect(await api.lensProfiles('image/a', signal)).toEqual(profiles);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/images/image%2Fa/lens-profiles', { method: 'GET', cache: 'no-store', signal });
});

describe('local API', () => {
  it('uses explicit noise options, abortable status, cancellation and the linear TIFF endpoint', async () => {
    const job = { id: 'noise-job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null };
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(job))));
    vi.stubGlobal('fetch', fetchMock);
    const body = { image_ids: ['a', 'b'], reference_id: 'b', align: false };
    const signal = new AbortController().signal;
    expect(await api.startNoise(body)).toEqual(job);
    expect(await api.noiseJob('noise-job', signal)).toEqual(job);
    expect(await api.cancelNoise('noise-job')).toEqual(job);
    expect(fetchMock.mock.calls).toEqual([
      ['/api/noise/jobs', expect.objectContaining({ method: 'POST', body: JSON.stringify(body) })],
      ['/api/noise/jobs/noise-job', { method: 'GET', cache: 'no-store', signal }],
      ['/api/noise/jobs/noise-job/cancel', { method: 'POST' }],
    ]);
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([73, 73, 42, 0])));
    expect((await api.noiseMaster('result')).size).toBe(4);
    expect(fetchMock.mock.calls.at(-1)).toEqual(['/api/images/result/noise-master', { method: 'GET' }]);
  });
  it('uses the focus contract without HDR exposure fields and downloads its binary master', async () => {
    const job = { id: 'focus-job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null };
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(job))));
    vi.stubGlobal('fetch', fetchMock);
    const body = { image_ids: ['a', 'b'], reference_id: 'b', align: false };
    const signal = new AbortController().signal;
    expect(await api.startFocus(body)).toEqual(job);
    expect(await api.focusJob('focus-job', signal)).toEqual(job);
    expect(await api.cancelFocus('focus-job')).toEqual(job);
    expect(fetchMock.mock.calls).toEqual([
      ['/api/focus/jobs', expect.objectContaining({ method: 'POST', body: JSON.stringify(body) })],
      ['/api/focus/jobs/focus-job', { method: 'GET', cache: 'no-store', signal }],
      ['/api/focus/jobs/focus-job/cancel', { method: 'POST' }],
    ]);
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([73, 73, 42, 0])));
    expect((await api.focusMaster('result')).size).toBe(4);
    expect(fetchMock.mock.calls.at(-1)).toEqual(['/api/images/result/focus-master', { method: 'GET' }]);
  });
  it('uses the HDR contract methods and downloads a binary master with GET', async () => {
    const job = { id: 'job-a', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null };
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(job))));
    vi.stubGlobal('fetch', fetchMock);
    const body = { image_ids: ['a', 'b'], exposure_evs: [-2, 0], reference_id: 'b', align: true, deghost: 'reference' as const };
    const signal = new AbortController().signal;
    expect(await api.startHDR(body)).toEqual(job);
    expect(await api.hdrJob('job-a', signal)).toEqual(job);
    expect(await api.cancelHDR('job-a')).toEqual(job);
    expect(fetchMock.mock.calls.slice(0, 3)).toEqual([
      ['/api/hdr/jobs', expect.objectContaining({ method: 'POST', body: JSON.stringify(body) })],
      ['/api/hdr/jobs/job-a', { method: 'GET', cache: 'no-store', signal }],
      ['/api/hdr/jobs/job-a/cancel', { method: 'POST' }],
    ]);
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([73, 73, 42, 0]), { headers: { 'content-type': 'image/tiff' } }));
    expect((await api.hdrMaster('result')).size).toBe(4);
    expect(fetchMock.mock.calls.at(-1)).toEqual(['/api/images/result/hdr-master', { method: 'GET' }]);
  });
  it('preserves HTTP status for an expired process-local HDR job', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Job not found' }), { status: 404 })));
    await expect(api.hdrJob('old-job')).rejects.toMatchObject({ status: 404, message: 'Job not found' });
  });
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
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'X-Import-Duplicate-Policy': 'skip' });
    const result = await api.export('uploaded', { exposure: 2 } as any, 'png', 95);
    expect(result.size).toBe(4);
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ adjustments: { exposure: 2 }, format: 'png', quality: 95 }));
    expect((await api.health()).raw_supported).toBe(true);
    await expect(api.remove('uploaded')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[3]).toEqual(['/api/images/uploaded', { method: 'DELETE' }]);
  });
});

describe('detail region API', () => {
  it('posts strict full-resolution output coordinates with an abort signal', async () => {
    const region = { image: 'data:image/png;base64,AA==', x: 16, y: 32, width: 512, height: 512, output_width: 5760, output_height: 3840, source_width: 5760, source_height: 3840, representation: 'edited' };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(region)));
    vi.stubGlobal('fetch', fetchMock);
    const adjustments = { exposure: 1 } as any;
    const signal = new AbortController().signal;
    expect(await api.detail('image-a', { adjustments, before: false, x: 16, y: 32, width: 512, height: 512 }, signal)).toEqual(region);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/images/image-a/detail', expect.objectContaining({
      method: 'POST', signal,
      body: JSON.stringify({ adjustments, before: false, x: 16, y: 32, width: 512, height: 512 }),
    }));
  });
  it('preserves the 409 busy status so the viewer can retry a bounded number of times', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Another detail request is running. Retry shortly.' }), { status: 409 })));
    await expect(api.detail('image-a', { adjustments: {} as any, before: false, x: 0, y: 0, width: 8, height: 8 }))
      .rejects.toMatchObject({ status: 409, message: 'Another detail request is running. Retry shortly.' });
  });
});
