import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LinearGradientCanvas, type LinearGradientCanvasProps } from './LinearGradientCanvas';
import { createLinearMask } from './local-masks';

function props(): LinearGradientCanvasProps {
  return { mask: createLinearMask([]), width: 200, height: 100, src: 'data:image/jpeg;base64,a', filename: 'a.jpg', identity: 'a:token', revision: 'r1', disabled: false, overlay: true, onChange: vi.fn() };
}
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number; readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.isPrimary = init.isPrimary ?? true; }
}
function surface() {
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const svg = screen.getByRole('region', { name: 'Linear gradient canvas' }) as unknown as SVGSVGElement;
  svg.setPointerCapture = vi.fn(); svg.releasePointerCapture = vi.fn(); svg.hasPointerCapture = () => true;
  // Real screen->source conversion: 2x scaling plus (20,30) letterboxing.
  svg.getScreenCTM = () => ({ inverse: () => ({ scale: 2, x: 20, y: 30 }) }) as unknown as DOMMatrix;
  svg.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform(this: { x: number; y: number }, m: { scale: number; x: number; y: number }) { return { x: (this.x - m.x) / m.scale, y: (this.y - m.y) / m.scale }; } }) as unknown as DOMPoint;
  return svg;
}

it.each(['start', 'end', 'translate'] as const)('stages an immutable %s gesture and commits once using release coordinates', handle => {
  const p = props(), before = structuredClone(p.mask); render(<LinearGradientCanvas {...p} />);
  const svg = surface(); const button = screen.getByTestId(`linear-gradient-${handle}`);
  const startY = handle === 'translate' ? 130 : p.mask![handle].y * 200 + 30;
  fireEvent.pointerDown(button, { clientX: 220, clientY: startY, pointerId: 1, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 260, clientY: 150, pointerId: 1 });
  expect(p.onChange).not.toHaveBeenCalled(); expect(p.mask).toEqual(before);
  fireEvent.pointerUp(svg, { clientX: 300, clientY: 150, pointerId: 1 });
  expect(p.onChange).toHaveBeenCalledOnce();
  const result = vi.mocked(p.onChange).mock.calls[0][0];
  if (handle === 'translate') { expect(result.start.x).toBeCloseTo(.7); expect(result.start.y).toBeCloseTo(.75); expect(result.end.y).toBeCloseTo(.45); }
  else expect(result[handle]).toEqual({ x: .7, y: .6 });
  expect(result.start).not.toBe(p.mask!.start); expect(result.end).not.toBe(p.mask!.end);
  fireEvent.lostPointerCapture(svg, { pointerId: 1 }); expect(p.onChange).toHaveBeenCalledOnce();
});

it.each(['start', 'end'] as const)('selects the nearest %s on a mobile panorama even when the translate hit circle paints over it', handle => {
  const p = props(); p.width = 3600; p.height = 1200;
  render(<LinearGradientCanvas {...p} />); const svg = surface();
  // A 300 CSS-pixel photo, letterboxed at (20, 30), with overlapping hit circles.
  svg.getScreenCTM = () => ({ inverse: () => ({ scale: 1 / 12, x: 20, y: 30 }) }) as unknown as DOMMatrix;
  const originY = 30 + p.mask![handle].y * 100;
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-translate').querySelector('circle')!, { clientX: 170, clientY: originY, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 185, clientY: originY });
  expect(p.onChange).not.toHaveBeenCalled();
  fireEvent.pointerUp(svg, { clientX: 200, clientY: originY });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ ...p.mask, [handle]: { x: .6, y: p.mask![handle].y } });
});

it('resolves diagonal overlaps using source pixels rather than normalized-coordinate distance', () => {
  const p = props(); p.width = 3600; p.height = 1200;
  p.mask = { ...p.mask!, start: { x: .5, y: .65 }, end: { x: .52, y: .35 } };
  render(<LinearGradientCanvas {...p} />); const svg = surface();
  svg.getScreenCTM = () => ({ inverse: () => ({ scale: 1 / 12, x: 20, y: 30 }) }) as unknown as DOMMatrix;
  // Source point (.42, .56) is nearest start in pixels, but midpoint in normalized units.
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-translate'), { clientX: 146, clientY: 86, button: 0 });
  fireEvent.pointerUp(svg, { clientX: 185, clientY: 95 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ ...p.mask, start: { x: .55, y: .65 } });
});

it.each(['start', 'end', 'translate'] as const)('focuses the resolved %s on pointer start without scrolling and keeps keyboard edits on that handle', handle => {
  const p = props(); const mounted = render(<LinearGradientCanvas {...p} />); const svg = surface();
  const button = screen.getByTestId(`linear-gradient-${handle}`);
  const focus = vi.spyOn(button, 'focus');
  const y = handle === 'translate' ? 130 : p.mask![handle].y * 200 + 30;
  // The painted target is intentionally not the chosen endpoint.
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-translate').querySelector('circle')!, { clientX: 220, clientY: y, button: 0 });
  expect(button).toHaveFocus(); expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  fireEvent.pointerUp(svg, { clientX: 260, clientY: y });
  expect(p.onChange).toHaveBeenCalledOnce();
  p.mask = vi.mocked(p.onChange).mock.lastCall![0];
  mounted.rerender(<LinearGradientCanvas {...p} revision="after-drag" />);
  expect(button).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
  expect(p.onChange).toHaveBeenCalledTimes(2);
  const result = vi.mocked(p.onChange).mock.lastCall![0];
  const endpoint = handle === 'translate' ? 'start' : handle;
  expect(result[endpoint].x).toBeCloseTo(p.mask[endpoint].x + .01);
  if (handle !== 'translate') expect(result[handle === 'start' ? 'end' : 'start']).toEqual(p.mask[handle === 'start' ? 'end' : 'start']);
});

it('freezes the actual SVG transform throughout the gesture, including letterboxing', () => {
  const p = props(); render(<LinearGradientCanvas {...p} />); const svg = surface();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 220, clientY: 160, button: 0 });
  svg.getScreenCTM = () => ({ inverse: () => ({ scale: 99, x: 999, y: 999 }) }) as unknown as DOMMatrix;
  fireEvent.pointerUp(svg, { clientX: 260, clientY: 180 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: { x: .6, y: .75 } }));
});

it.each(['pointerCancel', 'lostPointerCapture', 'Escape', 'disabled', 'identity', 'revision', 'mask', 'width', 'unmount'] as const)('cancels a draft on %s without a late commit', transition => {
  const p = props(); const mounted = render(<LinearGradientCanvas {...p} />); const svg = surface();
  fireEvent.pointerDown(screen.getByTestId('linear-gradient-start'), { clientX: 220, clientY: 160, pointerId: 1, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 300, clientY: 170, pointerId: 1 });
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '140');
  if (transition === 'Escape') fireEvent.keyDown(document, { key: 'Escape' });
  else if (transition === 'pointerCancel' || transition === 'lostPointerCapture') fireEvent[transition](svg, { pointerId: 1 });
  else if (transition === 'unmount') mounted.unmount();
  else mounted.rerender(<LinearGradientCanvas {...p} {...{ [transition]: transition === 'disabled' ? true : transition === 'mask' ? { ...p.mask!, start: { x: .2, y: .2 } } : transition === 'width' ? 400 : 'next' }} />);
  if (transition !== 'unmount') expect(screen.getByTestId('linear-gradient-axis')).not.toHaveAttribute('x1', '140');
  fireEvent.pointerUp(svg, { clientX: 300, clientY: 170, pointerId: 1 });
  expect(p.onChange).not.toHaveBeenCalled(); expect(svg.releasePointerCapture).toHaveBeenCalledWith(1);
});

it('does not commit unchanged clicks or accept a second pointer', () => {
  const p = props(); render(<LinearGradientCanvas {...p} />); const svg = surface(), handle = screen.getByTestId('linear-gradient-start');
  fireEvent.pointerDown(handle, { clientX: 225, clientY: 163, pointerId: 1, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 300, clientY: 170, pointerId: 2 });
  fireEvent.pointerUp(svg, { clientX: 300, clientY: 170, pointerId: 2 });
  fireEvent.pointerUp(svg, { clientX: 225, clientY: 163, pointerId: 1 });
  expect(p.onChange).not.toHaveBeenCalled();
});

it.each(['start', 'end', 'translate'] as const)('offers bounded keyboard %s movement and finer Shift steps', handle => {
  const p = props(); render(<LinearGradientCanvas {...p} />);
  const button = screen.getByTestId(`linear-gradient-${handle}`);
  fireEvent.keyDown(button, { key: 'ArrowRight' });
  expect(p.onChange).toHaveBeenCalledOnce();
  expect(vi.mocked(p.onChange).mock.calls[0][0][handle === 'translate' ? 'start' : handle].x).toBeCloseTo(.51);
  fireEvent.keyDown(button, { key: 'ArrowLeft', shiftKey: true });
  expect(vi.mocked(p.onChange).mock.calls[1][0][handle === 'translate' ? 'start' : handle].x).toBeCloseTo(.499);
});

it('keeps the manipulation surface and focus through a same-photo preview update', () => {
  const p = props(); const mounted = render(<LinearGradientCanvas {...p} />); const svg = surface();
  const handle = screen.getByTestId('linear-gradient-start'); handle.focus();
  fireEvent.pointerDown(handle, { clientX: 220, clientY: 160, button: 0 });
  mounted.rerender(<LinearGradientCanvas {...p} src="data:image/jpeg;base64,b" />);
  expect(screen.getByRole('region', { name: 'Linear gradient canvas' })).toBe(svg); expect(handle).toHaveFocus();
  fireEvent.pointerUp(svg, { clientX: 260, clientY: 180 }); expect(p.onChange).toHaveBeenCalledOnce();
});

it('reverses overlay weights and zero/full boundaries on invert and hides neutral overlays', () => {
  const p = props(); const mounted = render(<LinearGradientCanvas {...p} />);
  mounted.rerender(<LinearGradientCanvas {...p} mask={{ ...p.mask!, inverted: true }} />);
  const svg = screen.getByRole('region', { name: 'Linear gradient canvas' });
  const stops = svg.querySelectorAll('linearGradient stop'); expect(stops[0]).toHaveAttribute('stop-opacity', '0.45'); expect(stops[1]).toHaveAttribute('stop-opacity', '0');
  expect(svg.querySelectorAll('[data-boundary]')[0]).toHaveAttribute('data-boundary', 'full');
  expect(svg.querySelectorAll('[data-boundary]')[1]).toHaveAttribute('data-boundary', 'zero');
  for (const patch of [{ enabled: false }, { exposure: 0 }]) {
    mounted.rerender(<LinearGradientCanvas {...p} mask={{ ...p.mask!, ...patch }} />);
    expect(screen.queryByTestId('linear-gradient-overlay')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move gradient start' })).toBeInTheDocument();
  }
  mounted.rerender(<LinearGradientCanvas {...p} overlay={false} />);
  expect(screen.queryByTestId('linear-gradient-overlay')).not.toBeInTheDocument();
});

it('rejects unavailable screen transforms, failed capture, secondary pointers and disabled keyboard edits', () => {
  const p = props(); const mounted = render(<LinearGradientCanvas {...p} />); const svg = surface(), handle = screen.getByTestId('linear-gradient-start');
  for (const input of [{ button: 2 }, { isPrimary: false }]) {
    fireEvent.pointerDown(handle, { clientX: 220, clientY: 160, button: 0, ...input }); fireEvent.pointerUp(svg, { clientX: 300, clientY: 170 });
  }
  svg.setPointerCapture = () => { throw new Error('Detached'); };
  fireEvent.pointerDown(handle, { clientX: 220, clientY: 160, button: 0 }); fireEvent.pointerUp(svg, { clientX: 300, clientY: 170 });
  svg.getScreenCTM = () => null;
  fireEvent.pointerDown(handle, { clientX: 220, clientY: 160, button: 0 }); fireEvent.pointerUp(svg, { clientX: 300, clientY: 170 });
  mounted.rerender(<LinearGradientCanvas {...p} disabled />); fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(p.onChange).not.toHaveBeenCalled();
});

it('exposes a decoded HTML image for preview pixel inspection inside the canonical SVG transform', () => {
  const p = props(); render(<LinearGradientCanvas {...p} />);
  const picture = screen.getByTestId('linear-gradient-preview');
  expect(picture.tagName).toBe('IMG'); expect(picture).toHaveAttribute('src', p.src);
  expect(picture.closest('foreignObject')).toHaveAttribute('width', '200');
  expect(picture.closest('foreignObject')).toHaveAttribute('height', '100');
});

it('draws a source-metric weighted overlay, axis and perpendicular zero/full boundaries', () => {
  const p = props(); p.mask = { ...p.mask!, start: { x: .2, y: .2 }, end: { x: .8, y: .8 } };
  render(<LinearGradientCanvas {...p} />);
  const svg = screen.getByRole('region', { name: 'Linear gradient canvas' });
  expect(svg).toHaveAttribute('viewBox', '0 0 200 100');
  const gradient = svg.querySelector('linearGradient')!;
  expect(gradient).toHaveAttribute('gradientUnits', 'userSpaceOnUse');
  expect(gradient).toHaveAttribute('x1', '40'); expect(gradient).toHaveAttribute('x2', '160');
  expect(gradient).toHaveAttribute('y1', '20'); expect(gradient).toHaveAttribute('y2', '80');
  expect(gradient.querySelectorAll('stop')[0]).toHaveAttribute('stop-opacity', '0');
  expect(gradient.querySelectorAll('stop')[1]).toHaveAttribute('stop-opacity', '0.45');
  expect(screen.getByTestId('linear-gradient-axis')).toHaveAttribute('x1', '40');
  expect(svg.querySelectorAll('[data-boundary]')).toHaveLength(2);
  for (const name of ['Move gradient start', 'Move gradient end', 'Move gradient']) expect(screen.getByRole('button', { name })).toHaveAttribute('tabindex', '0');
});
