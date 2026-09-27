import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WhiteBalanceDialog, type WhiteBalanceDialogProps } from './WhiteBalanceDialog';
import { api } from './api';
import { defaults, type Preview, type WhiteBalanceSample } from './types';
import './test/dialog';

const rendered = (tag = 'a'): Preview => ({ image: `data:image/jpeg;base64,${tag}`, width: 720, height: 480, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
const result: WhiteBalanceSample = { white_balance_red: 1.5, white_balance_blue: 1.2, sample_rgb: [.2, .3, .25], sample_count: 81, basis: 'decoded-linear-srgb' };
const props = (): WhiteBalanceDialogProps => ({ image: { id: 'a', filename: 'a.jpg', width: 720, height: 480, is_raw: false, created_at: '', adjustments: defaults() }, adjustments: defaults(), disabled: false, onChange: vi.fn(), onClose: vi.fn() });
async function loaded() { const image = await screen.findByTestId('white-balance-preview'); fireEvent.load(image); return image; }
function bounds(image: HTMLElement) { vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 80, width: 600, height: 400, right: 700, bottom: 480 } as DOMRect); }

it('locates and samples the same lens-corrected frame without creative white balance or tone', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered());
  const sample = vi.spyOn(api, 'whiteBalance').mockResolvedValue(result);
  const p = props();
  p.adjustments = { ...defaults(), exposure: 2, temperature: 35, white_balance_red: 2, white_balance_blue: 3,
    lens: { profile: 'p', distortion: true, vignetting: true, tca: false }, frame: { ...defaults().frame!, rotation: 90, crop: { x: .1, y: .2, width: .5, height: .6 } } };
  render(<WhiteBalanceDialog {...p} />); await loaded();
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...defaults(), lens: p.adjustments.lens, frame: p.adjustments.frame }, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Sample neutral patch' }));
  await waitFor(() => expect(sample).toHaveBeenCalledExactlyOnceWith('a', { lens: p.adjustments.lens, frame: p.adjustments.frame, x: .5, y: .5 }, expect.any(AbortSignal)));
});

it.each(['original', 'hdr', 'focus', 'noise'] as const)('excludes detail filters from %s white-balance locating and sampling requests', async kind => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered());
  const sample = vi.spyOn(api, 'whiteBalance').mockResolvedValue(result);
  const p = props(); p.image.kind = kind;
  p.adjustments = { ...defaults(kind), exposure: 2, detail: { luminance: 80, color: 90, sharpening: 100 },
    lens: { profile: 'p', distortion: true, vignetting: true, tca: true }, frame: { ...defaults().frame!, rotation: 90 } };
  const mounted = render(<WhiteBalanceDialog {...p} />); await loaded();
  const base = { ...defaults(kind), frame: p.adjustments.frame, lens: p.adjustments.lens, detail: { luminance: 0, color: 0, sharpening: 0 } };
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', base, expect.any(AbortSignal));
  mounted.rerender(<WhiteBalanceDialog {...p} adjustments={{ ...p.adjustments, detail: { luminance: 1, color: 2, sharpening: 3 } }} />);
  expect(preview).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Sample neutral patch' }));
  await waitFor(() => expect(sample).toHaveBeenCalledExactlyOnceWith('a', { lens: p.adjustments.lens, frame: p.adjustments.frame, x: .5, y: .5 }, expect.any(AbortSignal)));
});

it.each(['original', 'hdr', 'focus', 'noise'] as const)('excludes %s local masks from neutral locating and sampling', async kind => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered());
  const sample = vi.spyOn(api, 'whiteBalance').mockResolvedValue(result);
  const p = props(); p.image.kind = kind;
  p.adjustments = { ...defaults(kind), local_masks: { version: 1, items: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Sky', kind: 'linear', enabled: true, inverted: false, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, exposure: -1 }] }, frame: { ...defaults().frame!, rotation: 90 } };
  render(<WhiteBalanceDialog {...p} />); await loaded();
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...defaults(kind), frame: p.adjustments.frame, lens: p.adjustments.lens }, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Sample neutral patch' }));
  await waitFor(() => expect(sample).toHaveBeenCalledExactlyOnceWith('a', { lens: p.adjustments.lens, frame: p.adjustments.frame, x: .5, y: .5 }, expect.any(AbortSignal)));
});

it('aborts a pending base preview immediately on Cancel even before parent unmount', async () => {
  const preview = vi.spyOn(api, 'preview').mockImplementation(() => new Promise(() => {}));
  const p = props(); render(<WhiteBalanceDialog {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(preview.mock.calls[0][2]?.aborted).toBe(true);
  expect(p.onClose).toHaveBeenCalledOnce();
});

it.each(['disabled', 'photo', 'lens'] as const)('cancels stale sampling and permits a fresh sample after a %s transition', async transition => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered());
  let resolve!: (value: WhiteBalanceSample) => void;
  const sample = vi.spyOn(api, 'whiteBalance').mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValue(result);
  const p = props(); const ui = render(<WhiteBalanceDialog {...p} />);
  await loaded();
  fireEvent.click(screen.getByRole('button', { name: 'Sample neutral patch' }));
  expect(sample).toHaveBeenCalledOnce();
  const changed = transition === 'photo' ? { ...p, image: { ...p.image, id: 'b', filename: 'b.jpg' } } : transition === 'lens' ? { ...p, adjustments: { ...p.adjustments, lens: { profile: 'p', distortion: true, vignetting: false, tca: false } } } : { ...p, disabled: true };
  ui.rerender(<WhiteBalanceDialog {...changed} />);
  expect(sample.mock.calls[0][2]?.aborted).toBe(true);
  await act(async () => resolve(result));
  expect(p.onChange).not.toHaveBeenCalled();
  if (transition === 'disabled') ui.rerender(<WhiteBalanceDialog {...p} />);
  else await loaded();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Sample neutral patch' })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'Sample neutral patch' }));
  await waitFor(() => expect(p.onChange).toHaveBeenCalledOnce());
});

it('maps actual fitted-image pointer bounds to framed coordinates and rejects margins', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered());
  const sample = vi.spyOn(api, 'whiteBalance').mockResolvedValue(result);
  const p = props(); p.adjustments.frame = { ...defaults().frame!, rotation: 90, flip_horizontal: true, straighten: 8, crop: { x: .2, y: .1, width: .5, height: .6 } };
  render(<WhiteBalanceDialog {...p} />);
  const image = await screen.findByTestId('white-balance-preview'); bounds(image);
  fireEvent.click(image, { clientX: 250, clientY: 380 }); expect(sample).not.toHaveBeenCalled();
  fireEvent.load(image);
  for (const [clientX, clientY] of [[99, 200], [700, 200], [200, 79], [200, 480]]) fireEvent.click(image, { clientX, clientY });
  fireEvent.click(image.parentElement!, { clientX: 50, clientY: 200 });
  expect(sample).not.toHaveBeenCalled();
  fireEvent.click(image, { clientX: 250, clientY: 380 });
  await waitFor(() => expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ white_balance_red: 1.5, white_balance_blue: 1.2 }));
  expect(sample).toHaveBeenCalledExactlyOnceWith('a', { frame: p.adjustments.frame, lens: p.adjustments.lens, x: .25, y: .75 }, expect.any(AbortSignal));
  expect(p.onClose).toHaveBeenCalledOnce();
});
