import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import { Editor } from './editor';
import { defaults, identityFrame, type ImageRecord, type LocalMasks, type Preview } from './types';
import './test/dialog';

const masks = (): LocalMasks => ({ version: 1, items: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Sky', kind: 'linear', enabled: true, inverted: false, start: { x: 0.5, y: 0.65 }, end: { x: 0.5, y: 0.35 }, exposure: -1 }] });
const photo = (id = 'a'): ImageRecord => ({ id, record_token: `token-${id}`, filename: `${id}.CR2`, width: 5760, height: 3840, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults() });
const rendered: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 720, height: 480, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
function server(images = [photo()]) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const id = url.split('/')[3];
    let value: unknown;
    if (url === '/api/health') value = { status: 'ok', raw_supported: true, version: 'test' };
    else if (url === '/api/images') value = images;
    else if (url.endsWith('/preview')) value = rendered;
    else if (url.endsWith('/detail')) {
      const body = JSON.parse(init!.body as string), image = images.find(image => image.id === id)!;
      value = { ...body, image: 'data:image/png;base64,YQ==', output_width: image.width, output_height: image.height, source_width: image.width, source_height: image.height, representation: body.before ? 'before' : 'edited' };
    }
    else if (url.endsWith('/lens-profiles')) value = { status: 'unsupported', reason: 'No profile', profiles: [] };
    else if (url.endsWith('/adjustments')) {
      const index = images.findIndex(image => image.id === id);
      images[index] = { ...images[index], adjustments: JSON.parse(init!.body as string).adjustments };
      value = images[index];
    } else if (url === `/api/images/${id}`) value = images.find(image => image.id === id);
    else throw new Error(`Unexpected fetch: ${url}`);
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal('fetch', fetchMock); return fetchMock;
}
afterEach(() => { sessionStorage.clear(); localStorage.removeItem('raw-studio.library-view'); });

it('opens Local adjustments on the upright unframed source while retaining all current edits', async () => {
  const image = photo(); image.adjustments = { ...defaults(), local_masks: masks(), exposure: 1, frame: { ...identityFrame(), rotation: 90, crop: { x: .2, y: .1, width: .5, height: .6 } } };
  const fetchMock = server([image]); render(<App />); await screen.findByTestId('photo-preview');
  expect(within(screen.getByRole('complementary', { name: 'Develop adjustments' })).getByRole('button', { name: 'Local adjustments' })).toBeEnabled();
  expect(screen.getByText('Linear and radial exposure masks for selected parts of the photograph.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  const dialog = await screen.findByRole('dialog', { name: 'Local adjustments' });
  expect(within(dialog).getByRole('button', { name: 'Add linear mask' })).toBeEnabled();
  await screen.findByTestId('linear-gradient-preview');
  const request = fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)!;
  expect(JSON.parse(request[1]!.body as string)).toEqual({ ...image.adjustments, frame: identityFrame() });
  expect(screen.getByRole('slider', { name: 'Exposure' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
  expect(screen.queryByRole('dialog', { name: 'Local adjustments' })).not.toBeInTheDocument();
  expect(screen.getByRole('slider', { name: 'Exposure' })).toBeEnabled();
});


it.each(['Done', 'Close dialog', 'Escape'])('restores the explicitly captured local-mask opener after %s when disabling it blurs native focus', async closing => {
  server(); render(<App />); await screen.findByTestId('photo-preview');
  const opener = screen.getByRole('button', { name: 'Local adjustments' }); opener.focus();
  const setAttribute = opener.setAttribute.bind(opener);
  // Chromium 147 blurs a focused button synchronously when React disables it.
  vi.spyOn(opener, 'setAttribute').mockImplementation((name, value) => {
    if (name === 'disabled') opener.blur(); setAttribute(name, value);
  });
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Local adjustments' });
  expect(opener).toBeDisabled();
  if (closing === 'Escape') fireEvent(dialog, new Event('cancel', { cancelable: true }));
  else fireEvent.click(within(dialog).getByRole('button', { name: closing }));
  expect(screen.queryByRole('dialog', { name: 'Local adjustments' })).not.toBeInTheDocument();
  expect(opener).toBeEnabled(); expect(opener).toHaveFocus();
});

// jsdom lacks SVG geometry and pointer capture; exercise the actual component/editor path.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number; readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.isPrimary = init.isPrimary ?? true; }
}
function surface() {
  // jsdom does not decode image data URLs or emit the browser load event.
  fireEvent.load(screen.getByTestId('linear-gradient-preview'));
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const svg = screen.getByRole('region', { name: 'Linear mask canvas' }) as unknown as SVGSVGElement;
  svg.setPointerCapture = vi.fn(); svg.releasePointerCapture = vi.fn(); svg.hasPointerCapture = () => true;
  svg.getScreenCTM = () => ({ inverse: () => ({ scale: 2, x: 20, y: 30 }) }) as unknown as DOMMatrix;
  svg.createSVGPoint = () => {
    const point = { x: 0, y: 0, matrixTransform(m: { scale: number; x: number; y: number }) { return { x: (point.x - m.x) / m.scale, y: (point.y - m.y) / m.scale }; } };
    return point as unknown as DOMPoint;
  };
  return svg;
}

it('commits one pointer release through editor.change, preserving Frame and one-step undo through save and reopen', async () => {
  const image = { ...photo(), width: 200, height: 100 };
  image.adjustments = { ...defaults(), exposure: 1, local_masks: masks(), frame: { ...identityFrame(), rotation: 90 } };
  const original = structuredClone(image.adjustments), images = [image];
  const fetchMock = server(images); const change = vi.spyOn(Editor.prototype, 'change');
  const mounted = render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  await screen.findByTestId('linear-gradient-preview');
  const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 220, clientY: 160, button: 0 });
  fireEvent.pointerMove(canvas, { clientX: 260, clientY: 170 });
  expect(change).not.toHaveBeenCalled();
  fireEvent.pointerUp(canvas, { clientX: 300, clientY: 180 });
  const expected = structuredClone(original); (expected.local_masks!.items[0] as import('./types').GradientMask).start = { x: .7, y: .75 };
  expect(change).toHaveBeenCalledExactlyOnceWith({ local_masks: expected.local_masks });
  await waitFor(() => expect(images[0].adjustments).toEqual(expected));
  const save = fetchMock.mock.calls.filter(([url]) => url.endsWith('/adjustments')).at(-1)!;
  expect(JSON.parse(save[1]!.body as string)).toMatchObject({ adjustments: expected, expected_adjustments: original });
  expect(save[1]!.headers).toMatchObject({ 'X-Record-Token': 'token-a' });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close dialog' }));
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1');
  await waitFor(() => expect(screen.getByTestId('save-status')).toHaveTextContent('Saved locally'));
  mounted.unmount(); render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  await screen.findByTestId('linear-gradient-preview');
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '140');
});


it('guards opening while Before or import is active, and cancels an open gesture on a busy transition', async () => {
  const image = { ...photo(), width: 200, height: 100 }; image.adjustments.local_masks = masks();
  const fetchMock = server([image]), original = fetchMock.getMockImplementation()!;
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation((url, init) => url === '/api/images' && init?.method === 'POST'
    ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
  const change = vi.spyOn(Editor.prototype, 'change'), loading = vi.spyOn(Editor.prototype, 'load');
  render(<App />); await screen.findByTestId('photo-preview');
  const editor = loading.mock.contexts[0] as Editor;
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  expect(screen.getByRole('button', { name: 'Local adjustments' })).toBeDisabled();
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Before preview of a.CR2'));
  const before = fetchMock.mock.calls.filter(([url]) => url.endsWith('/preview')).at(-1)!;
  expect(JSON.parse(before[1]!.body as string).local_masks).toEqual({ version: 1, items: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2'));
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  await screen.findByTestId('linear-gradient-preview'); const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 220, clientY: 160, button: 0 });
  fireEvent.pointerMove(canvas, { clientX: 260, clientY: 170 });
  // The modal blocks the visible Import trigger; inject a controller busy transition.
  act(() => { void editor.importFiles([new File(['mock photo'], 'b.CR2')]); });
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole('button', { name: 'Local adjustments' })).toBeDisabled();
  expect(canvas).toHaveAttribute('aria-disabled', 'true');
  fireEvent.pointerUp(canvas, { clientX: 300, clientY: 180 });
  expect(change).not.toHaveBeenCalled();
  await act(async () => finish(new Response(JSON.stringify(photo('b')), { status: 201 })));
});

it.each(['photo', 'record token'] as const)('replaces the modal surface and cancels drafts when the %s changes', async transition => {
  const first = { ...photo(), width: 200, height: 100 }; first.adjustments.local_masks = masks();
  const second = { ...photo('b'), width: 200, height: 100 }; second.adjustments.local_masks = masks();
  const images = [first, second]; server(images);
  const loading = vi.spyOn(Editor.prototype, 'load'), change = vi.spyOn(Editor.prototype, 'change');
  render(<App />); await screen.findByTestId('photo-preview');
  const editor = loading.mock.contexts[0] as Editor;
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  await screen.findByTestId('linear-gradient-preview');
  const oldDialog = screen.getByRole('dialog', { name: 'Local adjustments' }), canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 220, clientY: 160, button: 0 });
  fireEvent.pointerMove(canvas, { clientX: 260, clientY: 170 });
  await act(async () => {
    if (transition === 'photo') await editor.select('b');
    else { images[0] = { ...first, record_token: 'restored-token' }; await editor.refreshCatalog(); await editor.select('a'); }
  });
  await screen.findByTestId('linear-gradient-preview');
  expect(screen.getByRole('dialog', { name: 'Local adjustments' })).not.toBe(oldDialog);
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).not.toBe(canvas);
  fireEvent.pointerUp(canvas, { clientX: 300, clientY: 180 });
  expect(change).not.toHaveBeenCalled();
  expect(editor.getSnapshot().adjustments?.local_masks).toEqual(masks());
});


it('routes add, staged metadata and reset through one group patch with modal undo/redo and Done', async () => {
  const image = photo(); image.adjustments.exposure = 1.5;
  image.adjustments.frame = { ...identityFrame(), rotation: 270 };
  const images = [image]; server(images); const change = vi.spyOn(Editor.prototype, 'change');
  render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Local adjustments' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add linear mask' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add linear mask' }));
  expect(change).toHaveBeenCalledTimes(2);
  expect(dialog.getByRole('combobox', { name: 'Local adjustment' }).querySelectorAll('option')).toHaveLength(2);
  change.mockClear();
  const name = dialog.getByRole('textbox', { name: 'Mask name' });
  fireEvent.change(name, { target: { value: '  Foreground  ' } }); expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: 'Enter' }); fireEvent.blur(name);
  expect(change).toHaveBeenCalledTimes(1);
  expect(name).toHaveValue('Foreground');
  for (const [label, value] of [['Mask exposure (EV)', '-2'], ['Linear mask start X (%)', '25']]) {
    const field = dialog.getByRole('spinbutton', { name: label });
    fireEvent.change(field, { target: { value } }); fireEvent.blur(field);
  }
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Invert mask' }));
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Mask enabled' }));
  const expected = structuredClone(change.mock.calls.at(-1)![0].local_masks!);
  expect(expected.items[1]).toMatchObject({ name: 'Foreground', exposure: -2, start: { x: .25 }, inverted: true, enabled: false });
  fireEvent.click(dialog.getByRole('button', { name: 'Reset masks' }));
  expect(change).toHaveBeenLastCalledWith({ local_masks: { version: 1, items: [] } });
  expect(dialog.getByRole('button', { name: 'Reset masks' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: 'Undo' }));
  expect(dialog.getByRole('combobox', { name: 'Local adjustment' }).querySelectorAll('option')).toHaveLength(2);
  fireEvent.click(dialog.getByRole('button', { name: 'Redo' }));
  expect(dialog.getByRole('button', { name: 'Reset masks' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: 'Undo' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1.5');
  await waitFor(() => expect(images[0].adjustments.local_masks).toEqual(expected));
  expect(images[0].adjustments.frame).toEqual(image.adjustments.frame);
});


it('inspects the latest mask snapshot at 100% and excludes masks from Before without changing edits', async () => {
  const image = photo(); image.adjustments.local_masks = masks();
  const fetchMock = server([image]); render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByRole('button', { name: 'Local adjustments' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Local adjustments' }));
  const field = dialog.getByRole('spinbutton', { name: 'Mask exposure (EV)' });
  fireEvent.change(field, { target: { value: '-3' } }); fireEvent.blur(field);
  fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(512);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(384);
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await screen.findByTestId('detail-region');
  const requests = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/detail'));
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ before: false, adjustments: { local_masks: { items: [{ exposure: -3 }] } } });
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  await waitFor(() => expect(screen.getByTestId('detail-region')).toHaveAttribute('alt', 'Before full-resolution detail of a.CR2'));
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ before: true, adjustments: { local_masks: { version: 1, items: [] } } });
  fireEvent.click(screen.getByRole('button', { name: 'Before' }));
  await waitFor(() => expect(screen.getByTestId('detail-region')).toHaveAttribute('alt', 'Edited full-resolution detail of a.CR2'));
  expect(JSON.parse(requests().at(-1)![1]!.body as string)).toMatchObject({ before: false, adjustments: { local_masks: { items: [{ exposure: -3 }] } } });
});
