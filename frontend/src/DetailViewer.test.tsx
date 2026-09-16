import { useLayoutEffect } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PhotoViewer } from './PhotoViewer';
import type { InspectionSource } from './DetailViewer';
import { defaults, identityFrame, type Adjustments, type DetailRegion, type ImageRecord, type Preview } from './types';

const photo = (patch: Partial<ImageRecord> = {}): ImageRecord => ({
  id: 'a', filename: 'a.CR2', width: 5760, height: 3840, is_raw: true,
  created_at: '2026-01-01T00:00:00Z', adjustments: defaults(), ...patch,
});
const preview: Preview = {
  image: 'data:image/jpeg;base64,YQ==', width: 1280, height: 853,
  histogram: { red: [], green: [], blue: [], luminance: [] } as never,
  clipping: { shadows: 0, highlights: 0 },
};
const region = (patch: Partial<DetailRegion> = {}): DetailRegion => ({
  image: 'data:image/png;base64,QQ==', x: 0, y: 0, width: 512, height: 384,
  output_width: 5760, output_height: 3840, source_width: 5760, source_height: 3840,
  representation: 'edited', ...patch,
});

/** jsdom reports zero layout; give the inspection viewport a real CSS size. */
function sizeViewport(width = 512, height = 384) {
  for (const key of ['clientWidth', 'clientHeight'] as const) {
    Object.defineProperty(HTMLDivElement.prototype, key, {
      configurable: true, get() { return key === 'clientWidth' ? width : height; },
    });
  }
}
afterEach(() => {
  for (const key of ['clientWidth', 'clientHeight'] as const) {
    Object.defineProperty(HTMLDivElement.prototype, key, { configurable: true, get() { return 0; } });
  }
  vi.useRealTimers();
});

function view(overrides: { detail?: ReturnType<typeof vi.fn<InspectionSource['fetchDetail']>>; adjustments?: Adjustments; before?: boolean; image?: ImageRecord } = {}) {
  const detail = overrides.detail ?? vi.fn<InspectionSource['fetchDetail']>(async () => region());
  const utilities = render(<PhotoViewer preview={preview} alt="Edited preview of a.CR2" inspection={{
    image: overrides.image ?? photo(), adjustments: overrides.adjustments ?? { ...defaults(), frame: identityFrame() },
    before: overrides.before ?? false, disabled: false, fetchDetail: detail,
  }} />);
  return { detail, ...utilities };
}

it('enters inspection at 100% and requests the visible output rectangle centred on the image', async () => {
  sizeViewport(512, 384);
  const { detail } = view();
  expect(screen.queryByTestId('detail-viewport')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  expect(screen.getByRole('button', { name: '100%' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(detail).toHaveBeenCalledOnce());
  // 5760x3840 centred: a 512x384 CSS viewport shows output pixels 2624..3136.
  expect(detail.mock.calls[0][1]).toMatchObject({ x: 2624, y: 1728, width: 512, height: 384, before: false });
  const image = await screen.findByTestId('detail-region');
  expect(image).toHaveAttribute('data-x', '0');
  expect(image).toHaveAttribute('data-output-width', '5760');
  expect(image).toHaveAttribute('data-output-height', '3840');
  expect(image).toHaveAttribute('alt', 'Edited full-resolution detail of a.CR2');
  expect(screen.getByLabelText('Detail zoom')).toHaveTextContent('100%');
});

it('pans with a pointer drag and requests the shifted output rectangle only once', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  const detail = vi.fn<InspectionSource['fetchDetail']>(async () => region());
  view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(detail).toHaveBeenCalledOnce();
  // jsdom has no PointerEvent; browser specs exercise the real gesture.
  class Pointer extends MouseEvent { pointerId: number; isPrimary: boolean; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.isPrimary = init.isPrimary ?? true; } }
  vi.stubGlobal('PointerEvent', Pointer);
  const viewport = screen.getByTestId('detail-viewport');
  viewport.setPointerCapture = vi.fn(); viewport.releasePointerCapture = vi.fn(); viewport.hasPointerCapture = () => true;
  fireEvent.pointerDown(viewport, { pointerId: 1, clientX: 300, clientY: 200, button: 0, isPrimary: true });
  for (const step of [1, 2, 3, 4]) fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 300 - step * 25, clientY: 200 - step * 10 });
  fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 200, clientY: 160 });
  await vi.advanceTimersByTimeAsync(500);
  // One coalesced follow-up request: dragging left/up by 100/40 CSS pixels at
  // 100% moves the centre 100/40 output pixels right/down.
  expect(detail).toHaveBeenCalledTimes(2);
  expect(detail.mock.calls[1][1]).toMatchObject({ x: 2724, y: 1768, width: 512, height: 384 });
});

it('focuses the viewport on pointer-down so mouse interaction can continue with arrow keys', async () => {
  vi.useFakeTimers(); sizeViewport();
  const { detail } = view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  // Start with focus elsewhere, as after using a toolbar control.
  screen.getByRole('button', { name: 'Zoom in' }).focus();
  class Pointer extends MouseEvent { pointerId = 1; isPrimary = true; }
  vi.stubGlobal('PointerEvent', Pointer);
  const viewport = screen.getByTestId('detail-viewport');
  fireEvent.pointerDown(viewport, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerUp(viewport, { button: 0 });
  expect(viewport).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
  await vi.advanceTimersByTimeAsync(500);
  expect(detail.mock.calls.at(-1)![1]).toMatchObject({ x: 2688, y: 1728 });
});

it('pans with keyboard arrows on the focusable viewport', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  const detail = vi.fn<InspectionSource['fetchDetail']>(async () => region());
  view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  const viewport = screen.getByTestId('detail-viewport');
  expect(viewport).toHaveAttribute('tabindex', '0');
  viewport.focus();
  expect(viewport).toHaveFocus();
  fireEvent.keyDown(viewport, { key: 'ArrowRight' });
  await vi.advanceTimersByTimeAsync(500);
  expect(detail.mock.calls[1][1]).toMatchObject({ x: 2688, y: 1728 });
});

it('keeps the inspected location anchored when zooming instead of recentring', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  const detail = vi.fn<InspectionSource['fetchDetail']>(async () => region());
  view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  const viewport = screen.getByTestId('detail-viewport');
  viewport.focus();
  for (let i = 0; i < 8; i++) fireEvent.keyDown(viewport, { key: 'ArrowRight' });
  await vi.advanceTimersByTimeAsync(500);
  const panned = detail.mock.calls.at(-1)![1] as { x: number; y: number; width: number; height: number };
  const anchor = { x: panned.x + panned.width / 2, y: panned.y + panned.height / 2 };
  // The anchor must have actually moved off the image centre, or this proves nothing.
  expect(anchor.x).toBeGreaterThan(5760 / 2 + 100);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByLabelText('Detail zoom')).toHaveTextContent('200%');
  const zoomed = detail.mock.calls.at(-1)![1] as { x: number; y: number; width: number; height: number };
  // Half the output pixels at 2x, still centred on the same anchor.
  expect(zoomed.width).toBe(256);
  expect(zoomed.height).toBe(192);
  expect(Math.abs(zoomed.x + zoomed.width / 2 - anchor.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(zoomed.y + zoomed.height / 2 - anchor.y)).toBeLessThanOrEqual(1);
});

it('accumulates sub-output-pixel pointer movement at 400% instead of dropping each event', async () => {
  vi.useFakeTimers(); sizeViewport();
  const { detail } = view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await vi.advanceTimersByTimeAsync(500);
  const initial = detail.mock.calls.at(-1)![1];
  class Pointer extends MouseEvent { pointerId: number; isPrimary: boolean; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.isPrimary = init.isPrimary ?? true; } }
  vi.stubGlobal('PointerEvent', Pointer);
  const viewport = screen.getByTestId('detail-viewport');
  fireEvent.pointerDown(viewport, { pointerId: 1, button: 0, isPrimary: true, clientX: 100, clientY: 100 });
  for (let x = 99; x >= 60; x--) fireEvent.pointerMove(viewport, { pointerId: 1, clientX: x, clientY: 100 });
  fireEvent.pointerUp(viewport, { pointerId: 1 });
  await vi.advanceTimersByTimeAsync(500);
  expect(detail.mock.calls.at(-1)![1].x - initial.x).toBe(10);
});

it('pans back immediately from an edge and zooms around the actually visible centre', async () => {
  vi.useFakeTimers(); sizeViewport();
  const { detail } = view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  const viewport = screen.getByTestId('detail-viewport');
  for (let i = 0; i < 100; i++) fireEvent.keyDown(viewport, { key: 'ArrowRight' });
  await vi.advanceTimersByTimeAsync(500);
  expect(detail.mock.calls.at(-1)![1].x).toBe(5248);
  fireEvent.keyDown(viewport, { key: 'ArrowLeft' });
  await vi.advanceTimersByTimeAsync(500);
  expect(detail.mock.calls.at(-1)![1].x).toBe(5184);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await vi.advanceTimersByTimeAsync(500);
  const zoomed = detail.mock.calls.at(-1)![1];
  expect(zoomed.x + zoomed.width / 2).toBe(5440);
});

it('keeps one fetch slot across a quick Fit and inspection re-entry', async () => {
  vi.useFakeTimers(); sizeViewport();
  let release!: (value: DetailRegion) => void;
  const detail = vi.fn().mockImplementationOnce(() => new Promise<DetailRegion>(resolve => { release = resolve; }))
    .mockResolvedValue(region());
  view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  fireEvent.click(screen.getByRole('button', { name: 'Fit image' }));
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(detail).toHaveBeenCalledOnce();
  release(region()); await vi.advanceTimersByTimeAsync(500);
  expect(detail).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('detail-region')).toBeVisible();
});

it('chooses the double-clicked Fit pixel as the source anchor instead of the image centre', async () => {
  vi.useFakeTimers(); sizeViewport();
  const { detail } = view();
  const image = screen.getByTestId('photo-preview');
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 512, height: 384 } as DOMRect);
  fireEvent.doubleClick(image, { clientX: 394, clientY: 116 });
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByTestId('detail-viewport')).toBeVisible();
  expect(detail.mock.calls[0][1]).toMatchObject({ x: 4064, y: 768 });
});

it('retains the inspected source location across Fit and re-entry at 100%', async () => {
  vi.useFakeTimers(); sizeViewport();
  const { detail } = view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  fireEvent.keyDown(screen.getByTestId('detail-viewport'), { key: 'ArrowRight' });
  await vi.advanceTimersByTimeAsync(500);
  const panned = detail.mock.calls.at(-1)![1];
  fireEvent.click(screen.getByRole('button', { name: 'Fit image' }));
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(detail.mock.calls.at(-1)![1]).toMatchObject({ x: panned.x, y: panned.y });
});

it('labels CSS and device pixel semantics without claiming source-to-panel identity', async () => {
  sizeViewport(512, 384);
  vi.stubGlobal('devicePixelRatio', 2);
  view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  const semantics = await screen.findByText(/device px per CSS px/);
  expect(semantics).toHaveTextContent('1 output px = 1 CSS px · 2 device px per CSS px');
  expect(document.body.textContent).not.toContain('1:1');
});

it('leaves inspection for Fit without keeping the detail region on screen', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByTestId('detail-region')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Fit image' }));
  expect(screen.queryByTestId('detail-region')).not.toBeInTheDocument();
  expect(screen.queryByTestId('detail-viewport')).not.toBeInTheDocument();
  expect(screen.getByTestId('photo-preview')).toBeVisible();
  expect(screen.getByRole('button', { name: '100%' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByLabelText('Preview zoom')).toHaveTextContent('Fit');
});

it('shows an honest loading state and never presents the preview as loaded detail', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  let release: ((value: DetailRegion) => void) | null = null;
  const detail = vi.fn(() => new Promise<DetailRegion>(resolve => { release = resolve; }));
  view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByText('Loading full-resolution detail…')).toBeVisible();
  expect(screen.queryByTestId('detail-region')).not.toBeInTheDocument();
  // The reduced preview must never masquerade as full-resolution detail.
  expect(screen.queryByTestId('photo-preview')).not.toBeInTheDocument();
  release!(region());
  await vi.advanceTimersByTimeAsync(100);
  expect(screen.getByTestId('detail-region')).toHaveAttribute('src', 'data:image/png;base64,QQ==');
  expect(screen.queryByText('Loading full-resolution detail…')).not.toBeInTheDocument();
});

it('offers Retry detail after a failure and recovers on retry', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  const detail = vi.fn().mockRejectedValueOnce(new Error('Detail renderer unavailable')).mockResolvedValue(region());
  view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByRole('alert')).toHaveTextContent('Detail renderer unavailable');
  expect(screen.queryByTestId('detail-region')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry detail' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByTestId('detail-region')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('disables entering inspection while a conflicting job or load is running', () => {
  sizeViewport(512, 384);
  render(<PhotoViewer preview={preview} alt="Edited preview of a.CR2" inspection={{
    image: photo(), adjustments: defaults(), before: false, disabled: true, fetchDetail: vi.fn(),
  }} />);
  expect(screen.getByRole('button', { name: '100%' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Fit image' })).toBeEnabled();
});

it.each(['disabled', 'photo'] as const)('leaves inspection immediately on %s changes and ignores the old response', async reason => {
  vi.useFakeTimers(); sizeViewport();
  let release!: (value: DetailRegion) => void;
  const detail = vi.fn((_id: string, _body: unknown, _signal?: AbortSignal) => new Promise<DetailRegion>(resolve => { release = resolve; }));
  const { rerender } = view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  const signal = detail.mock.calls[0][2];
  rerender(<PhotoViewer preview={preview} alt="Current preview" inspection={{
    image: reason === 'photo' ? photo({ id: 'b', filename: 'b.CR2' }) : photo(),
    adjustments: defaults(), before: false, disabled: reason === 'disabled', fetchDetail: detail,
  }} />);
  expect(screen.queryByTestId('detail-viewport')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Preview zoom')).toHaveTextContent('Fit');
  expect(signal?.aborted).toBe(true);
  release(region()); await vi.advanceTimersByTimeAsync(1000);
  expect(screen.queryByTestId('detail-region')).not.toBeInTheDocument();
  expect(detail).toHaveBeenCalledOnce();
});

it('does not paint the previous adjustment revision while waiting for effects', async () => {
  vi.useFakeTimers(); sizeViewport();
  const seen: boolean[] = [];
  const detail = vi.fn<InspectionSource['fetchDetail']>(async () => region());
  function Probe({ exposure }: { exposure: number }) {
    useLayoutEffect(() => { seen.push(!!document.querySelector('[data-testid="detail-region"]')); }, [exposure]);
    return <PhotoViewer preview={preview} alt="Preview" inspection={{ image: photo(), adjustments: { ...defaults(), exposure }, before: false, disabled: false, fetchDetail: detail }} />;
  }
  const { rerender } = render(<Probe exposure={0} />);
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByTestId('detail-region')).toBeVisible();
  rerender(<Probe exposure={1} />);
  expect(seen.at(-1)).toBe(false);
});

it('maps the visible clamped crop centre back to Before, not an offscreen remembered point', async () => {
  vi.useFakeTimers(); sizeViewport();
  const { detail, rerender } = view();
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  const adjustments = { ...defaults(), frame: { ...identityFrame(), crop: { x: 0, y: 0, width: 0.2, height: 1 } } };
  rerender(<PhotoViewer preview={preview} alt="Crop" inspection={{ image: photo(), adjustments, before: false, disabled: false, fetchDetail: detail }} />);
  await vi.advanceTimersByTimeAsync(500);
  const cropped = detail.mock.calls.at(-1)![1];
  rerender(<PhotoViewer preview={preview} alt="Before" inspection={{ image: photo(), adjustments, before: true, disabled: false, fetchDetail: detail }} />);
  await vi.advanceTimersByTimeAsync(500);
  const before = detail.mock.calls.at(-1)![1];
  expect(before.x + before.width / 2).toBe(cropped.x + cropped.width / 2);
  expect(before.y + before.height / 2).toBe(cropped.y + cropped.height / 2);
});

it('maps the inspected centre through a frame change and drops the old region immediately', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  const detail = vi.fn<InspectionSource['fetchDetail']>(async (_id, body) => region({ representation: body.before ? 'before' : 'edited' }));
  const { rerender } = view({ detail });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect(screen.getByTestId('detail-region')).toBeVisible();
  const cropped = { ...defaults(), frame: { ...identityFrame(), crop: { x: .25, y: .25, width: .5, height: .5 } } };
  rerender(<PhotoViewer preview={preview} alt="Edited preview of a.CR2" inspection={{
    image: photo(), adjustments: cropped, before: false, disabled: false, fetchDetail: detail,
  }} />);
  // The superseded region must not linger as this crop's detail.
  expect(screen.queryByTestId('detail-region')).not.toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(500);
  const request = detail.mock.calls.at(-1)![1] as { x: number; y: number; width: number; height: number };
  // Output is now 2880x1920; the previously centred source point maps to its centre.
  expect(request.x + request.width / 2).toBeCloseTo(1440, 0);
  expect(request.y + request.height / 2).toBeCloseTo(960, 0);
});

it('requests default adjustments for Before and labels the region as Before', async () => {
  vi.useFakeTimers();
  sizeViewport(512, 384);
  const detail = vi.fn<InspectionSource['fetchDetail']>(async (_id, body) => region({ representation: body.before ? 'before' : 'edited' }));
  const edited = { ...defaults(), exposure: 2 };
  const { rerender } = view({ detail, adjustments: edited });
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  await vi.advanceTimersByTimeAsync(500);
  expect((detail.mock.calls[0][1] as { adjustments: Adjustments }).adjustments.exposure).toBe(2);
  rerender(<PhotoViewer preview={preview} alt="Before preview of a.CR2" inspection={{
    image: photo(), adjustments: edited, before: true, disabled: false, fetchDetail: detail,
  }} />);
  await vi.advanceTimersByTimeAsync(500);
  const last = detail.mock.calls.at(-1)![1] as { before: boolean; adjustments: Adjustments };
  expect(last.before).toBe(true);
  expect(last.adjustments).toEqual(defaults());
  expect(screen.getByTestId('detail-region')).toHaveAttribute('alt', 'Before full-resolution detail of a.CR2');
});
