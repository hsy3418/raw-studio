// Mocked frontend integration only. Real processing is covered separately by the parent production-browser suite.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { Editor } from './editor';
import { NoiseDialog } from './NoiseDialog';
import { FocusDialog } from './FocusDialog';
import { HDRDialog } from './HDRDialog';
import { api } from './api';
import { defaults, type NoiseJob, type ImageRecord } from './types';
import './test/dialog';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.png`, width: 100, height: 80, is_raw: false, created_at: '', adjustments: defaults() });
const result: ImageRecord = { ...photo('result'), filename: 'result.noise.tif', kind: 'noise', noise: { warnings: ['Protected areas retain reference noise.'] } };
const job = (patch: Partial<NoiseJob> = {}): NoiseJob => ({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null, ...patch });
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b'), { ...photo('hdr'), kind: 'hdr' }, result]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'startNoise').mockResolvedValue(job());
  vi.spyOn(api, 'noiseJob').mockResolvedValue(job({ status: 'running', progress: 0.5, stage: 'Blending sharp regions' }));
});
afterEach(() => { sessionStorage.clear(); vi.useRealTimers(); });
async function open() {
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.png/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.png/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: 'Noise stack' }));
  const dialog = screen.getByRole('dialog', { name: 'Noise stack' });
  for (const id of ['a', 'b']) {
    const input = within(dialog).getByRole('checkbox', { name: `${id}.png` });
    expect(input).toBeChecked();
    await user.click(input);
  }
  return { user, dialog };
}
async function selectPair(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.click(within(dialog).getByRole('checkbox', { name: 'a.png' }));
  await user.click(within(dialog).getByRole('checkbox', { name: 'b.png' }));
}

it('disables single-photo detail controls during stack processing without applying them to stack inputs', async () => {
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByText('Noise & sharpening', { selector: 'summary' }));
  const save = vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments }));
  fireEvent.change(screen.getByRole('slider', { name: 'Sharpening' }), { target: { value: '65' } });
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.png/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.png/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: 'Noise stack' }));
  const dialog = screen.getByRole('dialog', { name: 'Noise stack' });
  expect(within(dialog).getByRole('checkbox', { name: 'a.png' })).toBeChecked();
  expect(within(dialog).getByRole('checkbox', { name: 'b.png' })).toBeChecked();
  await user.click(within(dialog).getByRole('button', { name: 'Stack noise' }));
  await waitFor(() => expect(api.startNoise).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledWith('a', expect.objectContaining({ detail: { luminance: 0, color: 0, sharpening: 65 } }), { expected_record_token: 'a', expected_generation: null, expected_adjustments: defaults() });
  expect(api.startNoise).toHaveBeenCalledExactlyOnceWith({ image_ids: ['a', 'b'], reference_id: 'a', align: true });
  await user.click(within(dialog).getByRole('button', { name: 'Hide progress' }));
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  fireEvent.click(screen.getByText('Noise & sharpening', { selector: 'summary' }));
  for (const label of ['Luminance noise reduction', 'Color noise reduction', 'Sharpening']) {
    expect(screen.getByRole('slider', { name: label })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: `${label} value` })).toBeDisabled();
  }
  expect(screen.getByRole('button', { name: 'Reset detail', hidden: true })).toBeDisabled();
});

it('resumes progress and cancellation before the library can load', async () => {
  sessionStorage.setItem('raw-studio.noise-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise(resolve => { finishList = resolve; }));
  const cancel = vi.spyOn(api, 'cancelNoise').mockResolvedValue(job({ status: 'cancelled' }));
  const user = userEvent.setup(); render(<App />);
  const dialog = await screen.findByRole('dialog', { name: 'Noise stack' });
  await waitFor(() => expect(within(dialog).getByRole('progressbar')).toHaveAttribute('value', '0.5'));
  expect(api.list).not.toHaveBeenCalled(); expect(api.preview).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'Cancel noise stack' }));
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  finishList([photo('a'), photo('b')]);
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.png');
  expect(within(dialog).getByText('Noise stack cancelled. Originals are unchanged.')).toBeVisible();
});

it('explains a missing remembered job even if the status response is immediate', async () => {
  sessionStorage.setItem('raw-studio.noise-job', 'expired');
  vi.mocked(api.noiseJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  render(<App />);
  const dialog = await screen.findByRole('dialog', { name: 'Noise stack' });
  expect(within(dialog).getByRole('alert')).toHaveTextContent('The server may have restarted');
  expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
});

it('selects only originals, stacks with explicit options, and edits/downloads the resulting noise master', async () => {
  const { user, dialog } = await open();
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Stack noise' })).toBeDisabled();
  expect(within(dialog).queryByRole('checkbox', { name: result.filename })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('checkbox', { name: 'hdr.png' })).not.toBeInTheDocument();
  expect(within(dialog).getAllByText('100 × 80 px')).toHaveLength(2);
  await selectPair(user, dialog);
  expect(within(dialog).getByText('2 of 12 frames selected')).toBeVisible();
  expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument();
  await user.selectOptions(within(dialog).getByLabelText('Reference frame'), 'b');
  await user.click(within(dialog).getByLabelText('Align frames'));
  await user.click(within(dialog).getByRole('button', { name: 'Stack noise' }));
  expect(api.startNoise).toHaveBeenCalledExactlyOnceWith({ image_ids: ['a', 'b'], reference_id: 'b', align: false });
  expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  await waitFor(() => expect(within(dialog).getByRole('progressbar', { name: 'Noise stack progress' })).toHaveAttribute('value', '0.5'), { timeout: 2000 });
  vi.mocked(api.noiseJob).mockResolvedValue(job({ status: 'succeeded', progress: 1, result_id: 'result' }));
  expect(await within(dialog).findByText('Noise stack complete. Result selected for editing.', {}, { timeout: 2000 })).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of result.noise.tif');
  expect(screen.getByText('NOISE · 100 × 80 px')).toBeVisible();
  expect(screen.queryByLabelText('Tone mapping')).not.toBeInTheDocument();
  expect(screen.getByText(/unedited linear-sRGB noise master/)).toBeVisible();
  expect(screen.getByText('Protected areas retain reference noise.')).toBeVisible();
  const save = vi.spyOn(api, 'save').mockImplementation(async (_id, adjustments) => ({ ...result, adjustments }));
  const exposure = screen.getByRole('spinbutton', { name: 'Exposure value' });
  fireEvent.change(exposure, { target: { value: '1' } }); fireEvent.blur(exposure);
  await waitFor(() => expect(save).toHaveBeenCalledWith('result', expect.objectContaining({ exposure: 1, tone_mapping: 'none' }), { expected_record_token: 'result', expected_generation: null, expected_adjustments: defaults('noise') }), { timeout: 2000 });
  await user.click(screen.getByRole('button', { name: 'Before' }));
  expect(api.preview).toHaveBeenLastCalledWith('result', defaults('noise'), expect.any(AbortSignal));
  expect(screen.getByText('BEFORE · NOISE MASTER')).toBeVisible();
  const master = vi.spyOn(api, 'noiseMaster').mockResolvedValue(new Blob(['mock TIFF']));
  vi.stubGlobal('URL', { createObjectURL: vi.fn().mockReturnValue('blob:noise-master'), revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await user.click(screen.getByRole('button', { name: 'Download noise master' }));
  expect(master).toHaveBeenCalledExactlyOnceWith('result'); expect(click).toHaveBeenCalledOnce();
});

it('retains a visible NOISE library badge and inspectable source provenance after reload', async () => {
  const derived = { ...result, noise: { ...result.noise, image_ids: ['a', 'b'], reference_id: 'b', align: true,
    algorithm: 'robust-temporal-test', alignment: { method: 'bounded-test', crop: { x: 1, y: 2, width: 98, height: 78 }, transforms: [{ scale: 1, tx: 0, ty: 0 }] } } };
  vi.mocked(api.list).mockResolvedValue([derived, photo('a'), photo('b')]);
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  expect(within(screen.getByTestId('image-list')).getByText('NOISE')).toBeVisible();
  await user.click(screen.getByText('Noise stack provenance'));
  const provenance = screen.getByRole('region', { name: 'Noise stack provenance' });
  expect(provenance).toHaveTextContent('Sources: a.png, b.png');
  expect(provenance).toHaveTextContent('Reference: b.png');
  expect(provenance).toHaveTextContent('Alignment: On');
  expect(provenance).toHaveTextContent('robust-temporal-test');
  expect(provenance).toHaveTextContent('bounded-test');
  expect(provenance).toHaveTextContent('98');
});

it('shows matching-dimension validation and preserves the reference when sources change', async () => {
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b'), { ...photo('c'), width: 101 }]);
  const { user, dialog } = await open(); await selectPair(user, dialog);
  await user.selectOptions(within(dialog).getByLabelText('Reference frame'), 'b');
  await user.click(within(dialog).getByRole('checkbox', { name: 'c.png' }));
  expect(within(dialog).getByText(/matching oriented dimensions/)).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Stack noise' })).toBeDisabled();
  await user.click(within(dialog).getByRole('checkbox', { name: 'c.png' }));
  await user.click(within(dialog).getByRole('checkbox', { name: 'b.png' }));
  expect(within(dialog).getByLabelText('Reference frame')).toHaveValue('a');
});

it('surfaces submission errors without hiding originals and permits retry', async () => {
  vi.mocked(api.startNoise).mockRejectedValueOnce(new Error('Another stack job is active'));
  const { user, dialog } = await open(); await selectPair(user, dialog);
  await user.click(within(dialog).getByRole('button', { name: 'Stack noise' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Another stack job is active');
  expect(screen.getByRole('region', { name: 'Photo library' }).querySelectorAll('.library-card')).toHaveLength(4);
  vi.mocked(api.startNoise).mockResolvedValue(job({ status: 'failed', error: 'Insufficient overlap' }));
  await user.click(within(dialog).getByRole('button', { name: 'Stack noise' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Insufficient overlap');
  expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
});

it.each(['HDR merge', 'Focus stack'])('also hides noise results from the %s source picker', async label => {
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.png/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.png/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: label }));
  const dialog = screen.getByRole('dialog', { name: label });
  expect(within(dialog).queryByRole('checkbox', { name: result.filename })).not.toBeInTheDocument();
});

it.each([
  ['focus', 'noiseBusy'], ['focus', 'hdrBusy'], ['hdr', 'noiseBusy'], ['hdr', 'focusBusy'], ['noise', 'focusBusy'], ['noise', 'hdrBusy'],
] as const)('disables %s submission if a conflicting %s state arrives while its dialog is open', async (mode, busyKey) => {
  const state = { ...new Editor().getSnapshot(), loading: false, images: [{ ...photo('a'), exposure_ev: -1 }, { ...photo('b'), exposure_ev: 1 }] };
  const props = { onStack: vi.fn(), onMerge: vi.fn(), onCancel: vi.fn(), onClose: vi.fn() };
  const Component = mode === 'noise' ? NoiseDialog : mode === 'focus' ? FocusDialog : HDRDialog;
  const user = userEvent.setup();
  const view = render(<Component {...props} state={state} />);
  const dialog = screen.getByRole('dialog'); await selectPair(user, dialog);
  const submit = within(dialog).getByRole('button', { name: mode === 'hdr' ? 'Merge HDR' : `Stack ${mode}` });
  expect(submit).toBeEnabled();
  view.rerender(<Component {...props} state={{ ...state, [busyKey]: true }} />);
  expect(submit).toBeDisabled();
});

it('selects repeated originals with explicit reference/alignment options and capture advice', async () => {
  const { user, dialog } = await open();
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Stack noise' })).toBeDisabled();
  expect(within(dialog).queryByRole('checkbox', { name: result.filename })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('checkbox', { name: 'hdr.png' })).not.toBeInTheDocument();
  expect(within(dialog).getAllByText('100 × 80 px')).toHaveLength(2);
  expect(within(dialog).getByText(/same exposure, focus, camera and white balance/)).toBeVisible();
  expect(within(dialog).getByText(/protected areas retain reference noise/i)).toBeVisible();
  expect(within(dialog).getByText(/already registered images/)).toBeVisible();
  await selectPair(user, dialog);
  expect(within(dialog).getByText('2 of 12 frames selected')).toBeVisible();
  expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument();
  await user.selectOptions(within(dialog).getByLabelText('Reference frame'), 'b');
  await user.click(within(dialog).getByLabelText('Align frames'));
  await user.click(within(dialog).getByRole('button', { name: 'Stack noise' }));
  expect(api.startNoise).toHaveBeenCalledExactlyOnceWith({ image_ids: ['a', 'b'], reference_id: 'b', align: false });
  expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  await waitFor(() => expect(within(dialog).getByRole('progressbar', { name: 'Noise stack progress' })).toHaveAttribute('value', '0.5'), { timeout: 2000 });
});
