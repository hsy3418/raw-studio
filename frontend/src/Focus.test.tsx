// Mocked frontend integration only. Real processing is covered separately by e2e/focus.spec.js.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { api } from './api';
import { defaults, type FocusJob, type ImageRecord } from './types';
import './test/dialog';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.png`, width: 100, height: 80, is_raw: false, created_at: '', adjustments: defaults() });
const result: ImageRecord = { ...photo('result'), filename: 'result.focus.tif', kind: 'focus', focus: { warnings: ['Movement may cause halos.'] } };
const job = (patch: Partial<FocusJob> = {}): FocusJob => ({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null, ...patch });
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  sessionStorage.clear();
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b'), { ...photo('hdr'), kind: 'hdr' }, result]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'startFocus').mockResolvedValue(job());
  vi.spyOn(api, 'focusJob').mockResolvedValue(job({ status: 'running', progress: 0.5, stage: 'Blending sharp regions' }));
});
afterEach(() => { sessionStorage.clear(); vi.useRealTimers(); });
async function open() {
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.png/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.png/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: 'Focus stack' }));
  const dialog = screen.getByRole('dialog', { name: 'Focus stack' });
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

it('resumes progress and cancellation before the library can load', async () => {
  sessionStorage.setItem('raw-studio.focus-job', 'job');
  let finishList!: (images: ImageRecord[]) => void;
  vi.mocked(api.list).mockReturnValue(new Promise(resolve => { finishList = resolve; }));
  const cancel = vi.spyOn(api, 'cancelFocus').mockResolvedValue(job({ status: 'cancelled' }));
  const user = userEvent.setup(); render(<App />);
  const dialog = await screen.findByRole('dialog', { name: 'Focus stack' });
  await waitFor(() => expect(within(dialog).getByRole('progressbar')).toHaveAttribute('value', '0.5'));
  expect(api.list).not.toHaveBeenCalled(); expect(api.preview).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'Cancel focus stack' }));
  expect(cancel).toHaveBeenCalledExactlyOnceWith('job');
  finishList([photo('a'), photo('b')]);
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.png');
  expect(within(dialog).getByText('Focus stack cancelled. Originals are unchanged.')).toBeVisible();
});

it('explains a missing remembered job even if the status response is immediate', async () => {
  sessionStorage.setItem('raw-studio.focus-job', 'expired');
  vi.mocked(api.focusJob).mockRejectedValue(Object.assign(new Error('Missing job'), { status: 404 }));
  render(<App />);
  const dialog = await screen.findByRole('dialog', { name: 'Focus stack' });
  expect(within(dialog).getByRole('alert')).toHaveTextContent('The server may have restarted');
  expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
});

it('shows matching-dimension validation and preserves the reference when sources change', async () => {
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b'), { ...photo('c'), width: 101 }]);
  const { user, dialog } = await open(); await selectPair(user, dialog);
  await user.selectOptions(within(dialog).getByLabelText('Reference frame'), 'b');
  await user.click(within(dialog).getByRole('checkbox', { name: 'c.png' }));
  expect(within(dialog).getByText(/matching oriented dimensions/)).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Stack focus' })).toBeDisabled();
  await user.click(within(dialog).getByRole('checkbox', { name: 'c.png' }));
  await user.click(within(dialog).getByRole('checkbox', { name: 'b.png' }));
  expect(within(dialog).getByLabelText('Reference frame')).toHaveValue('a');
});

it('surfaces submission errors without hiding originals and permits retry', async () => {
  vi.mocked(api.startFocus).mockRejectedValueOnce(new Error('Another stack job is active'));
  const { user, dialog } = await open(); await selectPair(user, dialog);
  await user.click(within(dialog).getByRole('button', { name: 'Stack focus' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Another stack job is active');
  expect(screen.getByRole('region', { name: 'Photo library' }).querySelectorAll('.library-card')).toHaveLength(4);
  vi.mocked(api.startFocus).mockResolvedValue(job({ status: 'failed', error: 'Insufficient overlap' }));
  await user.click(within(dialog).getByRole('button', { name: 'Stack focus' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Insufficient overlap');
  expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
});

it('also hides focus results from the HDR source picker', async () => {
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.png/ }));
  fireEvent.click(screen.getByRole('button', { name: /a.png/ }), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: 'HDR merge' }));
  const dialog = screen.getByRole('dialog', { name: 'HDR merge' });
  expect(within(dialog).queryByRole('checkbox', { name: result.filename })).not.toBeInTheDocument();
});

it('selects only originals, stacks with explicit options, and edits/downloads the resulting focus master', async () => {
  const { user, dialog } = await open();
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Stack focus' })).toBeDisabled();
  expect(within(dialog).queryByRole('checkbox', { name: result.filename })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('checkbox', { name: 'hdr.png' })).not.toBeInTheDocument();
  expect(within(dialog).getAllByText('100 × 80 px')).toHaveLength(2);
  await selectPair(user, dialog);
  expect(within(dialog).getByText('2 of 12 frames selected')).toBeVisible();
  expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument();
  await user.selectOptions(within(dialog).getByLabelText('Reference frame'), 'b');
  await user.click(within(dialog).getByLabelText('Align frames'));
  await user.click(within(dialog).getByRole('button', { name: 'Stack focus' }));
  expect(api.startFocus).toHaveBeenCalledExactlyOnceWith({ image_ids: ['a', 'b'], reference_id: 'b', align: false });
  expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  await waitFor(() => expect(within(dialog).getByRole('progressbar', { name: 'Focus stack progress' })).toHaveAttribute('value', '0.5'), { timeout: 2000 });
  vi.mocked(api.focusJob).mockResolvedValue(job({ status: 'succeeded', progress: 1, result_id: 'result' }));
  expect(await within(dialog).findByText('Focus stack complete. Result selected for editing.', {}, { timeout: 2000 })).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of result.focus.tif');
  expect(screen.getByText('FOCUS · 100 × 80 px')).toBeVisible();
  expect(screen.queryByLabelText('Tone mapping')).not.toBeInTheDocument();
  expect(screen.getByText(/not a depth map/)).toBeVisible();
  expect(screen.getByText('Movement may cause halos.')).toBeVisible();
  const save = vi.spyOn(api, 'save').mockImplementation(async (_id, adjustments) => ({ ...result, adjustments }));
  const exposure = screen.getByRole('spinbutton', { name: 'Exposure value' });
  fireEvent.change(exposure, { target: { value: '1' } }); fireEvent.blur(exposure);
  await waitFor(() => expect(save).toHaveBeenCalledWith('result', expect.objectContaining({ exposure: 1, tone_mapping: 'none' }), { expected_record_token: 'result', expected_generation: null, expected_adjustments: defaults('focus') }), { timeout: 2000 });
  await user.click(screen.getByRole('button', { name: 'Before' }));
  expect(api.preview).toHaveBeenLastCalledWith('result', defaults('focus'), expect.any(AbortSignal));
  expect(screen.getByText('BEFORE · FOCUS MASTER')).toBeVisible();
  const master = vi.spyOn(api, 'focusMaster').mockResolvedValue(new Blob(['mock TIFF']));
  vi.stubGlobal('URL', { createObjectURL: vi.fn().mockReturnValue('blob:focus-master'), revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await user.click(screen.getByRole('button', { name: 'Download focus master' }));
  expect(master).toHaveBeenCalledExactlyOnceWith('result'); expect(click).toHaveBeenCalledOnce();
});
