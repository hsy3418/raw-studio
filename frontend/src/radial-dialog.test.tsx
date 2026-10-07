import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LinearGradientDialog, type LinearGradientDialogProps } from './LinearGradientDialog';
import { api } from './api';
import { defaults, type Preview } from './types';
import { createLinearMask, createRadialMask } from './local-masks';
import './test/dialog';
afterEach(() => vi.useRealTimers());
const rendered: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 200, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
function props(): LinearGradientDialogProps {
  return { image: { id: 'a', record_token: 'token-a', filename: 'a.jpg', width: 200, height: 100, is_raw: false, created_at: '', adjustments: defaults() }, adjustments: { ...defaults(), local_masks: { version: 1, items: [createRadialMask([])] } }, disabled: false, canUndo: true, canRedo: true, onChange: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onClose: vi.fn() };
}
it.each(['linear', 'radial'] as const)('uses consistent %s mask names without changing wire kinds or saved names', async kind => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered);
  const p = props(); p.adjustments.local_masks = { version: 1, items: [] };
  const mounted = render(<LinearGradientDialog {...p} />);
  const title = kind === 'linear' ? 'Linear mask' : 'Radial mask';
  fireEvent.click(screen.getByRole('button', { name: `Add ${kind} mask` }));
  const next = vi.mocked(p.onChange).mock.lastCall![0];
  expect(next.items[0]).toMatchObject({ kind, name: `${title} 1` });
  p.adjustments.local_masks = next; mounted.rerender(<LinearGradientDialog {...p} />);
  const preview = await screen.findByTestId('linear-gradient-preview'); fireEvent.load(preview);
  expect(screen.getByRole('region', { name: `${title} canvas` })).toBeInTheDocument();
  expect(screen.getByRole('spinbutton', { name: `${title} start X (%)` })).toBeInTheDocument();
  expect(screen.getByRole('spinbutton', { name: `${title} center X (%)` })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: `Move ${kind} mask` })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: `Add ${kind} mask` }));
  expect(vi.mocked(p.onChange).mock.lastCall![0].items[1]).toMatchObject({ kind, name: `${title} 2` });
  const legacy = { ...next.items[0], name: kind === 'linear' ? 'Gradient 1' : 'Radial 1' };
  p.adjustments.local_masks = { version: 1, items: [legacy] }; mounted.rerender(<LinearGradientDialog {...p} />);
  expect(screen.getByRole('textbox', { name: 'Mask name' })).toHaveValue(legacy.name);
});

it.each(['linear', 'radial'] as const)('explains %s inversion inline while placement help stays collapsed', async kind => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered);
  const p = props(); p.adjustments.local_masks = { version: 1, items: [kind === 'linear' ? createLinearMask([]) : createRadialMask([])] };
  render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  const help = screen.getByText('Mask placement help').closest('details')!;
  expect(help).not.toHaveAttribute('open');
  const text = kind === 'linear' ? 'Swaps the full-effect and zero-effect ends.' : 'Applies the effect outside the ellipse instead of inside.';
  expect(screen.getByText(text)).toBeVisible();
  expect(help.contains(screen.getByText(text))).toBe(false);
  expect(screen.getByRole('checkbox', { name: 'Invert mask' })).toHaveAccessibleDescription(text);
});

it('explains radial feather inline and associates it with the numeric control', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered);
  render(<LinearGradientDialog {...props()} />); await screen.findByTestId('linear-gradient-preview');
  const text = 'Softens the edge inward: 0% is hard; 100% fades from the center.';
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByText(text).closest('details')).toBeNull();
  expect(screen.getByRole('spinbutton', { name: 'Radial mask feather (%)' })).toHaveAccessibleDescription(text);
});

it('uses source-sized ellipse overlay, staged feather and shared one-patch history', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered); const p = props(); const mounted = render(<LinearGradientDialog {...p} />);
  const preview = await screen.findByTestId('linear-gradient-preview'); fireEvent.load(preview);
  const surface = screen.getByRole('region', { name: 'Radial mask canvas' });
  expect(surface).toHaveAttribute('aria-disabled','false');
  expect(surface.querySelector('radialGradient')).toHaveAttribute('gradientTransform','translate(100 50) scale(50 25)');
  expect(surface.querySelector('radialGradient stop')).toHaveAttribute('offset','0.5');
  const field = screen.getByRole('spinbutton', { name: 'Radial mask feather (%)' });
  fireEvent.change(field, { target: { value: '80' } }); expect(p.onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' }); fireEvent.blur(field); expect(p.onChange).toHaveBeenCalledOnce();
  p.adjustments = { ...p.adjustments, local_masks: vi.mocked(p.onChange).mock.lastCall![0] }; mounted.rerender(<LinearGradientDialog {...p} />);
  expect(p.adjustments.local_masks!.items[0]).toMatchObject({ feather: .8 });
  const handle = screen.getByRole('button', { name: 'Resize radial mask top-left' }); fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
  expect(p.onChange).toHaveBeenCalledTimes(2); expect((vi.mocked(p.onChange).mock.lastCall![0].items[0] as import('./types').GradientMask).start.x).toBeCloseTo(.251);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show mask overlay' })); expect(screen.queryByTestId('linear-gradient-overlay')).not.toBeInTheDocument();
  expect(p.onChange).toHaveBeenCalledTimes(2);
});
it.each(['disable', 'history', 'identity', 'escape'] as const)('discards radial feather drafts on %s', async transition => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered); const p = props(); const mounted = render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  const field = screen.getByRole('spinbutton', { name: 'Radial mask feather (%)' }); fireEvent.change(field, { target: { value: '90' } });
  if (transition === 'disable') mounted.rerender(<LinearGradientDialog {...p} disabled />);
  else if (transition === 'history') mounted.rerender(<LinearGradientDialog {...p} adjustments={{ ...p.adjustments, exposure: 1 }} />);
  else if (transition === 'identity') mounted.rerender(<LinearGradientDialog {...p} image={{ ...p.image, record_token: 'replaced' }} />);
  else fireEvent.keyDown(field, { key: 'Escape' });
  fireEvent.blur(field); expect(p.onChange).not.toHaveBeenCalled(); expect(field).toHaveValue(50);
});
it('rounds numeric display only and never changes saved precision on untouched blur', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered); const p = props();
  (p.adjustments.local_masks!.items[0] as import('./types').GradientMask).start.x = .33333333333333;
  render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  const field = screen.getByRole('spinbutton', { name: 'Radial mask start X (%)' });
  expect(field).toHaveValue(33.333); fireEvent.blur(field); expect(p.onChange).not.toHaveBeenCalled();
  expect((p.adjustments.local_masks!.items[0] as import('./types').GradientMask).start.x).toBe(.33333333333333);
});
it('shares the eight-mask limit across types and keeps invalid feather/bounds unsaved', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered); const p = props(); p.adjustments.local_masks!.items.push(...Array.from({ length: 7 }, () => createLinearMask([])));
  render(<LinearGradientDialog {...p} />); await screen.findByTestId('linear-gradient-preview');
  expect(screen.getByRole('button', { name: 'Add radial mask' })).toBeDisabled(); expect(screen.getByRole('button', { name: 'Add linear mask' })).toBeDisabled();
  for (const [label,value] of [['Radial mask feather (%)','101'], ['Radial mask start X (%)','90']]) {
    const field=screen.getByRole('spinbutton',{name:label}); fireEvent.change(field,{target:{value}}); fireEvent.blur(field);
    expect(p.onChange).not.toHaveBeenCalled(); expect(screen.getByRole('alert')).toBeVisible();
  }
});
it('coalesces radial keyboard edits and rejects old decode events after disable/re-enable', async () => {
  vi.useFakeTimers(); const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered); const p = props(); const mounted=render(<LinearGradientDialog {...p} />);
  await act(async()=>{}); const old=screen.getByTestId('linear-gradient-preview'); fireEvent.load(old);
  for(let i=0;i<5;i++) {
    fireEvent.keyDown(screen.getByRole('button',{name:'Move radial mask'}),{key:'ArrowRight'});
    p.adjustments={...p.adjustments,local_masks:vi.mocked(p.onChange).mock.lastCall![0]}; mounted.rerender(<LinearGradientDialog {...p}/>);
  }
  expect(preview).toHaveBeenCalledOnce();
  await act(async()=>vi.advanceTimersByTime(250)); expect(preview).toHaveBeenCalledTimes(2);
  let resolve!: (value: Preview) => void; preview.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  mounted.rerender(<LinearGradientDialog {...p} disabled/>); mounted.rerender(<LinearGradientDialog {...p}/>);
  fireEvent.load(old); fireEvent.error(old); expect(screen.getByRole('region',{name:'Radial mask canvas'})).toHaveAttribute('aria-disabled','true');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async()=>resolve(rendered)); expect(screen.getByRole('region',{name:'Radial mask canvas'})).toHaveAttribute('aria-disabled','true');
  fireEvent.load(screen.getByTestId('linear-gradient-preview')); expect(screen.getByRole('region',{name:'Radial mask canvas'})).toHaveAttribute('aria-disabled','false');
});
