import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => vi.useRealTimers());
import { LinearGradientDialog, type LinearGradientDialogProps } from './LinearGradientDialog';
import { api } from './api';
import { defaults, identityFrame, type Preview } from './types';
import { createLinearMask } from './local-masks';
import './test/dialog';
// CSS ?raw imports are stubbed by this app's Vitest config; read the real stylesheet.
const { readFileSync } = await vi.importActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('node:fs');
const css = readFileSync('src/LinearGradientDialog.css', 'utf8');

it('keeps mobile controls in normal flow below the photo, with bounded source-aspect SVG and clear instructions', async () => {
  expect(css).toMatch(/@layer components/);
  expect(css).toMatch(/\.linear-gradient-canvas\s*\{[^}]*max-height:/s);
  expect(css).toMatch(/\.linear-gradient-canvas\s*\{[^}]*touch-action:\s*none/s);
  expect(css).toMatch(/@media\s*\(max-width:\s*760px\)/);
  expect(css).toMatch(/\.linear-gradient-tool\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
  expect(css).not.toMatch(/position:\s*(absolute|fixed|sticky)/);
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); render(<LinearGradientDialog {...props()} />);
  const help = screen.getByText('Mask placement help').closest('details')!;
  expect(help).not.toHaveAttribute('open');
  expect(screen.getByText(/Shift for finer steps/i)).not.toBeVisible();
  fireEvent.click(screen.getByText('Mask placement help'));
  expect(screen.getByText(/Shift for finer steps/i)).toBeVisible();
  expect(screen.getByText(/overlay shows the selected mask/i)).toBeVisible();
  await screen.findByTestId('linear-gradient-preview');
});

const rendered = (tag: string): Preview => ({ image: `data:image/jpeg;base64,${tag}`, width: 200, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
function props(): LinearGradientDialogProps {
  return { image: { id: 'a', record_token: 'token-a', filename: 'a.jpg', width: 200, height: 100, is_raw: false, created_at: '', adjustments: defaults() }, adjustments: defaults(), disabled: false, canUndo: false, canRedo: false, onChange: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onClose: vi.fn() };
}

it('selects, stages names/exposure, toggles flags, deletes and resets only the mask group', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); const a = createLinearMask([]), b = createLinearMask([a]); p.adjustments.local_masks = { version: 1, items: [a, b] };
  const mounted = render(<LinearGradientDialog {...p} />);
  const apply = () => { p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] }; mounted.rerender(<LinearGradientDialog {...p} />); };
  await screen.findByTestId('linear-gradient-preview');
  const select = screen.getByRole('combobox', { name: 'Local adjustment' }); expect(select).toHaveValue(a.id);
  fireEvent.change(select, { target: { value: b.id } }); expect(p.onChange).not.toHaveBeenCalled();
  const name = screen.getByRole('textbox', { name: 'Mask name' });
  fireEvent.change(name, { target: { value: '  Sky 🌅  ' } }); expect(p.onChange).not.toHaveBeenCalled(); fireEvent.blur(name);
  expect(p.onChange).toHaveBeenLastCalledWith({ version: 1, items: [a, { ...b, name: 'Sky 🌅' }] }); apply();
  const exposure = screen.getByRole('spinbutton', { name: 'Mask exposure (EV)' });
  exposure.focus(); fireEvent.change(exposure, { target: { value: '-2.5' } }); expect(p.onChange).toHaveBeenCalledOnce();
  fireEvent.keyDown(exposure, { key: 'Enter' }); fireEvent.blur(exposure); expect(p.onChange).toHaveBeenCalledTimes(2); apply();
  expect(p.adjustments.local_masks!.items[1].exposure).toBe(-2.5);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Invert mask' })); apply(); expect(p.adjustments.local_masks!.items[1].inverted).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Mask enabled' })); apply(); expect(p.adjustments.local_masks!.items[1].enabled).toBe(false);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show mask overlay' })); expect(p.onChange).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByRole('button', { name: 'Delete mask' })); expect(p.onChange).toHaveBeenLastCalledWith({ version: 1, items: [a] }); apply();
  expect(select).toHaveValue(a.id);
  fireEvent.click(screen.getByRole('button', { name: 'Reset masks' })); expect(p.onChange).toHaveBeenLastCalledWith({ version: 1, items: [] });
  expect(a.name).toBe('Linear mask 1'); expect(b.name).toBe('Linear mask 2'); expect(b.exposure).toBe(-1);
});

it('adds and selects up to eight independent masks and allows add again after delete', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props();
  const mounted = render(<LinearGradientDialog {...p} />);
  for (let i = 0; i < 8; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Add linear mask' }));
    p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] }; mounted.rerender(<LinearGradientDialog {...p} />);
    expect(screen.getByRole('combobox', { name: 'Local adjustment' })).toHaveValue(p.adjustments.local_masks!.items[i].id);
  }
  expect(screen.getByRole('button', { name: 'Add linear mask' })).toBeDisabled(); expect(p.adjustments.local_masks!.items).toHaveLength(8);
  fireEvent.click(screen.getByRole('button', { name: 'Delete mask' }));
  p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] }; mounted.rerender(<LinearGradientDialog {...p} />);
  expect(screen.getByRole('button', { name: 'Add linear mask' })).toBeEnabled();
  await screen.findByTestId('linear-gradient-preview');
});

it.each([
  ['Linear mask start X (%)', '20', 'start', 'x', .2], ['Linear mask start Y (%)', '80', 'start', 'y', .8],
  ['Linear mask end X (%)', '75', 'end', 'x', .75], ['Linear mask end Y (%)', '25', 'end', 'y', .25],
] as const)('stages and commits %s through the shared validator', async (label, value, endpoint, axis, expected) => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props(); const mask = createLinearMask([]); p.adjustments.local_masks = { version: 1, items: [mask] };
  render(<LinearGradientDialog {...p} />); const field = screen.getByRole('spinbutton', { name: label });
  fireEvent.change(field, { target: { value } }); expect(p.onChange).not.toHaveBeenCalled(); fireEvent.blur(field);
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ version: 1, items: [{ ...mask, [endpoint]: { ...mask[endpoint], [axis]: expected } }] });
  await screen.findByTestId('linear-gradient-preview');
});

it.each([['Mask name', ''], ['Mask name', 'x'.repeat(81)], ['Mask exposure (EV)', '4.1'], ['Mask exposure (EV)', ''], ['Linear mask start X (%)', '-1'], ['Linear mask start Y (%)', '35']])('rejects invalid %s=%s and restores its canonical value', async (label, value) => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  render(<LinearGradientDialog {...p} />); const field = screen.getByRole(label === 'Mask name' ? 'textbox' : 'spinbutton', { name: label });
  const original = (field as HTMLInputElement).value;
  fireEvent.change(field, { target: { value } }); fireEvent.blur(field);
  expect(p.onChange).not.toHaveBeenCalled(); expect((field as HTMLInputElement).value).toBe(original); expect(screen.getByRole('alert')).toBeVisible();
  await screen.findByTestId('linear-gradient-preview');
});

it('provides numeric whole-gradient translation without changing its separation', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  render(<LinearGradientDialog {...p} />); const x = screen.getByRole('spinbutton', { name: 'Linear mask center X (%)' });
  fireEvent.change(x, { target: { value: '75' } }); fireEvent.blur(x);
  expect(p.onChange).toHaveBeenLastCalledWith({ version: 1, items: [expect.objectContaining({ start: { x: .75, y: .65 }, end: { x: .75, y: .35 } })] });
  const y = screen.getByRole('spinbutton', { name: 'Linear mask center Y (%)' });
  fireEvent.change(y, { target: { value: '60' } }); fireEvent.blur(y);
  const moved = vi.mocked(p.onChange).mock.lastCall![0].items[0]; expect(moved.start.y).toBeCloseTo(.75); expect(moved.end.y).toBeCloseTo(.45);
  await screen.findByTestId('linear-gradient-preview');
});

it.each(['disabled', 'history', 'photo', 'Escape'] as const)('discards staged fields on %s and exposes guarded history and safe Done', async transition => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props(); p.canUndo = true; p.canRedo = true; p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  const mounted = render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  const field = screen.getByRole('spinbutton', { name: 'Mask exposure (EV)' }); fireEvent.change(field, { target: { value: '-3' } });
  if (transition === 'Escape') fireEvent.keyDown(field, { key: 'Escape' });
  else if (transition === 'disabled') mounted.rerender(<LinearGradientDialog {...p} disabled />);
  else if (transition === 'history') mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, contrast: 20 }} />);
  else mounted.rerender(<LinearGradientDialog {...p} image={{ ...p.image, record_token: 'restored' }} />);
  fireEvent.blur(field); expect(p.onChange).not.toHaveBeenCalled();
  if (transition === 'disabled') {
    for (const control of [...screen.getAllByRole('spinbutton'), ...screen.getAllByRole('checkbox'), ...screen.getAllByRole('combobox')]) expect(control).toBeDisabled();
    for (const name of ['Undo', 'Redo', 'Add linear mask', 'Delete mask', 'Reset masks']) expect(screen.getByRole('button', { name })).toBeDisabled();
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Undo' })); expect(p.onUndo).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Redo' })); expect(p.onRedo).toHaveBeenCalledOnce();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Done' })); expect(p.onClose).toHaveBeenCalledOnce(); expect(p.onChange).not.toHaveBeenCalled();
});

it('debounces ten rapid keyboard commits into one latest locating request while handles update immediately', async () => {
  vi.useFakeTimers();
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  const mounted = render(<LinearGradientDialog {...p} />);
  await act(async () => {}); fireEvent.load(screen.getByTestId('linear-gradient-preview'));
  preview.mockClear();
  const handle = screen.getByRole('button', { name: 'Move linear mask start' });
  for (let i = 0; i < 10; i++) {
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] };
    mounted.rerender(<LinearGradientDialog {...p} />);
    expect(Number(screen.getByTestId('linear-gradient-axis').getAttribute('x1'))).toBeCloseTo((.5 + (i + 1) * .01) * 200);
    await act(async () => vi.advanceTimersByTime(20));
    fireEvent.load(screen.getByTestId('linear-gradient-preview'));
  }
  expect(p.onChange).toHaveBeenCalledTimes(10); expect(preview).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(229)); expect(preview).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...p.adjustments, frame: identityFrame() }, expect.any(AbortSignal));
});

it('preserves the same-photo canvas and coalesces the latest edit behind physically in-flight work', async () => {
  vi.useFakeTimers();
  const requests: { resolve: (value: Preview) => void; signal?: AbortSignal }[] = [];
  vi.spyOn(api, 'preview').mockImplementation((_id, _adjustments, signal) => new Promise(resolve => requests.push({ resolve, signal })));
  const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] }; const mounted = render(<LinearGradientDialog {...p} />);
  await act(async () => requests[0].resolve(rendered('a')));
  const canvas = screen.getByRole('region', { name: 'Linear mask canvas' }); const handle = screen.getByRole('button', { name: 'Move linear mask end' }); handle.focus();
  mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure: 1 }} />);
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).toBe(canvas); expect(handle).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent(/updating/i);
  await act(async () => vi.advanceTimersByTime(250)); expect(requests).toHaveLength(2);
  for (let exposure = 2; exposure <= 10; exposure++) {
    mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure }} />);
    await act(async () => vi.advanceTimersByTime(250));
  }
  expect(requests[1].signal?.aborted).toBe(false); expect(requests).toHaveLength(2);
  await act(async () => requests[1].resolve(rendered('stale')));
  expect(screen.getByTestId('linear-gradient-preview')).toHaveAttribute('src', rendered('a').image);
  expect(requests).toHaveLength(3);
  expect(api.preview).toHaveBeenLastCalledWith('a', { ...p.adjustments, exposure: 10, frame: identityFrame() }, expect.any(AbortSignal));
  await act(async () => requests[2].resolve(rendered('latest')));
  expect(screen.getByTestId('linear-gradient-preview')).toHaveAttribute('src', rendered('latest').image);
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).toBe(canvas);
});

it.each(['id', 'record_token', 'disabled'] as const)('aborts and rejects preview responses after a %s transition, including abort-ignoring mocks', async transition => {
  vi.useFakeTimers();
  const requests: { resolve: (value: Preview) => void; signal?: AbortSignal }[] = [];
  vi.spyOn(api, 'preview').mockImplementation((_id, _adjustments, signal) => new Promise(resolve => requests.push({ resolve, signal })));
  const p = props(); const mounted = render(<LinearGradientDialog {...p} />);
  await act(async () => requests[0].resolve(rendered('first')));
  mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure: 1 }} />);
  await act(async () => vi.advanceTimersByTime(250));
  const next = transition === 'disabled' ? { ...p, disabled: true } : { ...p, image: { ...p.image, [transition]: 'next' } };
  mounted.rerender(<LinearGradientDialog {...next} />); expect(requests[1].signal?.aborted).toBe(true);
  if (transition !== 'disabled') expect(screen.queryByTestId('linear-gradient-preview')).not.toBeInTheDocument();
  await act(async () => requests[1].resolve(rendered('stale')));
  if (transition !== 'disabled') {
    expect(screen.queryByTestId('linear-gradient-preview')).not.toBeInTheDocument();
    await act(async () => requests[2].resolve(rendered('new')));
    expect(screen.getByTestId('linear-gradient-preview')).toHaveAttribute('src', rendered('new').image);
  } else expect(requests).toHaveLength(2);
});

it.each(['id', 'record_token', 'disabled', 'close', 'unmount'] as const)('cancels the debounce timer and in-flight queue on %s', async transition => {
  vi.useFakeTimers();
  const requests: { resolve: (value: Preview) => void; signal?: AbortSignal }[] = [];
  const preview = vi.spyOn(api, 'preview').mockImplementation((_id, _adjustments, signal) => new Promise(resolve => requests.push({ resolve, signal })));
  const p = props(); const mounted = render(<LinearGradientDialog {...p} />);
  expect(requests).toHaveLength(1); // Initial open is immediate.
  mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure: 1 }} />);
  await act(async () => vi.advanceTimersByTime(100));
  if (transition === 'close') fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  else if (transition === 'unmount') mounted.unmount();
  else mounted.rerender(<LinearGradientDialog {...p} {...(transition === 'disabled' ? { disabled: true } : { image: { ...p.image, [transition]: 'next' } })} />);
  expect(requests[0].signal?.aborted).toBe(true);
  const count = transition === 'id' || transition === 'record_token' ? 2 : 1;
  expect(requests).toHaveLength(count);
  await act(async () => { vi.advanceTimersByTime(1000); requests[0].resolve(rendered('stale')); });
  expect(preview).toHaveBeenCalledTimes(count);
  expect(screen.queryByTestId('linear-gradient-preview')).not.toBeInTheDocument();
});

it.each(['resolve', 'reject'] as const)('keeps the last-edit debounce deadline when in-flight work settles early via %s', async settle => {
  vi.useFakeTimers();
  const requests: { resolve: (value: Preview) => void; reject: (error: Error) => void; signal?: AbortSignal }[] = [];
  const preview = vi.spyOn(api, 'preview').mockImplementation((_id, _adjustments, signal) => new Promise((resolve, reject) => requests.push({ resolve, reject, signal })));
  const p = props(); const mounted = render(<LinearGradientDialog {...p} />);
  mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure: 1 }} />);
  await act(async () => vi.advanceTimersByTime(100));
  mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure: 2 }} />);
  expect(requests[0].signal?.aborted).toBe(false);
  await act(async () => {
    if (settle === 'resolve') requests[0].resolve(rendered('stale')); else requests[0].reject(new Error('Old failure'));
  });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => vi.advanceTimersByTime(249)); expect(preview).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTime(1));
  expect(preview).toHaveBeenCalledTimes(2);
  expect(preview).toHaveBeenLastCalledWith('a', { ...p.adjustments, exposure: 2, frame: identityFrame() }, expect.any(AbortSignal));
});

it.each(['Done', 'Close dialog', 'cancel'] as const)('explicit %s aborts active work before parent unmount and prevents later edits', async close => {
  let resolve!: (value: Preview) => void; let signal: AbortSignal | undefined;
  vi.spyOn(api, 'preview').mockImplementation((_id, _adjustments, s) => { signal = s; return new Promise(r => { resolve = r; }); });
  const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] }; render(<LinearGradientDialog {...p} />);
  if (close === 'cancel') fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); else fireEvent.click(screen.getByRole('button', { name: close }));
  expect(p.onClose).toHaveBeenCalledOnce(); expect(signal?.aborted).toBe(true);
  await act(async () => resolve(rendered('late'))); expect(screen.queryByTestId('linear-gradient-preview')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Add linear mask' })); expect(p.onChange).not.toHaveBeenCalled();
});

it('shows preview errors with explicit retry and never substitutes a previous photo', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValueOnce(rendered('first')).mockRejectedValueOnce(new Error('Source unavailable')).mockResolvedValueOnce(rendered('retried'));
  const p = props(); const mounted = render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  mounted.rerender(<LinearGradientDialog {...p} image={{ ...p.image, id: 'b' }} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Source unavailable'); expect(screen.queryByTestId('linear-gradient-preview')).not.toBeInTheDocument();
  expect(preview).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Retry mask preview' }));
  expect(await screen.findByTestId('linear-gradient-preview')).toHaveAttribute('src', rendered('retried').image);
  expect(preview).toHaveBeenCalledTimes(3);
});

it('recovers an image decode failure explicitly without remounting the same-photo canvas', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValueOnce(rendered('broken')).mockResolvedValueOnce(rendered('decoded'));
  render(<LinearGradientDialog {...props()} />); const picture = await screen.findByTestId('linear-gradient-preview');
  const canvas = screen.getByRole('region', { name: 'Linear mask canvas' }); fireEvent.error(picture);
  expect(screen.getByRole('alert')).toHaveTextContent(/could not display/i); expect(canvas).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Retry mask preview' }));
  await act(async () => {});
  expect(screen.getByTestId('linear-gradient-preview')).toHaveAttribute('src', rendered('decoded').image);
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).toBe(canvas); expect(preview).toHaveBeenCalledTimes(2);
});

it('retries identical image URLs with a fresh decode attempt while retaining the SVG and gating placement', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('same'));
  const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  render(<LinearGradientDialog {...p} />);
  const picture = await screen.findByTestId('linear-gradient-preview');
  const canvas = screen.getByRole('region', { name: 'Linear mask canvas' });
  expect(canvas).toHaveAttribute('aria-disabled', 'true');
  fireEvent.load(picture); expect(canvas).toHaveAttribute('aria-disabled', 'false');
  fireEvent.error(picture); expect(screen.getByRole('alert')).toHaveTextContent(/could not display/i);
  fireEvent.click(screen.getByRole('button', { name: 'Retry mask preview' }));
  fireEvent.load(picture); // Old node can still dispatch while Retry's API call is pending.
  expect(screen.getByRole('alert')).toHaveTextContent(/could not display/i);
  expect(canvas).toHaveAttribute('aria-disabled', 'true');
  await act(async () => {});
  const retried = screen.getByTestId('linear-gradient-preview');
  expect(preview).toHaveBeenCalledTimes(2); expect(retried).not.toBe(picture);
  expect(retried).toHaveAttribute('src', picture.getAttribute('src'));
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).toBe(canvas);
  expect(canvas).toHaveAttribute('aria-disabled', 'true');
  fireEvent.load(picture); expect(canvas).toHaveAttribute('aria-disabled', 'true');
  fireEvent.error(retried); expect(screen.getByRole('alert')).toHaveTextContent(/could not display/i);
  expect(canvas).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Retry mask preview' }));
  await act(async () => {});
  const recovered = screen.getByTestId('linear-gradient-preview');
  fireEvent.load(recovered); expect(canvas).toHaveAttribute('aria-disabled', 'false');
  fireEvent.error(retried); expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it.each(['id', 'record_token', 'disabled', 'close'] as const)('fences stale image load/error events after %s', async transition => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('same'));
  const p = props(); const mounted = render(<LinearGradientDialog {...p} />);
  const oldPicture = await screen.findByTestId('linear-gradient-preview');
  fireEvent.load(oldPicture);
  if (transition === 'close') fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  else mounted.rerender(<LinearGradientDialog {...p} {...(transition === 'disabled' ? { disabled: true } : { image: { ...p.image, [transition]: 'next' } })} />);
  fireEvent.error(oldPicture); expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.load(oldPicture);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => {});
  const canvas = screen.getByRole('region', { name: 'Linear mask canvas' });
  expect(canvas).toHaveAttribute('aria-disabled', 'true');
  if (transition === 'id' || transition === 'record_token') {
    expect(preview).toHaveBeenCalledTimes(2);
    fireEvent.load(oldPicture); expect(canvas).toHaveAttribute('aria-disabled', 'true');
    fireEvent.load(screen.getByTestId('linear-gradient-preview'));
    fireEvent.error(oldPicture); expect(canvas).toHaveAttribute('aria-disabled', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  }
});

function pointerSurface() {
  fireEvent.load(screen.getByTestId('linear-gradient-preview'));
  class TestPointer extends MouseEvent { readonly pointerId = 1; readonly isPrimary = true; }
  vi.stubGlobal('PointerEvent', TestPointer);
  const svg = screen.getByRole('region', { name: 'Linear mask canvas' }) as unknown as SVGSVGElement;
  svg.setPointerCapture = vi.fn(); svg.releasePointerCapture = vi.fn(); svg.hasPointerCapture = () => true;
  svg.getScreenCTM = () => ({ inverse: () => ({}) }) as DOMMatrix;
  svg.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform(this: { x: number; y: number }) { return this; } }) as unknown as DOMPoint;
  return svg;
}

it('commits one whole-group pointer edit and does not send previews during local moves', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props();
  const a = createLinearMask([]), b = createLinearMask([a]); p.adjustments.local_masks = { version: 1, items: [a, b] };
  const before = structuredClone(p.adjustments); render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  const svg = pointerSurface(); fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 100, clientY: 65, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 110, clientY: 60 }); fireEvent.pointerMove(svg, { clientX: 120, clientY: 70 });
  expect(p.onChange).not.toHaveBeenCalled(); expect(preview).toHaveBeenCalledOnce();
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ version: 1, items: [{ ...a, start: { x: .7, y: .75 } }, b] });
  const result = vi.mocked(p.onChange).mock.lastCall![0]; result.items[1].end.x = 0;
  expect(p.adjustments).toEqual(before);
});

it.each(['before', 'after'] as const)('retains an active same-photo drag through API replacement and releases %s image load', async release => {
  vi.useFakeTimers();
  const requests: { resolve: (value: Preview) => void }[] = [];
  const preview = vi.spyOn(api, 'preview').mockImplementation(() => new Promise(resolve => requests.push({ resolve })));
  const p = props(); const mask = createLinearMask([]); p.adjustments.local_masks = { version: 1, items: [mask] };
  const mounted = render(<LinearGradientDialog {...p} />);
  await act(async () => requests[0].resolve(rendered('initial')));
  const svg = pointerSurface();
  fireEvent.keyDown(screen.getByTestId('linear-gradient-end'), { key: 'ArrowRight' });
  p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] };
  mounted.rerender(<LinearGradientDialog {...p} />);
  await act(async () => vi.advanceTimersByTime(250)); expect(requests).toHaveLength(2);
  vi.mocked(p.onChange).mockClear();
  const picture = screen.getByTestId('linear-gradient-preview');
  const handle = screen.getByTestId('linear-gradient-start');
  fireEvent.pointerDown(handle, { clientX: 100, clientY: 65, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 120, clientY: 70 });
  await act(async () => requests[1].resolve(rendered('replacement')));
  const replacement = screen.getByTestId('linear-gradient-preview');
  expect(replacement).not.toBe(picture);
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).toBe(svg);
  expect(screen.getByTestId('linear-gradient-start')).toBe(handle);
  expect(handle).toHaveFocus();
  // A normal replacement decode must not release capture or erase the local draft.
  expect(svg.releasePointerCapture).not.toHaveBeenCalled();
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '120');
  if (release === 'after') fireEvent.load(replacement);
  expect(svg.releasePointerCapture).not.toHaveBeenCalled();
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '120');
  expect(p.onChange).not.toHaveBeenCalled(); expect(preview).toHaveBeenCalledTimes(2);
  fireEvent.pointerMove(svg, { clientX: 130, clientY: 72 });
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '130');
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 });
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ version: 1, items: [{ ...p.adjustments.local_masks!.items[0], start: { x: .7, y: .75 } }] });
  expect(svg.releasePointerCapture).toHaveBeenCalledOnce();
  if (release === 'before') fireEvent.load(replacement);
  expect(p.onChange).toHaveBeenCalledOnce(); expect(preview).toHaveBeenCalledTimes(2);
});

async function pendingReplacementDrag() {
  vi.useFakeTimers();
  const requests: { resolve: (value: Preview) => void; reject: (error: Error) => void }[] = [];
  vi.spyOn(api, 'preview').mockImplementation(() => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  const p = props(); p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  const mounted = render(<LinearGradientDialog {...p} />);
  await act(async () => requests[0].resolve(rendered('same')));
  const svg = pointerSurface();
  fireEvent.keyDown(screen.getByTestId('linear-gradient-end'), { key: 'ArrowRight' });
  p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] };
  mounted.rerender(<LinearGradientDialog {...p} />);
  await act(async () => vi.advanceTimersByTime(250));
  vi.mocked(p.onChange).mockClear();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 100, clientY: 65, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 120, clientY: 70 });
  return { p, mounted, svg, requests };
}

it.each(['API', 'decode'] as const)('cancels the active drag on replacement %s failure and gates same-URL Retry until its own load', async failure => {
  const { p, svg, requests } = await pendingReplacementDrag();
  if (failure === 'API') await act(async () => requests[1].reject(new Error('Replacement unavailable')));
  else {
    await act(async () => requests[1].resolve(rendered('same')));
    expect(svg.releasePointerCapture).not.toHaveBeenCalled();
    fireEvent.error(screen.getByTestId('linear-gradient-preview'));
  }
  const failed = screen.getByTestId('linear-gradient-preview');
  expect(screen.getByRole('alert')).toHaveTextContent(failure === 'API' ? 'Replacement unavailable' : /could not display/i);
  expect(svg).toHaveAttribute('aria-disabled', 'true');
  expect(svg.releasePointerCapture).toHaveBeenCalledOnce();
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '100');
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 }); expect(p.onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry mask preview' }));
  expect(requests).toHaveLength(3);
  fireEvent.load(failed); expect(svg).toHaveAttribute('aria-disabled', 'true');
  await act(async () => requests[2].resolve(rendered('same')));
  const retried = screen.getByTestId('linear-gradient-preview');
  expect(retried).not.toBe(failed); expect(retried).toHaveAttribute('src', failed.getAttribute('src'));
  expect(screen.getByRole('region', { name: 'Linear mask canvas' })).toBe(svg);
  fireEvent.load(failed); fireEvent.error(failed);
  expect(svg).toHaveAttribute('aria-disabled', 'true');
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 100, clientY: 65, button: 0 });
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 }); expect(p.onChange).not.toHaveBeenCalled();
  fireEvent.load(retried); expect(svg).toHaveAttribute('aria-disabled', 'false');
  fireEvent.error(failed); expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 }); expect(p.onChange).not.toHaveBeenCalled();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 100, clientY: 65, button: 0 });
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ version: 1, items: [{ ...p.adjustments.local_masks!.items[0], start: { x: .7, y: .75 } }] });
});

it.each(['id', 'record_token', 'dimensions', 'disabled', 'close', 'unmount'] as const)('cancels a drag during replacement decode on %s and does not carry readiness across lifecycles', async transition => {
  const { p, mounted, svg, requests } = await pendingReplacementDrag();
  await act(async () => requests[1].resolve(rendered('replacement')));
  const stale = screen.getByTestId('linear-gradient-preview');
  expect(svg.releasePointerCapture).not.toHaveBeenCalled();
  if (transition === 'close') fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  else if (transition === 'unmount') mounted.unmount();
  else {
    if (transition === 'disabled') p.disabled = true;
    else p.image = { ...p.image, ...(transition === 'dimensions' ? { width: 400 } : { [transition]: 'next' }) };
    mounted.rerender(<LinearGradientDialog {...p} />);
  }
  expect(svg.releasePointerCapture).toHaveBeenCalledOnce();
  fireEvent.load(stale); fireEvent.error(stale);
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 }); expect(p.onChange).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  if (transition === 'close' || transition === 'unmount') return;
  if (transition === 'disabled') { p.disabled = false; mounted.rerender(<LinearGradientDialog {...p} />); }
  await act(async () => requests[2].resolve(rendered('next')));
  const nextSvg = screen.getByRole('region', { name: 'Linear mask canvas' });
  expect(nextSvg).toHaveAttribute('aria-disabled', 'true');
  fireEvent.load(stale); fireEvent.error(stale);
  expect(nextSvg).toHaveAttribute('aria-disabled', 'true');
  fireEvent.load(screen.getByTestId('linear-gradient-preview'));
  expect(nextSvg).toHaveAttribute('aria-disabled', 'false');
  fireEvent.pointerUp(nextSvg, { clientX: 140, clientY: 75 }); expect(p.onChange).not.toHaveBeenCalled();
});

it.each([
  ['load', 'none'], ['error', 'none'],
  ['load', 'resolve'], ['error', 'resolve'],
  ['load', 'reject'], ['error', 'reject'],
] as const)('ignores old replacement %s after disable/re-enable before the fresh API response (mixed API: %s)', async (event, settlement) => {
  const { p, mounted, svg, requests } = await pendingReplacementDrag();
  await act(async () => requests[1].resolve(rendered('same')));
  const stale = screen.getByTestId('linear-gradient-preview');
  mounted.rerender(<LinearGradientDialog {...p} disabled />);
  mounted.rerender(<LinearGradientDialog {...p} />);
  expect(requests).toHaveLength(3);
  if (settlement !== 'none') {
    // Queue ordinary edits behind this lifecycle's physically pending request.
    for (const exposure of [1, 2]) {
      p.adjustments = { ...p.adjustments, exposure };
      mounted.rerender(<LinearGradientDialog {...p} />);
      await act(async () => vi.advanceTimersByTime(250));
      expect(requests).toHaveLength(3);
    }
    // Cancel again, then let the abort-ignoring API settle before the fresh response.
    mounted.rerender(<LinearGradientDialog {...p} disabled />);
    mounted.rerender(<LinearGradientDialog {...p} />);
    expect(requests).toHaveLength(4);
    await act(async () => {
      if (settlement === 'resolve') requests[2].resolve(rendered('obsolete'));
      else requests[2].reject(new Error('Obsolete API failure'));
      vi.advanceTimersByTime(1000);
    });
    expect(requests).toHaveLength(4);
    expect(screen.getByTestId('linear-gradient-preview')).toBe(stale);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  }
  expect(svg.releasePointerCapture).toHaveBeenCalledOnce();
  expect(svg).toHaveAttribute('aria-disabled', 'true');
  fireEvent[event](stale);
  expect(svg).toHaveAttribute('aria-disabled', 'true');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  // Neither event ordering nor the old pointer release can revive this lifecycle.
  fireEvent.load(stale); fireEvent.error(stale);
  expect(svg).toHaveAttribute('aria-disabled', 'true');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 });
  fireEvent.keyDown(screen.getByTestId('linear-gradient-start'), { key: 'ArrowRight' });
  expect(p.onChange).not.toHaveBeenCalled();
  await act(async () => requests[settlement === 'none' ? 2 : 3].resolve(rendered('same')));
  const fresh = screen.getByTestId('linear-gradient-preview');
  expect(fresh).not.toBe(stale);
  expect(svg).toHaveAttribute('aria-disabled', 'true');
  fireEvent.load(fresh);
  expect(svg).toHaveAttribute('aria-disabled', 'false');
  fireEvent.error(stale);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 });
  expect(p.onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId('linear-gradient-start'), { key: 'ArrowRight' });
  expect(p.onChange).toHaveBeenCalledOnce();
});

it.each(['Undo', 'Redo'] as const)('cancels an active drag immediately on %s even if parent history delivery is delayed', async action => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a')); const p = props(); p.canUndo = true; p.canRedo = true; p.adjustments.local_masks = { version: 1, items: [createLinearMask([])] };
  render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview'); const svg = pointerSurface();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 100, clientY: 65, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 120, clientY: 70 }); fireEvent.click(screen.getByRole('button', { name: action }));
  fireEvent.pointerUp(svg, { clientX: 140, clientY: 75 }); expect(p.onChange).not.toHaveBeenCalled();
  expect(action === 'Undo' ? p.onUndo : p.onRedo).toHaveBeenCalledOnce();
});

it('locates the whole upright corrected photograph with current edits and adds one contract gradient', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.adjustments.frame = { ...identityFrame(), rotation: 90, flip_horizontal: true, straighten: 15, crop: { x: .3, y: .2, width: .4, height: .5 } };
  p.adjustments.lens = { profile: 'p', distortion: true, vignetting: true, tca: true }; p.adjustments.exposure = 1.2;
  render(<LinearGradientDialog {...p} />);
  expect(screen.getByRole('dialog', { name: 'Local adjustments' })).toBeVisible();
  await screen.findByTestId('linear-gradient-preview');
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...p.adjustments, frame: identityFrame() }, expect.any(AbortSignal));
  expect(screen.getByText(/crop and rotation remain applied in Develop and export/i)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Add linear mask' }));
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ version: 1, items: [expect.objectContaining({ name: 'Linear mask 1', exposure: -1, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, enabled: true, inverted: false })] });
  expect(p.adjustments.local_masks?.items).toEqual([]);
});
