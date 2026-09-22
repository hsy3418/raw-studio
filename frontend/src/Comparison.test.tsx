import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Comparison } from './Comparison';
import type { ComparisonItem } from './comparison-types';
import { api } from './api';
import { comparisonPlan } from './comparison-geometry';
import { defaults, type DetailRegion, type Preview } from './types';

const items = (): readonly [ComparisonItem, ComparisonItem] => [
  { image: { id: 'a', filename: 'left.CR2', width: 6000, height: 4000, is_raw: true, kind: 'original', created_at: '1', adjustments: defaults() }, adjustments: { ...defaults(), exposure: 1 }, editState: 'unsaved' },
  { image: { id: 'b', filename: 'right.hdr', width: 3000, height: 5000, is_raw: false, kind: 'hdr', created_at: '2', adjustments: defaults('hdr') }, adjustments: { ...defaults('hdr'), exposure: 2 }, editState: 'saved' },
];
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 1200, height: 800,
  histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
const pane = (side: 'Left' | 'Right') => within(screen.getByRole('region', { name: `${side} photograph` }));
const tick = async (ms = 600) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(api, 'preview').mockResolvedValue(preview);
  vi.spyOn(api, 'detail').mockImplementation(async (id, body): Promise<DetailRegion> => ({
    image: 'data:image/png;base64,YQ==', x: body.x, y: body.y, width: body.width, height: body.height,
    source_width: id === 'a' ? 6000 : 3000, source_height: id === 'a' ? 4000 : 5000,
    output_width: id === 'a' ? 6000 : 3000, output_height: id === 'a' ? 4000 : 5000,
    representation: body.before ? 'before' : 'edited',
  }));
  for (const key of ['clientWidth', 'clientHeight'] as const) Object.defineProperty(HTMLDivElement.prototype, key, { configurable: true, get() { return key === 'clientWidth' ? 512 : 384; } });
});
afterEach(() => {
  vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals();
  for (const key of ['clientWidth', 'clientHeight'] as const) Object.defineProperty(HTMLDivElement.prototype, key, { configurable: true, get() { return 0; } });
});

it('relink adopts the active pane visible anchor after its crop clamps, without feeding back before the explicit relink', async () => {
  const snapshots = items();
  snapshots[1].adjustments.frame = { ...defaults().frame!, crop: { x: .1, y: .1, width: .3, height: .4 } };
  vi.mocked(api.detail).mockImplementation(async (id, body) => ({ image: 'data:image/png;base64,YQ==',
    x: body.x, y: body.y, width: body.width, height: body.height,
    output_width: id === 'a' ? 6000 : 900, output_height: id === 'a' ? 4000 : 2000,
    source_width: id === 'a' ? 6000 : 3000, source_height: id === 'a' ? 4000 : 5000,
    representation: body.before ? 'before' : 'edited' }));
  render(<Comparison items={snapshots} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  expect(pane('Left').getByTestId('comparison-detail')).toHaveAttribute('data-x', '2744');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Link pan and zoom' }));
  fireEvent.focus(pane('Right').getByTestId('comparison-viewport'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Link pan and zoom' })); await tick();
  expect(pane('Left').getByTestId('comparison-detail')).toHaveAttribute('data-x', '1632');
});

it('maps different crop/rotation output geometry without clamp feedback or redundant requests after settling', async () => {
  const snapshots = items();
  snapshots[1].adjustments.frame = { ...defaults().frame!, rotation: 90, flip_horizontal: true, straighten: 3,
    crop: { x: .1, y: .1, width: .3, height: .4 } };
  vi.mocked(api.detail).mockImplementation(async (id, body) => {
    const item = snapshots.find(item => item.image.id === id)!;
    const plan = comparisonPlan(item.image, body.adjustments, body.before, { x: .5, y: .5 }, 1, { width: 512, height: 384 });
    return { image: 'data:image/png;base64,YQ==', x: body.x, y: body.y, width: body.width, height: body.height,
      output_width: plan.outputWidth, output_height: plan.outputHeight, source_width: item.image.width, source_height: item.image.height,
      representation: body.before ? 'before' : 'edited' };
  });
  render(<Comparison items={snapshots} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  fireEvent.keyDown(pane('Left').getByTestId('comparison-viewport'), { key: 'ArrowRight' }); await tick();
  expect(pane('Left').getByTestId('comparison-detail')).toHaveAttribute('data-x', '2808');
  expect(pane('Right').getByTestId('comparison-detail')).toHaveAttribute('data-output-width', String(comparisonPlan(snapshots[1].image, snapshots[1].adjustments, false, { x: .5, y: .5 }, 1, { width: 512, height: 384 }).outputWidth));
  const count = vi.mocked(api.detail).mock.calls.length;
  await tick(5000); expect(api.detail).toHaveBeenCalledTimes(count);
  expect(pane('Left').getByTestId('comparison-detail')).toHaveAttribute('data-x', '2808');
});

it('validates each returned PNG decode even when returning to the exact same detail request key', async () => {
  render(<Comparison items={items()} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  const image = pane('Left').getByTestId('comparison-detail');
  Object.defineProperty(image, 'naturalWidth', { value: 512 }); Object.defineProperty(image, 'naturalHeight', { value: 384 });
  fireEvent.load(image); expect(image).toBeVisible();
  fireEvent.click(pane('Left').getByRole('button', { name: 'Fit' })); await tick();
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  expect(pane('Left').getByTestId('comparison-detail')).not.toBeVisible();
});

it('invalidates the active pointer gesture when Before changes, so a captured stale drag cannot move the new representation', async () => {
  class Pointer extends MouseEvent { pointerId = 1; isPrimary = true; }
  vi.stubGlobal('PointerEvent', Pointer);
  render(<Comparison items={items()} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  const viewport = pane('Left').getByTestId('comparison-viewport');
  fireEvent.pointerDown(viewport, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.click(pane('Left').getByRole('button', { name: 'Before' })); await tick();
  const count = vi.mocked(api.detail).mock.calls.length;
  fireEvent.pointerMove(viewport, { clientX: 50, clientY: 50 }); await tick();
  expect(api.detail).toHaveBeenCalledTimes(count);
});

it('offers independent preview/detail retries, rejects decoded dimension lies, and never displays stale snapshot pixels', async () => {
  vi.mocked(api.preview).mockRejectedValueOnce(new Error('Preview failed'));
  const snapshots = items();
  const { rerender } = render(<Comparison items={snapshots} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  await tick();
  expect(pane('Left').getByRole('alert')).toHaveTextContent('Preview failed');
  expect(pane('Right').getByTestId('comparison-preview')).toBeInTheDocument();
  fireEvent.click(pane('Left').getByRole('button', { name: 'Retry preview' })); await tick();
  expect(pane('Left').getByTestId('comparison-preview')).toBeInTheDocument();
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  const image = pane('Left').getByTestId('comparison-detail');
  Object.defineProperty(image, 'naturalWidth', { value: 128 });
  Object.defineProperty(image, 'naturalHeight', { value: 96 });
  fireEvent.load(image);
  expect(pane('Left').queryByTestId('comparison-detail')).not.toBeInTheDocument();
  expect(pane('Left').getByRole('alert')).toHaveTextContent(/dimensions/i);
  fireEvent.click(pane('Left').getByRole('button', { name: 'Retry detail' })); await tick();
  const next = pane('Left').getByTestId('comparison-detail');
  Object.defineProperty(next, 'naturalWidth', { value: 512 });
  Object.defineProperty(next, 'naturalHeight', { value: 384 });
  fireEvent.load(next);
  expect(next).toBeVisible();
  const changed = structuredClone(snapshots); changed[0].adjustments.curve[0].y = .3;
  rerender(<Comparison items={changed} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  expect(screen.queryAllByTestId('comparison-detail')).toHaveLength(0);
  expect(screen.queryAllByTestId('comparison-preview')).toHaveLength(0);
  await tick();
  expect(vi.mocked(api.preview).mock.calls.filter(call => call[0] === 'a').at(-1)![1].curve[0].y).toBe(.3);
});

it('swaps per-photo Before/view state, edits the actual displayed ID and preserves comparison after failed activation', async () => {
  const edit = vi.fn().mockResolvedValue(false);
  const snapshots = items(); const original = structuredClone(snapshots);
  render(<Comparison items={snapshots} onClose={vi.fn()} onEdit={edit} disabled={false} />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Link pan and zoom' }));
  fireEvent.click(pane('Left').getByRole('button', { name: 'Before' }));
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  fireEvent.click(screen.getByRole('button', { name: 'Swap sides' }));
  expect(pane('Left').getByText('right.hdr')).toBeInTheDocument();
  expect(pane('Right').getByRole('button', { name: 'Before' })).toHaveAttribute('aria-pressed', 'true');
  expect(pane('Right').getByRole('button', { name: '100%' })).toHaveAttribute('aria-pressed', 'true');
  await tick();
  expect(pane('Right').getByTestId('comparison-detail')).toHaveAttribute('alt', 'Before full-resolution detail of left.CR2');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit left' })); });
  expect(edit).toHaveBeenCalledWith('b');
  expect(screen.getByRole('alert')).toHaveTextContent(/could not open/i);
  expect(screen.getByRole('region', { name: 'Photo comparison' })).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit right' })); });
  expect(edit).toHaveBeenLastCalledWith('a');
  expect(snapshots).toEqual(original);
});

it('aborts/clears both panes on disabled and exit, resumes explicitly after disabled, and guards Escape from typing/modal/modifiers', async () => {
  let finish!: (value: Preview) => void;
  vi.mocked(api.preview).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const close = vi.fn(); const snapshots = items();
  const { rerender, unmount } = render(<Comparison items={snapshots} onClose={close} onEdit={vi.fn()} disabled={false} />);
  await tick(180);
  const signal = vi.mocked(api.preview).mock.calls[0][2]!;
  rerender(<Comparison items={snapshots} onClose={close} onEdit={vi.fn()} disabled />);
  expect(signal.aborted).toBe(true);
  expect(pane('Left').getByRole('button', { name: '100%' })).toBeDisabled();
  await act(async () => finish(preview)); await tick();
  expect(api.preview).toHaveBeenCalledOnce();
  expect(screen.queryAllByTestId('comparison-preview')).toHaveLength(0);
  rerender(<Comparison items={snapshots} onClose={close} onEdit={vi.fn()} disabled={false} />); await tick();
  expect(screen.getAllByTestId('comparison-preview')).toHaveLength(2);
  const input = document.createElement('input'); document.body.append(input);
  fireEvent.keyDown(input, { key: 'Escape' }); input.remove();
  const modal = document.createElement('div'); modal.setAttribute('role', 'dialog'); document.body.append(modal);
  fireEvent.keyDown(document, { key: 'Escape' }); modal.remove();
  fireEvent.keyDown(document, { key: 'Escape', ctrlKey: true }); expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' }); expect(close).toHaveBeenCalledOnce();
  expect(screen.queryAllByTestId('comparison-preview')).toHaveLength(0);
  unmount();
});

it('links normalized source keyboard pans across aspect ratios, isolates unlinked views and relinks to the active side', async () => {
  render(<Comparison items={items()} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' })); await tick();
  const left = pane('Left').getByTestId('comparison-viewport');
  fireEvent.keyDown(left, { key: 'ArrowRight' }); await tick();
  const calls = vi.mocked(api.detail).mock.calls;
  expect(calls.at(-2)![1].x).toBe(2808); // +64 on 6000-wide source
  expect(calls.at(-1)![1].x).toBe(1276); // +32 on 3000-wide source
  fireEvent.click(screen.getByRole('checkbox', { name: 'Link pan and zoom' }));
  fireEvent.keyDown(left, { key: 'ArrowRight' }); await tick();
  expect(calls.at(-1)![0]).toBe('a');
  expect(calls).toHaveLength(5);
  fireEvent.click(pane('Right').getByRole('button', { name: 'Zoom in' })); await tick();
  expect(pane('Left').getByLabelText('Detail zoom')).toHaveTextContent('100%');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Link pan and zoom' })); await tick();
  expect(pane('Left').getByLabelText('Detail zoom')).toHaveTextContent('200%');
  expect(calls.at(-1)![0]).toBe('a');
  expect(calls.at(-1)![1].x).toBe(2936); // adopts right's .510666... anchor, not left's .521333...
});

it('supports fractional pointer dragging at 400% and ignores typing, modifier and nested-control arrow keys', async () => {
  class Pointer extends MouseEvent { pointerId = 1; isPrimary = true; }
  vi.stubGlobal('PointerEvent', Pointer);
  render(<Comparison items={items()} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' }));
  for (let n = 0; n < 3; n++) fireEvent.click(pane('Left').getByRole('button', { name: 'Zoom in' }));
  await tick();
  const viewport = pane('Left').getByTestId('comparison-viewport');
  fireEvent.pointerDown(viewport, { button: 0, clientX: 100, clientY: 100 });
  expect(viewport).toHaveFocus();
  for (let x = 99; x >= 92; x--) fireEvent.pointerMove(viewport, { clientX: x, clientY: 100 });
  fireEvent.pointerUp(viewport); await tick();
  expect(vi.mocked(api.detail).mock.calls.at(-2)![1].x).toBe(2938);
  const count = vi.mocked(api.detail).mock.calls.length;
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) fireEvent.keyDown(viewport, { key: 'ArrowRight', [modifier]: true });
  const input = document.createElement('input'); viewport.append(input); fireEvent.keyDown(input, { key: 'ArrowRight' }); input.remove();
  const editable = document.createElement('span'); editable.contentEditable = 'true'; viewport.append(editable); fireEvent.keyDown(editable, { key: 'ArrowRight' }); editable.remove();
  await tick(); expect(api.detail).toHaveBeenCalledTimes(count);
});

it('links Fit/100% modes and true output-pixel magnification, never stretches the reduced preview as detail', async () => {
  render(<Comparison items={items()} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  await tick();
  fireEvent.click(pane('Left').getByRole('button', { name: '100%' }));
  expect(screen.queryAllByTestId('comparison-preview')).toHaveLength(0);
  await tick();
  expect(api.detail).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.detail).mock.calls[0][1]).toMatchObject({ x: 2744, y: 1808, width: 512, height: 384 });
  expect(vi.mocked(api.detail).mock.calls[1][1]).toMatchObject({ x: 1244, y: 2308, width: 512, height: 384 });
  expect(pane('Left').getByTestId('comparison-detail')).toHaveStyle({ width: '512px', height: '384px' });
  expect(pane('Right').getByTestId('comparison-detail')).toHaveAttribute('alt', 'Edited full-resolution detail of right.hdr');
  expect(pane('Left').getByTestId('comparison-detail')).toHaveAttribute('data-output-width', '6000');
  for (let z = 2; z <= 4; z++) {
    fireEvent.click(pane('Left').getByRole('button', { name: 'Zoom in' }));
    expect(pane('Left').queryByTestId('comparison-detail')).not.toBeInTheDocument();
    await tick();
    expect(pane('Right').getByLabelText('Detail zoom')).toHaveTextContent(`${z * 100}%`);
    expect(vi.mocked(api.detail).mock.calls.at(-1)![1].width).toBe(Math.ceil(512 / z));
  }
  expect(pane('Left').getByRole('button', { name: 'Zoom in' })).toBeDisabled();
  fireEvent.click(pane('Right').getByRole('button', { name: 'Fit' }));
  await tick();
  expect(screen.queryAllByTestId('comparison-detail')).toHaveLength(0);
  expect(screen.getAllByTestId('comparison-preview')).toHaveLength(2);
});

it('presents two named read-only snapshot panes, bounded reduced previews and independent Before defaults without mutating edits', async () => {
  const snapshots = items(); const original = structuredClone(snapshots);
  render(<Comparison items={snapshots} onClose={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  expect(screen.getByRole('region', { name: 'Photo comparison' })).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Link pan and zoom' })).toBeChecked();
  expect(pane('Left').getByText('left.CR2')).toBeInTheDocument();
  expect(pane('Left').getByText('Original')).toBeInTheDocument();
  expect(pane('Left').getByText('Current edits (unsaved)')).toBeInTheDocument();
  expect(pane('Right').getByText('Derived · HDR')).toBeInTheDocument();
  expect(pane('Right').getByText('Saved edits')).toBeInTheDocument();
  await tick();
  expect(api.preview).toHaveBeenCalledTimes(2);
  expect(pane('Left').getByTestId('comparison-preview')).toHaveAttribute('alt', 'Edited reduced preview of left.CR2');
  expect(pane('Right').getByText('Fit · Reduced preview')).toBeInTheDocument();
  fireEvent.click(pane('Right').getByRole('button', { name: 'Before' }));
  expect(pane('Right').queryByTestId('comparison-preview')).not.toBeInTheDocument();
  expect(pane('Left').getByTestId('comparison-preview')).toBeInTheDocument();
  await tick();
  expect(vi.mocked(api.preview).mock.calls.at(-1)!.slice(0, 2)).toEqual(['b', defaults('hdr')]);
  expect(snapshots).toEqual(original);
  expect(api.detail).not.toHaveBeenCalled();
});
