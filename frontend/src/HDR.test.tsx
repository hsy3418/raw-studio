// Mocked frontend integration only; no real HDR processing runs in this suite.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { api } from './api';
import { defaults, type HDRJob, type ImageRecord } from './types';
import './test/dialog';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 100, is_raw: true, created_at: '', adjustments: defaults() });
const result: ImageRecord = { ...photo('result'), filename: 'result.hdr.tif', kind: 'hdr', is_raw: false, adjustments: defaults('hdr') };
const job = (patch: Partial<HDRJob> = {}): HDRJob => ({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null, ...patch });
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'startHDR').mockResolvedValue(job());
  vi.spyOn(api, 'hdrJob').mockResolvedValue(job({ status: 'running', progress: 0.5, stage: 'Merging' }));
});
afterEach(() => { sessionStorage.clear(); vi.useRealTimers(); });
async function open() {
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.CR2/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: 'HDR merge' }));
  const dialog = screen.getByRole('dialog', { name: 'HDR merge' });
  for (const id of ['a', 'b']) {
    const input = within(dialog).getByRole('checkbox', { name: `${id}.CR2` });
    expect(input).toBeChecked();
    await user.click(input);
  }
  return { user, dialog };
}
async function selectPair(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.click(within(dialog).getByRole('checkbox', { name: 'a.CR2' }));
  await user.click(within(dialog).getByRole('checkbox', { name: 'b.CR2' }));
}
function ev(dialog: HTMLElement, id: string, value: string) {
  fireEvent.change(within(dialog).getByLabelText(`Exposure EV for ${id}.CR2`), { target: { value } });
}

it('shows resumed progress and permits cancellation before the library is available', async () => {
  sessionStorage.setItem('raw-studio.hdr-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise((resolve) => { finishList = resolve; }));
  const cancel = vi.spyOn(api, 'cancelHDR').mockResolvedValue(job({ status: 'cancelled', stage: 'Cancelled' }));
  const user = userEvent.setup(); render(<App />);
  const dialog = await screen.findByRole('dialog', { name: 'HDR merge' });
  await waitFor(() => expect(within(dialog).getByRole('progressbar', { name: 'HDR merge progress' })).toHaveAttribute('value', '0.5'));
  expect(within(dialog).getByText('running · Merging')).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Cancel HDR merge' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'Cancel HDR merge' }));
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  expect(api.list).toHaveBeenCalledOnce();
  finishList([photo('a'), photo('b')]);
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
  expect(within(dialog).getByText('HDR merge cancelled. Originals are unchanged.')).toBeVisible();
  // Import is intentionally guarded while the native modal still owns focus.
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
});

it('shows an expired restored job even when its status response arrives immediately', async () => {
  sessionStorage.setItem('raw-studio.hdr-job', 'expired');
  vi.mocked(api.hdrJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  render(<App />);
  const dialog = await screen.findByRole('dialog', { name: 'HDR merge' });
  expect(within(dialog).getByRole('alert')).toHaveTextContent('The server may have restarted');
  expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
});

it('shows cancellation and failure states and allows closing without starting a new job', async () => {
  const { user, dialog } = await open(); await selectPair(user, dialog);
  ev(dialog, 'a', '-2'); ev(dialog, 'b', '0');
  await user.click(within(dialog).getByRole('button', { name: 'Merge HDR' }));
  const cancel = vi.spyOn(api, 'cancelHDR').mockResolvedValue(job({ status: 'cancelled', stage: 'Cancelled' }));
  await user.click(within(dialog).getByRole('button', { name: 'Cancel HDR merge' }));
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  expect(within(dialog).getByText('HDR merge cancelled. Originals are unchanged.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  vi.mocked(api.startHDR).mockResolvedValue(job({ status: 'failed', error: 'Dimensions do not match' }));
  await user.click(within(dialog).getByRole('button', { name: 'Merge HDR' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Dimensions do not match');
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.CR2/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: 'HDR merge' }));
  await user.click(screen.getByRole('button', { name: 'Close dialog' }));
  expect(api.startHDR).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText('Tone mapping')).not.toBeInTheDocument();
});

it('keeps HDR tone mapping editable, saves its fields, and uses HDR defaults for Before', async () => {
  vi.mocked(api.list).mockResolvedValue([result]);
  const save = vi.spyOn(api, 'save').mockImplementation(async (_id, adjustments) => ({ ...result, adjustments }));
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  const white = screen.getByRole('spinbutton', { name: 'HDR white point' });
  fireEvent.change(white, { target: { value: '8' } }); fireEvent.blur(white);
  await waitFor(() => expect(save).toHaveBeenCalledWith('result', expect.objectContaining({ hdr_white_point: 8, tone_mapping: 'reinhard' }), { expected_record_token: 'result', expected_generation: null, expected_adjustments: defaults('hdr') }), { timeout: 2000 });
  await user.selectOptions(screen.getByLabelText('Tone mapping'), 'none');
  expect(white).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Before' }));
  expect(api.preview).toHaveBeenLastCalledWith('result', defaults('hdr'), expect.any(AbortSignal));
  expect(screen.getByText('BEFORE · DEFAULT HDR TONE MAP')).toBeVisible();
  expect(screen.getByLabelText('Tone mapping')).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Before' }));
  expect(screen.getByLabelText('Tone mapping')).toHaveValue('none');
  expect(white).toHaveValue(8);
});

it('prepopulates only complete exposure metadata and preserves explicit overrides', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...photo('a'), exposure_ev: -4 }, { ...photo('b'), exposure_ev: -2 }, photo('c'), result]);
  const { user, dialog } = await open();
  expect(within(dialog).queryByRole('checkbox', { name: result.filename })).not.toBeInTheDocument();
  await selectPair(user, dialog);
  expect(within(dialog).getByLabelText('Exposure EV for a.CR2')).toHaveValue(-4);
  expect(within(dialog).getByLabelText('Exposure EV for b.CR2')).toHaveValue(-2);
  ev(dialog, 'a', '-3');
  await user.click(within(dialog).getByRole('checkbox', { name: 'c.CR2' }));
  expect(within(dialog).getByLabelText('Exposure EV for a.CR2')).toHaveValue(-3);
  expect(within(dialog).getByLabelText('Exposure EV for b.CR2')).toHaveValue(null);
  expect(within(dialog).getByLabelText('Exposure EV for c.CR2')).toHaveValue(null);
  expect(within(dialog).getByRole('button', { name: 'Merge HDR' })).toBeDisabled();
});

it('validates exposure range and span and limits selection to seven originals', async () => {
  vi.mocked(api.list).mockResolvedValue(Array.from({ length: 8 }, (_, index) => photo(String.fromCharCode(97 + index))));
  const { user, dialog } = await open(); await selectPair(user, dialog);
  ev(dialog, 'a', '0'); ev(dialog, 'b', '0.1');
  expect(within(dialog).getByText(/span must be between 0.5 and 16/)).toBeVisible();
  const merge = within(dialog).getByRole('button', { name: 'Merge HDR' });
  expect(merge).toBeDisabled();
  ev(dialog, 'b', '31');
  expect(within(dialog).getByText(/between −30 and 30/)).toBeVisible(); expect(merge).toBeDisabled();
  ev(dialog, 'b', '17'); expect(merge).toBeDisabled();
  ev(dialog, 'b', '2'); expect(merge).toBeEnabled();
  ev(dialog, 'a', ''); expect(merge).toBeDisabled();
  for (const id of ['c', 'd', 'e', 'f', 'g']) await user.click(within(dialog).getByRole('checkbox', { name: `${id}.CR2` }));
  expect(within(dialog).getByRole('checkbox', { name: 'h.CR2' })).toBeDisabled();
  expect(api.startHDR).not.toHaveBeenCalled();
});

it('requires explicit missing EVs, polls with progress, and opens the completed HDR for editing', async () => {
  const { user, dialog } = await open();
  expect(within(dialog).getByRole('button', { name: 'Merge HDR' })).toBeDisabled();
  await selectPair(user, dialog);
  expect(within(dialog).getByLabelText('Exposure EV for a.CR2')).toHaveValue(null);
  expect(within(dialog).getByLabelText('Exposure EV for b.CR2')).toHaveValue(null);
  expect(within(dialog).getByText(/Enter a finite EV for every selected frame/)).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Merge HDR' })).toBeDisabled();
  ev(dialog, 'a', '-2'); ev(dialog, 'b', '0');
  await user.selectOptions(within(dialog).getByLabelText('Reference frame'), 'b');
  await user.click(within(dialog).getByLabelText('Align frames'));
  await user.selectOptions(within(dialog).getByLabelText('Deghost'), 'reference');
  await user.click(within(dialog).getByRole('button', { name: 'Merge HDR' }));
  expect(api.startHDR).toHaveBeenCalledExactlyOnceWith({ image_ids: ['a', 'b'], exposure_evs: [-2, 0], reference_id: 'b', align: false, deghost: 'reference' });
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Cancel HDR merge' })).toBeEnabled();
  await waitFor(() => expect(within(dialog).getByRole('progressbar', { name: 'HDR merge progress' })).toHaveAttribute('value', '0.5'), { timeout: 2000 });
  vi.mocked(api.list).mockResolvedValue([result, photo('a'), photo('b')]);
  vi.mocked(api.hdrJob).mockResolvedValue(job({ status: 'succeeded', progress: 1, stage: 'Complete', result_id: 'result' }));
  expect(await within(dialog).findByText('HDR merge complete. Result selected for editing.', {}, { timeout: 2000 })).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of result.hdr.tif');
  expect(screen.getByLabelText('Tone mapping')).toHaveValue('reinhard');
  expect(screen.getByRole('spinbutton', { name: 'HDR white point' })).toHaveValue(4);
  const master = vi.spyOn(api, 'hdrMaster').mockResolvedValue(new Blob(['TIFF bytes'], { type: 'image/tiff' }));
  const create = vi.fn().mockReturnValue('blob:hdr-master');
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await user.click(screen.getByRole('button', { name: 'Download HDR master' }));
  expect(master).toHaveBeenCalledExactlyOnceWith('result');
  expect(click).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledOnce();
});
