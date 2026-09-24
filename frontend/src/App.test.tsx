import { removalResponse } from './test/trash';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import './test/dialog';
import { completedExport, imageId } from './test/export-fixtures';
import { defaults, type ImageRecord, type Preview } from './types';

const photo = (id = 'a'): ImageRecord => ({ id, filename: `${id}.CR2`, width: 5760, height: 3840, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults() });
const rendered: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 1280, height: 853, histogram: { red: Array(256).fill(2), green: Array(256).fill(3), blue: Array(256).fill(4), luminance: Array(256).fill(3) }, clipping: { shadows: 0.012, highlights: 0.035 } };
function mockServer(images: ImageRecord[] = []) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    let value: unknown;
    if (url === '/api/health') value = { status: 'ok', raw_supported: true, version: '0.1.0' };
    else if (url === '/api/images' && init?.method === 'POST') return new Response(JSON.stringify(photo()), { status: 201 });
    else if (url === '/api/images') value = images;
    else if (url.endsWith('/preview')) value = rendered;
    else if (url.endsWith('/detail')) {
      const body = JSON.parse(init!.body as string);
      value = { image: 'data:image/png;base64,QQ==', ...body, output_width: 5760, output_height: 3840,
        source_width: 5760, source_height: 3840, representation: body.before ? 'before' : 'edited' };
    }
    else if (url.endsWith('/adjustments')) value = { ...photo(url.split('/')[3]), adjustments: JSON.parse(init!.body as string).adjustments };
    else if (url === '/api/export/jobs') value = completedExport(JSON.parse(init!.body as string), images);
    else if (url.startsWith('/api/images/') && !url.slice('/api/images/'.length).includes('/')) value = images.find(image => image.id === url.split('/')[3]);
    else if (url.endsWith('/remove')) return removalResponse(url, init);
    else throw Error(`Unexpected fetch: ${url}`);
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
afterEach(() => { vi.useRealTimers(); sessionStorage.removeItem('raw-studio.export-job'); localStorage.removeItem('raw-studio.export-settings.v1'); });

it('edits single-frame detail independently with isolated reset, history and Before guards', async () => {
  const image = photo();
  image.adjustments = { ...defaults(), exposure: 1, white_balance_red: 1.2,
    lens: { ...defaults().lens!, profile: 'p', distortion: true },
    frame: { ...defaults().frame!, rotation: 90 } };
  const original = structuredClone(image.adjustments);
  const fetchMock = mockServer([image]);
  render(<App />); await screen.findByTestId('photo-preview');
  const summary = screen.getByText('Noise & sharpening', { selector: 'summary' });
  expect(summary.parentElement?.tagName).toBe('DETAILS');
  expect(summary.parentElement).not.toHaveAttribute('open');
  fireEvent.click(summary);
  for (const [name, value] of [['Luminance noise reduction', '25'], ['Color noise reduction', '40'], ['Sharpening', '60']]) {
    fireEvent.change(screen.getByRole('slider', { name }), { target: { value } });
  }
  const edited = { ...original, detail: { luminance: 25, color: 40, sharpening: 60 } };
  await waitFor(() => {
    const save = fetchMock.mock.calls.filter(([url]) => url.endsWith('/adjustments')).at(-1);
    expect(save).toBeDefined();
    expect(JSON.parse(save![1]!.body as string).adjustments).toEqual(edited);
  });
  expect(image.adjustments).toEqual(original);
  fireEvent.click(screen.getByRole('button', { name: 'Reset detail' }));
  for (const name of ['Luminance noise reduction', 'Color noise reduction', 'Sharpening']) expect(screen.getByRole('slider', { name })).toHaveValue('0');
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toHaveValue('60');
  fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toHaveValue('0');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  for (const name of ['Luminance noise reduction', 'Color noise reduction', 'Sharpening']) {
    expect(screen.getByRole('slider', { name })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: `${name} value` })).toBeDisabled();
  }
  expect(screen.getByRole('button', { name: 'Reset detail' })).toBeDisabled();
  await waitFor(() => {
    const preview = fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)!;
    expect(JSON.parse(preview[1]!.body as string)).toEqual(defaults());
  });
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toBeEnabled();
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toHaveValue('60');
});

it('restores saved detail controls on remount and inspects the latest unsaved values at 100%', async () => {
  const images = [photo()];
  const fetchMock = mockServer(images); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (url.endsWith('/adjustments')) images[0] = { ...images[0], adjustments: JSON.parse(init!.body as string).adjustments };
    return original(url, init);
  });
  const mounted = render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByText('Noise & sharpening', { selector: 'summary' }));
  for (const [name, value] of [['Luminance noise reduction', '20'], ['Color noise reduction', '40'], ['Sharpening', '60']]) fireEvent.change(screen.getByRole('slider', { name }), { target: { value } });
  await waitFor(() => expect(screen.getByTestId('save-status')).toHaveTextContent('Saved locally'));
  mounted.unmount(); render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByText('Noise & sharpening', { selector: 'summary' }));
  for (const [name, value] of [['Luminance noise reduction', 20], ['Color noise reduction', 40], ['Sharpening', 60]] as const) expect(screen.getByRole('spinbutton', { name: `${name} value` })).toHaveValue(value);
  fireEvent.click(screen.getByRole('button', { name: 'Reset edits' }));
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toHaveValue('0');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toHaveValue('60');
  fireEvent.change(screen.getByRole('slider', { name: 'Sharpening' }), { target: { value: '80' } });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(512);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(384);
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await screen.findByTestId('detail-region');
  const requests = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/detail'));
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ adjustments: { detail: { luminance: 20, color: 40, sharpening: 80 } }, before: false });
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  await waitFor(() => expect(screen.getByTestId('detail-region')).toHaveAttribute('alt', 'Before full-resolution detail of a.CR2'));
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ adjustments: { detail: { luminance: 0, color: 0, sharpening: 0 } }, before: true });
});

it('disables detail during import and hydrates imported legacy detail without a startup save', async () => {
  const fetchMock = mockServer([photo()]); const original = fetchMock.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetchMock.mockImplementation((url, init) => url === '/api/images' && init?.method === 'POST'
    ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
  render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByText('Noise & sharpening', { selector: 'summary' }));
  fireEvent.change(screen.getByLabelText('Import photographs'), { target: { files: [new File(['mock raw'], 'b.CR2')] } });
  await waitFor(() => expect(finish).toBeDefined());
  for (const name of ['Luminance noise reduction', 'Color noise reduction', 'Sharpening']) {
    expect(screen.getByRole('slider', { name })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: `${name} value` })).toBeDisabled();
  }
  expect(screen.getByRole('button', { name: 'Reset detail' })).toBeDisabled();
  const legacy = photo('b'); delete legacy.adjustments.detail;
  await act(async () => finish(new Response(JSON.stringify(legacy), { status: 201 })));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.CR2'));
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toBeEnabled();
  expect(screen.getByRole('slider', { name: 'Sharpening' })).toHaveValue('0');
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});

it.each(['pending', 'failed'] as const)('exports current detail edits when persistence is %s and disables modal editing', async persistence => {
  const image = { ...photo(), id: imageId };
  const fetchMock = mockServer([image]); const original = fetchMock.getMockImplementation()!;
  let finishSave!: (value: Response) => void;
  fetchMock.mockImplementation((url, init) => url.endsWith('/adjustments')
    ? persistence === 'failed' ? Promise.reject(new Error('Save unavailable')) : new Promise<Response>(resolve => { finishSave = resolve; })
    : original(url, init));
  const create = vi.fn().mockReturnValue('blob:detail-export');
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: vi.fn() });
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByText('Noise & sharpening', { selector: 'summary' }));
  fireEvent.change(screen.getByRole('slider', { name: 'Luminance noise reduction' }), { target: { value: '35' } });
  fireEvent.change(screen.getByRole('slider', { name: 'Color noise reduction' }), { target: { value: '55' } });
  const number = screen.getByRole('spinbutton', { name: 'Sharpening value' });
  fireEvent.change(number, { target: { value: '75' } }); fireEvent.blur(number);
  await waitFor(() => expect(screen.getByTestId('save-status')).toHaveTextContent(persistence === 'failed' ? 'Save failed' : 'Saving…'));
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  for (const label of ['Luminance noise reduction', 'Color noise reduction', 'Sharpening']) {
    expect(screen.getByRole('slider', { name: label })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: `${label} value` })).toBeDisabled();
  }
  expect(screen.getByRole('button', { name: 'Reset detail', hidden: true })).toBeDisabled();
  const dialog = within(screen.getByRole('dialog', { name: 'Export photographs' }));
  if (persistence === 'pending') {
    expect(dialog.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
    await act(async () => finishSave(new Response(JSON.stringify({ ...image, adjustments: { ...image.adjustments, detail: { luminance: 35, color: 55, sharpening: 75 } } }))));
  }
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Prepare export' })).toBeEnabled());
  fireEvent.change(dialog.getByRole('combobox', { name: 'File format' }), { target: { value: 'png' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Prepare export' }));
  const attachment = await screen.findByRole('link', { name: 'Download image' });
  expect(attachment).toHaveAttribute('href', expect.stringMatching(/^\/api\/export\/jobs\/.*\/files\//));
  expect(download).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  const request = fetchMock.mock.calls.find(([url]) => url === '/api/export/jobs')!;
  expect(JSON.parse(request[1]!.body as string)).toMatchObject({ items: [{ image_id: imageId, adjustments: { ...image.adjustments, detail: { luminance: 35, color: 55, sharpening: 75 } }, edit_source: 'current' }], settings: { format: 'png', quality: 95 } });
  expect(screen.getByTestId('save-status')).toHaveTextContent(persistence === 'failed' ? 'Save failed' : 'Saved locally');
});

it('offers a detected lens without applying it and persists only explicit independent corrections', async () => {
  const image = photo(); image.adjustments.exposure = 1;
  const fetchMock = mockServer([image]);
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((url, init) => url.endsWith('/lens-profiles') ? Promise.resolve(new Response(JSON.stringify({
    status: 'ready', reason: null, camera: 'Canon EOS 5D Mark III', lens: 'EF17-40mm f/4L USM', focal_length: 29, aperture: 4,
    matched_profile: 'p', profiles: [{ id: 'p', label: 'EF17-40mm f/4L USM', distortion: true, vignetting: false, tca: false }],
  }))) : original(url, init));
  render(<App />); await screen.findByTestId('photo-preview');
  const summary = screen.getByText('Lens corrections', { selector: 'summary' });
  expect(summary.parentElement).not.toHaveAttribute('open'); fireEvent.click(summary);
  await screen.findByText(/Detected suggestion/);
  const profile = screen.getByRole('combobox', { name: 'Lens profile' });
  expect(profile).toHaveValue('');
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  fireEvent.change(profile, { target: { value: 'p' } });
  const distortion = screen.getByRole('checkbox', { name: 'Distortion' });
  expect(distortion).not.toBeChecked(); expect(distortion).toBeEnabled();
  expect(screen.getByRole('checkbox', { name: 'Vignetting' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Color fringing (TCA)' })).toBeDisabled();
  fireEvent.click(distortion);
  await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url.endsWith('/adjustments') && JSON.parse(init!.body as string).adjustments.lens.distortion)).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Undo' })); expect(distortion).not.toBeChecked(); expect(profile).toHaveValue('p');
  fireEvent.click(screen.getByRole('button', { name: 'Redo' })); expect(distortion).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Reset lens' })); expect(profile).toHaveValue(''); expect(distortion).not.toBeChecked();
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' })); expect(distortion).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  expect(profile).toBeDisabled(); expect(distortion).toBeDisabled(); expect(screen.getByRole('button', { name: 'Reset lens' })).toBeDisabled();
  await waitFor(() => {
    const request = fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)!;
    expect(JSON.parse(request[1]!.body as string).lens).toEqual(defaults().lens);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Before' })); expect(distortion).toBeEnabled(); expect(distortion).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  expect(profile).toBeDisabled(); expect(distortion).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reset lens', hidden: true })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(distortion).toBeEnabled();
});

it('applies a neutral sample as one undo entry and resets only correction gains', async () => {
  const image = photo();
  image.adjustments = { ...defaults(), exposure: 1, temperature: 12, tint: -7, highlights: -20, shadows: 30,
    frame: { ...defaults().frame!, rotation: 90 } };
  const fetchMock = mockServer([image]);
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((url, init) => url.endsWith('/white-balance')
    ? Promise.resolve(new Response(JSON.stringify({ white_balance_red: 1.5, white_balance_blue: 1.2, sample_rgb: [.2, .3, .25], sample_count: 81, basis: 'decoded-linear-srgb' }))) : original(url, init));
  render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByText('Color', { selector: 'summary' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pick white balance' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Pick white balance' }));
  const preview = await dialog.findByTestId('white-balance-preview');
  expect(dialog.getByRole('button', { name: 'Sample neutral patch' })).toBeDisabled();
  fireEvent.load(preview);
  const x = dialog.getByRole('spinbutton', { name: 'Sample X (%)' });
  fireEvent.change(x, { target: { value: '25' } }); fireEvent.blur(x);
  fireEvent.click(dialog.getByRole('button', { name: 'Sample neutral patch' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByLabelText('White balance correction')).toHaveTextContent('1.500');
  const sample = fetchMock.mock.calls.find(([url]) => url.endsWith('/white-balance'))!;
  expect(JSON.parse(sample[1]!.body as string)).toEqual({ frame: image.adjustments.frame, lens: image.adjustments.lens, x: .25, y: .5 });
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByLabelText('White balance correction')).toHaveTextContent('Red 1.000 · Green 1.000 · Blue 1.000');
  expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reset white balance' }));
  expect(screen.getByLabelText('White balance correction')).toHaveTextContent('Red 1.000 · Green 1.000 · Blue 1.000');
  for (const [name, value] of [['Exposure', '1'], ['Warmth', '12'], ['Tint', '-7'], ['Highlights', '-20'], ['Shadows', '30']]) expect(screen.getByRole('slider', { name })).toHaveValue(value);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByLabelText('White balance correction')).toHaveTextContent('1.500');
});

it('inspects the active photograph with current unsaved edits and Before defaults through the real API client', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(512);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(384);
  const fetchMock = mockServer([photo(), photo('b')]);
  render(<App />);
  await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '1.5' } });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  expect(await screen.findByTestId('detail-region')).toHaveAttribute('alt', 'Edited full-resolution detail of a.CR2');
  const requests = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/detail'));
  expect(requests().at(-1)![0]).toBe('/api/images/a/detail');
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ adjustments: { exposure: 1.5 }, before: false, width: 512, height: 384 });
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  await waitFor(() => expect(screen.getByTestId('detail-region')).toHaveAttribute('alt', 'Before full-resolution detail of a.CR2'));
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ adjustments: defaults(), before: true });
});

it.each(['pending', 'failed', 'debouncing'] as const)('anchors detail to the displayed cropped preview while its replacement is %s', async replacement => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(512);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(384);
  const image = photo();
  image.adjustments.frame!.crop = { x: .25, y: .25, width: .5, height: .5 };
  const fetchMock = mockServer([image]);
  render(<App />);
  const previewImage = await screen.findByTestId('photo-preview');
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((url, init) => url.endsWith('/preview')
    ? replacement === 'failed' ? Promise.reject(new Error('Preview failed')) : new Promise<Response>(() => {})
    : original(url, init));
  fireEvent.click(screen.getByRole('button', { name: replacement === 'debouncing' ? 'Reset edits' : 'Before' }));
  if (replacement === 'debouncing') expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(1);
  if (replacement === 'failed') await screen.findByText('Preview out of date');
  expect(previewImage).toHaveAttribute('alt', 'Edited preview of a.CR2');
  vi.spyOn(previewImage, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 512, height: 384 } as DOMRect);
  fireEvent.doubleClick(previewImage, { clientX: 128, clientY: 192 });
  await screen.findByTestId('detail-region');
  const request = JSON.parse(fetchMock.mock.calls.filter(([url]) => url.endsWith('/detail')).at(-1)![1]!.body as string);
  expect(request.before).toBe(replacement !== 'debouncing');
  expect(request.x + request.width / 2).toBe(2160);
  expect(request.y + request.height / 2).toBe(1920);
});

it('frames numerically in a modal with independent reset, history and canonical export dimensions', async () => {
  const image = { ...photo(), width: 720, height: 480, adjustments: { ...defaults(), exposure: 1 } };
  const fetchMock = mockServer([image]); render(<App />);
  await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByRole('button', { name: 'Frame' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Frame photograph' }));
  for (const [name, value] of [['left', 25], ['top', 25], ['width', 50], ['height', 50]] as const) {
    const input = dialog.getByRole('spinbutton', { name: `Crop ${name} (%)` });
    fireEvent.change(input, { target: { value: String(value) } }); fireEvent.blur(input);
  }
  expect(dialog.getByLabelText('Framed dimensions')).toHaveTextContent('360 × 240');
  fireEvent.click(dialog.getByRole('button', { name: 'Undo' }));
  expect(dialog.getByRole('spinbutton', { name: 'Crop height (%)' })).toHaveValue(75);
  fireEvent.click(dialog.getByRole('button', { name: 'Redo' }));
  expect(dialog.getByRole('spinbutton', { name: 'Crop height (%)' })).toHaveValue(50);
  fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  expect(await within(screen.getByRole('dialog', { name: 'Export photographs' })).findByText('360 × 240 px')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Frame' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reset frame' }));
  expect(screen.getByLabelText('Framed dimensions')).toHaveTextContent('720 × 480');
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1');
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  expect(screen.getByRole('button', { name: 'Frame' })).toBeDisabled();
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).length).toBeGreaterThan(1);
});

it('records an entire pointer gesture as one undo entry in the real editor', async () => {
  class Pointer extends MouseEvent { pointerId: number; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; } }
  vi.stubGlobal('PointerEvent', Pointer);
  mockServer([{ ...photo(), width: 720, height: 480 }]); render(<App />);
  await screen.findByTestId('photo-preview'); fireEvent.click(screen.getByRole('button', { name: 'Frame' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Frame photograph' }));
  await dialog.findByRole('img', { name: 'Uncropped frame preview of a.CR2' });
  const canvas = dialog.getByRole('group', { name: 'Crop canvas' });
  canvas.setPointerCapture = vi.fn(); canvas.releasePointerCapture = vi.fn(); canvas.hasPointerCapture = () => true;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 720, bottom: 480, width: 720, height: 480, toJSON: () => ({}) });
  fireEvent.pointerDown(dialog.getByTestId('crop-handle-se'), { pointerId: 1, clientX: 720, clientY: 480, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 540, clientY: 360 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(dialog.getByRole('button', { name: 'Undo' })).toBeDisabled();
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(dialog.getByLabelText('Framed dimensions')).toHaveTextContent('360 × 240');
  fireEvent.click(dialog.getByRole('button', { name: 'Undo' }));
  expect(dialog.getByLabelText('Framed dimensions')).toHaveTextContent('720 × 480');
  expect(dialog.getByRole('button', { name: 'Undo' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: 'Redo' }));
  expect(dialog.getByLabelText('Framed dimensions')).toHaveTextContent('360 × 240');
});

it('shows an honest empty local workspace and imports a selected file', async () => {
  const fetchMock = mockServer(); const user = userEvent.setup();
  render(<App />);
  expect(await screen.findByText('Your photographs, your workspace.')).toBeVisible();
  expect(screen.queryByTestId('photo-preview')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  expect(screen.queryByTestId('image-list')).not.toBeInTheDocument();
  const input = screen.getByLabelText('Import photographs') as HTMLInputElement;
  expect(input.type).toBe('file');
  expect(input.accept).toContain('.cr2');
  await user.upload(input, new File(['raw bytes'], 'first.CR2'));
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('src', rendered.image);
  expect(screen.getByTestId('save-status')).toHaveTextContent('Saved locally');
  expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
  expect(fetchMock.mock.calls.find(([url, init]) => url === '/api/images' && init?.method === 'POST')?.[1]?.body).toBeInstanceOf(FormData);
});

it('shows every saved import on opening and reopening the library', async () => {
  mockServer([photo(), photo('b')]);
  const mounted = render(<App />);
  await screen.findByTestId('photo-preview');
  const library = within(screen.getByRole('region', { name: 'Local library' }));
  expect(library.getByRole('heading', { name: 'Library 2' })).toBeVisible();
  expect(library.getByRole('button', { name: /a.CR2/ })).toHaveAttribute('aria-pressed', 'true');
  expect(library.getByRole('button', { name: /b.CR2/ })).toBeVisible();
  expect(library.getByRole('button', { name: /b.CR2/ }).querySelector('img')).toHaveAttribute('src', expect.stringContaining('/api/images/b/thumbnail'));
  mounted.unmount();
  render(<App />);
  await screen.findByTestId('photo-preview');
  expect(within(screen.getByTestId('image-list')).getByText('b.CR2')).toBeVisible();
});

it.each(['picker', 'drop'])('reveals a collapsed library after %s import without losing previous images', async (method) => {
  mockServer([photo('b')]);
  const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Hide filmstrip' }));
  expect(screen.queryByTestId('image-list')).not.toBeInTheDocument();
  const file = new File(['synthetic mocked RAW bytes'], 'a.CR2');
  if (method === 'picker') await user.upload(screen.getByLabelText('Import photographs'), file);
  else fireEvent.drop(screen.getByRole('region', { name: 'Photograph workspace' }), { dataTransfer: { files: [file] } });
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2'));
  const list = within(screen.getByTestId('image-list'));
  expect(list.getByText('a.CR2')).toBeVisible();
  expect(list.getByText('b.CR2')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Library 2' })).toBeVisible();
  await user.click(list.getByRole('button', { name: /b.CR2/ }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.CR2'));
  expect(list.getByRole('button', { name: /b.CR2/ })).toHaveAttribute('aria-pressed', 'true');
});

it('edits exposure with undo, redo, reset and a real before comparison', async () => {
  const fetchMock = mockServer([photo()]); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  const exposure = screen.getByRole('slider', { name: 'Exposure' });
  fireEvent.change(exposure, { target: { value: '1.5' } });
  expect(exposure).toHaveValue('1.5');
  expect(screen.getByTestId('save-status')).toHaveTextContent('Unsaved changes');
  await waitFor(() => expect(screen.getByTestId('save-status')).toHaveTextContent('Saved locally'), { timeout: 2000 });
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT' && JSON.parse(init.body as string).adjustments.exposure === 1.5)).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Undo' })); expect(exposure).toHaveValue('0');
  await user.click(screen.getByRole('button', { name: 'Redo' })); expect(exposure).toHaveValue('1.5');
  await user.click(screen.getByRole('button', { name: 'Reset edits' })); expect(exposure).toHaveValue('0');
  await user.click(screen.getByRole('button', { name: 'Undo' })); expect(exposure).toHaveValue('1.5');
  await user.click(screen.getByRole('button', { name: 'Before' }));
  expect(exposure).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Before' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)![1]!.body as string)).toEqual(defaults()));
  expect(screen.getByTestId('histogram')).toBeVisible();
  expect(screen.getByText('1.2%')).toBeVisible();
  expect(screen.getByText('3.5%')).toBeVisible();
  fireEvent.click(screen.getByText('Levels', { selector: 'summary' }));
  expect(screen.getByRole('slider', { name: 'Gamma' })).toHaveAttribute('min', '0.2');
  expect(screen.getByRole('slider', { name: 'White point' })).toHaveAttribute('min', '0.51');
});

it('saves the numeric master curve and prepares a direct image attachment', async () => {
  const fetchMock = mockServer([{ ...photo(), id: imageId }]); const user = userEvent.setup();
  const create = vi.fn().mockReturnValue('blob:local-export'); const revoke = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByText('Curves', { selector: 'summary' }));
  await user.click(within(screen.getByTestId('curve-editor')).getByRole('button', { name: 'Add point' }));
  const output = screen.getByLabelText('Point 2 output');
  fireEvent.change(output, { target: { value: '0.8' } }); fireEvent.blur(output);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  const dialog = screen.getByRole('dialog', { name: 'Export photographs' });
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Prepare export' })).toBeEnabled());
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'File format' }), 'png');
  await user.click(within(dialog).getByRole('button', { name: 'Prepare export' }));
  const attachment = await screen.findByRole('link', { name: 'Download image' });
  expect(attachment).toHaveAttribute('href', expect.stringMatching(/^\/api\/export\/jobs\/.*\/files\//));
  expect(create).not.toHaveBeenCalled(); expect(download).not.toHaveBeenCalled();
  const request = fetchMock.mock.calls.find(([url]) => url === '/api/export/jobs')!;
  expect(JSON.parse(request[1]!.body as string).settings.format).toBe('png');
  expect(JSON.parse(request[1]!.body as string).items[0].adjustments.curve[1]).toEqual({ x: 0.5, y: 0.8 });
  expect(JSON.parse(request[1]!.body as string).items[0].image_id).toBe(imageId);
  expect(screen.getByRole('dialog', { name: 'Export progress' })).toBeInTheDocument();
});

it('requires confirmation to delete a local image and preserves it when canceled', async () => {
  const fetchMock = mockServer([photo(), photo('b')]); const user = userEvent.setup();
  render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Delete selected' }));
  let dialog = screen.getByRole('dialog', { name: 'Remove from library?' });
  expect(within(dialog).getByText(/source file will not be touched/)).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/remove'))).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Delete selected' }));
  dialog = screen.getByRole('dialog', { name: 'Remove from library?' });
  await user.click(within(dialog).getByRole('button', { name: 'Remove from library' }));
  await waitFor(() => expect(within(screen.getByTestId('image-list')).queryByText('a.CR2')).not.toBeInTheDocument());
  expect(within(screen.getByTestId('image-list')).getByText('b.CR2')).toBeVisible();
});

it('recovers from a disconnected server and accepts drag-and-drop import', async () => {
  const fetchMock = mockServer();
  fetchMock.mockRejectedValueOnce(new Error('Local service offline'));
  const user = userEvent.setup(); render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Local service offline');
  await user.click(screen.getByRole('button', { name: 'Reconnect' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  fireEvent.drop(screen.getByRole('region', { name: 'Photograph workspace' }), { dataTransfer: { files: [new File(['raw'], 'drop.CR2')] } });
  expect(await screen.findByTestId('photo-preview')).toBeVisible();
});

it('warns on closing with pending edits and supports history shortcuts outside inputs', async () => {
  mockServer([photo()]); render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('0');
  fireEvent.keyDown(document, { key: 'z', ctrlKey: true, shiftKey: true });
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
  const event = new Event('beforeunload', { cancelable: true });
  act(() => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
});

it('accepts bounded numeric exposure entry without empty or invalid values reaching the API', async () => {
  mockServer([photo()]); render(<App />); await screen.findByTestId('photo-preview');
  const number = screen.getByRole('spinbutton', { name: 'Exposure value' });
  fireEvent.change(number, { target: { value: '2.75' } }); fireEvent.blur(number);
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2.75');
  fireEvent.change(number, { target: { value: '' } }); fireEvent.blur(number);
  expect(number).toHaveValue(2.75);
  fireEvent.change(number, { target: { value: '20' } }); fireEvent.blur(number);
  expect(number).toHaveValue(4);
});

it('keeps the last preview visible on render failure and retries explicitly', async () => {
  const fetchMock = mockServer([photo()]); const user = userEvent.setup();
  render(<App />); await screen.findByTestId('photo-preview');
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((url, init) => url.endsWith('/preview') ? Promise.reject(Error('Renderer unavailable')) : original(url, init));
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  expect(await screen.findByText('Preview out of date')).toBeVisible();
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('src', rendered.image);
  fetchMock.mockImplementation(original);
  await user.click(screen.getByRole('button', { name: 'Retry preview' }));
  await waitFor(() => expect(screen.queryByText('Preview out of date')).not.toBeInTheDocument());
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
});
