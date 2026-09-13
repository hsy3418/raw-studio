import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CurveEditor } from './CurveEditor';
import { defaults, type Point } from './types';

// jsdom lacks SVG geometry and PointerEvent; real transformed geometry/capture
// are independently exercised by curve-pointer.spec.js in Chromium.
beforeEach(() => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    isPrimary: boolean;
    constructor(type: string, options: PointerEventInit = {}) {
      super(type, options); this.pointerId = options.pointerId ?? 1; this.isPrimary = options.isPrimary ?? true;
    }
  });
});
afterEach(() => vi.unstubAllGlobals());
function pointerGraph() {
  const svg = screen.getByRole('img', { name: 'Master tone curve graph' });
  const captured = new Set<number>();
  Object.assign(svg, {
    getScreenCTM: () => ({ inverse: () => ({}) }),
    createSVGPoint: () => ({ x: 0, y: 0, matrixTransform() { return this; } }),
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
  });
  return svg;
}
function pointer(x: number, y: number, extra: PointerEventInit = {}) {
  return { clientX: x * 256, clientY: (1 - y) * 256, pointerId: 1, isPrimary: true, button: 0, ...extra };
}
function Harness({ initial = defaults().curve }: { initial?: Point[] }) {
  const [points, setPoints] = useState(initial);
  return <><CurveEditor points={points} disabled={false} onChange={setPoints} /><output data-testid="points">{JSON.stringify(points)}</output></>;
}
it('adds an editable master point, plots its value, and removes only interior points', async () => {
  const user = userEvent.setup(); render(<Harness />);
  const panel = screen.getByTestId('curve-editor');
  expect(within(panel).getByText('Master tone curve')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Add point' }));
  expect(screen.getByLabelText('Point 2 input')).toHaveValue(0.5);
  const output = screen.getByLabelText('Point 2 output');
  fireEvent.change(output, { target: { value: '0.8' } }); fireEvent.blur(output);
  expect(screen.getByTestId('points')).toHaveTextContent('"x":0.5,"y":0.8');
  expect(screen.getByRole('img', { name: 'Master tone curve graph' }).querySelector('polyline')).toHaveAttribute('points', '0,256 128,51.19999999999999 256,0');
  expect(screen.getByLabelText('Point 1 input')).toBeDisabled();
  expect(screen.getByLabelText('Point 3 input')).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Remove point 2' }));
  expect(screen.getByTestId('points')).toHaveTextContent(JSON.stringify(defaults().curve));
});
it('keeps points finite, bounded, and in strictly increasing input order', () => {
  render(<Harness initial={[{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]} />);
  const input = screen.getByLabelText('Point 2 input');
  fireEvent.change(input, { target: { value: '2' } }); fireEvent.blur(input);
  const output = screen.getByLabelText('Point 2 output');
  fireEvent.change(output, { target: { value: '' } }); fireEvent.blur(output);
  const points = JSON.parse(screen.getByTestId('points').textContent!);
  expect(points[1].x).toBeLessThan(1); expect(points[1].x).toBeGreaterThan(0);
  expect(points[1].y).toBe(0.5); expect(output).toHaveValue(0.5);
});
it('rejects graph additions outside the plot, at duplicate inputs, and beyond sixteen points', () => {
  const onChange = vi.fn();
  const points = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }];
  const { rerender } = render(<CurveEditor points={points} disabled={false} onChange={onChange} />);
  const svg = pointerGraph();
  for (const [x, y] of [[0.5, 0.8], [0.3, 1.01], [0.3, -0.01], [0, 0.7], [1, 0.7], [0.000001, 0.7]]) {
    fireEvent.pointerDown(svg, pointer(x, y)); fireEvent.pointerUp(svg, pointer(x, y));
  }
  expect(onChange).not.toHaveBeenCalled();
  const full = Array.from({ length: 16 }, (_, i) => ({ x: i / 15, y: i / 15 }));
  rerender(<CurveEditor points={full} disabled={false} onChange={onChange} />);
  fireEvent.pointerDown(svg, pointer(0.5, 0.8)); fireEvent.pointerUp(svg, pointer(0.5, 0.8));
  expect(onChange).not.toHaveBeenCalled();
  // Existing handles still work at the point limit.
  fireEvent.pointerDown(svg.querySelectorAll('circle')[7], pointer(full[7].x, full[7].y));
  fireEvent.pointerMove(svg, pointer(full[7].x, 0.8)); fireEvent.pointerUp(svg, pointer(full[7].x, 0.8));
  expect(onChange).toHaveBeenCalledOnce(); expect(onChange.mock.calls[0][0]).toHaveLength(16);
});
it.each(['disabled', 'replacement', 'unmount'] as const)('cancels an in-flight draft and releases capture on %s', (reason) => {
  const onChange = vi.fn(), points = defaults().curve;
  const { rerender, unmount } = render(<CurveEditor points={points} disabled={false} onChange={onChange} />);
  const svg = pointerGraph();
  fireEvent.pointerDown(svg, pointer(0.5, 0.6)); fireEvent.pointerMove(svg, pointer(0.6, 0.8));
  expect(svg.querySelectorAll('circle')).toHaveLength(3);
  if (reason === 'unmount') unmount();
  else rerender(<CurveEditor points={reason === 'replacement' ? [...points] : points} disabled={reason === 'disabled'} onChange={onChange} />);
  expect((svg as unknown as SVGSVGElement).hasPointerCapture(1)).toBe(false);
  fireEvent.pointerUp(svg, pointer(0.6, 0.8));
  expect(onChange).not.toHaveBeenCalled();
  if (reason !== 'unmount') expect(svg.querySelectorAll('circle')).toHaveLength(2);
});
it('commits once at final release coordinates, but not for a click on an unchanged handle', () => {
  const onChange = vi.fn(), points = defaults().curve;
  render(<CurveEditor points={points} disabled={false} onChange={onChange} />);
  const svg = pointerGraph();
  fireEvent.pointerDown(svg.querySelector('circle')!, pointer(0, 0));
  fireEvent.pointerUp(svg, pointer(0, 0));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.pointerDown(svg, pointer(0.5, 0.6));
  fireEvent.pointerMove(svg, pointer(0.6, 0.7));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.pointerUp(svg, pointer(0.7, 0.8)); fireEvent.lostPointerCapture(svg, pointer(0.7, 0.8));
  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange.mock.calls[0][0][1]).toEqual({ x: 0.7, y: 0.8 });
});
it.each(['pointerCancel', 'lostPointerCapture'] as const)('discards the draft on %s and allows another gesture', (event) => {
  render(<Harness />); const svg = pointerGraph();
  fireEvent.pointerDown(svg, pointer(0.5, 0.6)); fireEvent.pointerMove(svg, pointer(0.6, 0.8));
  fireEvent[event](svg, pointer(0.6, 0.8)); fireEvent.pointerUp(svg, pointer(0.6, 0.8));
  expect(svg.querySelectorAll('circle')).toHaveLength(2);
  expect(screen.getByTestId('points')).toHaveTextContent(JSON.stringify(defaults().curve));
  fireEvent.pointerDown(svg, pointer(0.3, 0.7)); fireEvent.pointerUp(svg, pointer(0.3, 0.7));
  expect(svg.querySelectorAll('circle')).toHaveLength(3);
});
it('ignores disabled, nonprimary and unrelated pointer events', () => {
  const onChange = vi.fn(), points = defaults().curve;
  const { rerender } = render(<CurveEditor points={points} disabled={true} onChange={onChange} />);
  const svg = pointerGraph();
  fireEvent.pointerDown(svg, pointer(0.4, 0.6)); fireEvent.pointerUp(svg, pointer(0.4, 0.6));
  expect(onChange).not.toHaveBeenCalled();
  rerender(<CurveEditor points={points} disabled={false} onChange={onChange} />);
  for (const extra of [{ button: 2 }, { button: 1 }, { isPrimary: false }]) {
    fireEvent.pointerDown(svg, pointer(0.4, 0.6, extra)); fireEvent.pointerUp(svg, pointer(0.4, 0.6, extra));
  }
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.pointerDown(svg, pointer(0.4, 0.6));
  fireEvent.pointerMove(svg, pointer(0.8, 0.9, { pointerId: 2 }));
  fireEvent.pointerUp(svg, pointer(0.8, 0.9, { pointerId: 2 }));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.pointerUp(svg, pointer(0.4, 0.6));
  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange.mock.calls[0][0][1]).toEqual({ x: 0.4, y: 0.6 });
});
it.each(['missing', 'singular', 'nonfinite', 'capture-failed'] as const)('ignores unavailable pointer geometry/capture: %s', (failure) => {
  const onChange = vi.fn(); render(<CurveEditor points={defaults().curve} disabled={false} onChange={onChange} />);
  const svg = pointerGraph();
  if (failure === 'missing') Object.assign(svg, { getScreenCTM: () => null });
  if (failure === 'singular') Object.assign(svg, { getScreenCTM: () => ({ inverse: () => { throw new DOMException('Singular matrix'); } }) });
  if (failure === 'nonfinite') Object.assign(svg, { createSVGPoint: () => ({ matrixTransform: () => ({ x: NaN, y: Infinity }) }) });
  if (failure === 'capture-failed') Object.assign(svg, { setPointerCapture: () => { throw new DOMException('Pointer no longer active'); } });
  fireEvent.pointerDown(svg, pointer(0.5, 0.6)); fireEvent.pointerUp(svg, pointer(0.5, 0.6));
  expect(onChange).not.toHaveBeenCalled(); expect(svg.querySelectorAll('circle')).toHaveLength(2);
});
it('preserves a tightly spaced restored input while dragging its output', () => {
  const initial = [{ x: 0, y: 0 }, { x: 0.5, y: 0.4 }, { x: 0.500001, y: 0.5 }, { x: 0.500002, y: 0.6 }, { x: 1, y: 1 }];
  render(<Harness initial={initial} />);
  const svg = pointerGraph();
  fireEvent.pointerDown(svg.querySelectorAll('circle')[2], pointer(initial[2].x, initial[2].y));
  fireEvent.pointerMove(svg, pointer(initial[2].x, 0.8));
  expect(svg.querySelectorAll('circle')[2]).toHaveAttribute('cx', String(initial[2].x * 256));
  fireEvent.pointerUp(svg, pointer(initial[2].x, 0.8));
  const points: Point[] = JSON.parse(screen.getByTestId('points').textContent!);
  expect(points).toEqual(initial.map((point, index) => index === 2 ? { ...point, y: 0.8 } : point));
  expect(points.every((point, index) => index === 0 || point.x > points[index - 1].x)).toBe(true);
});
it('clamps a drag between neighbors and to output bounds, keeping endpoint inputs fixed', () => {
  const initial = [{ x: 0, y: 0 }, { x: 0.3, y: 0.4 }, { x: 0.7, y: 0.8 }, { x: 1, y: 1 }];
  render(<Harness initial={initial} />);
  const svg = pointerGraph();
  fireEvent.pointerDown(svg.querySelectorAll('circle')[1], pointer(0.3, 0.4));
  fireEvent.pointerMove(svg, pointer(2, 2));
  fireEvent.pointerUp(svg, pointer(2, 2));
  let points = JSON.parse(screen.getByTestId('points').textContent!);
  expect(points[1].x).toBeCloseTo(0.69999, 5); expect(points[1].y).toBe(1);
  fireEvent.pointerDown(svg.querySelectorAll('circle')[1], pointer(points[1].x, 1));
  fireEvent.pointerMove(svg, pointer(-1, -1)); fireEvent.pointerUp(svg, pointer(-1, -1));
  points = JSON.parse(screen.getByTestId('points').textContent!);
  expect(points[1].x).toBeCloseTo(0.00001, 5); expect(points[1].y).toBe(0);
  for (const [index, x, y] of [[0, 0, 0], [3, 1, 1]]) {
    fireEvent.pointerDown(svg.querySelectorAll('circle')[index], pointer(x, y));
    fireEvent.pointerMove(svg, pointer(0.5, 0.6)); fireEvent.pointerUp(svg, pointer(0.5, 0.6));
    points = JSON.parse(screen.getByTestId('points').textContent!);
    expect(points[index].x).toBe(x); expect(points[index].y).toBeCloseTo(0.6);
  }
});
