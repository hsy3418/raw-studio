import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FrameDialog, type FrameDialogProps } from './FrameDialog';
import { defaults, identityFrame, type Preview } from './types';
import { api } from './api';
import './test/dialog';

const rendered = (tag: string): Preview => ({ image: `data:image/jpeg;base64,${tag}`, width: 720, height: 480, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
// jsdom has no PointerEvent/capture; keep the real coordinate and pointer-id path.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
}
function surface() {
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const canvas = screen.getByRole('group', { name: 'Crop canvas' });
  canvas.setPointerCapture = vi.fn(); canvas.releasePointerCapture = vi.fn(); canvas.hasPointerCapture = () => true;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 720, bottom: 480, width: 720, height: 480, toJSON: () => ({}) });
  return canvas;
}
const props = (): FrameDialogProps => ({ image: { id: 'a', filename: 'a.jpg', width: 720, height: 480, is_raw: false, created_at: '', adjustments: defaults() }, adjustments: defaults(), disabled: false, canUndo: false, canRedo: false, onChange: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onClose: vi.fn() });

it('retains current lens corrections in the uncropped locating preview and resets only frame', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.adjustments.lens = { profile: 'p', distortion: true, vignetting: true, tca: true };
  p.adjustments.frame = { ...identityFrame(), rotation: 90, crop: { x: .2, y: .1, width: .5, height: .7 } };
  render(<FrameDialog {...p} />); await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...p.adjustments, frame: { ...p.adjustments.frame, crop: identityFrame().crop, aspect: 'free' } }, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Reset frame' }));
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith(identityFrame());
  expect(p.adjustments.lens).toEqual({ profile: 'p', distortion: true, vignetting: true, tca: true });
});

it('retains local masks and source endpoints through the Frame locating preview and reset', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.adjustments.local_masks = { version: 1, items: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Sky', kind: 'linear', enabled: true, inverted: false, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, exposure: -1 }] };
  p.adjustments.frame = { ...identityFrame(), rotation: 90, crop: { x: .2, y: .1, width: .5, height: .7 } };
  const original = structuredClone(p.adjustments.local_masks);
  render(<FrameDialog {...p} />); await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...p.adjustments, frame: { ...p.adjustments.frame, crop: identityFrame().crop, aspect: 'free' } }, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Reset frame' }));
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith(identityFrame());
  expect(p.adjustments.local_masks).toEqual(original);
});

it('retains current single-frame detail filters in the Frame locating preview', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.adjustments.detail = { luminance: 40, color: 60, sharpening: 80 };
  p.adjustments.frame = { ...identityFrame(), rotation: 90, crop: { x: .2, y: .1, width: .5, height: .7 } };
  render(<FrameDialog {...p} />); await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  expect(preview).toHaveBeenCalledExactlyOnceWith('a', { ...p.adjustments, frame: { ...p.adjustments.frame, crop: identityFrame().crop, aspect: 'free' } }, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Reset frame' }));
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith(identityFrame());
  expect(p.adjustments.detail).toEqual({ luminance: 40, color: 60, sharpening: 80 });
});

it.each([[50000, 1], [1, 50000]])('disables infeasible presets with a visible explanation on %s × %s', async (width, height) => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.image = { ...p.image, width, height };
  render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  for (const aspect of ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16']) expect(screen.getByRole('option', { name: aspect })).toBeDisabled();
  expect(screen.getByRole('option', { name: 'Free' })).toBeEnabled();
  expect(screen.getByRole('option', { name: 'Original' })).toBeEnabled();
  expect(screen.getByText(/unavailable aspect ratios cannot meet/i)).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Crop aspect ratio' })).toHaveAccessibleDescription(/0.1% minimum/i);
  expect(p.onChange).not.toHaveBeenCalled();
});

it('discloses Free fallback when a transform makes the current lock infeasible', async () => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.image = { ...p.image, width: 50000, height: 1 };
  p.adjustments.frame = { ...identityFrame(), aspect: 'original' };
  const mounted = render(<FrameDialog {...p} />);
  const angle = screen.getByRole('spinbutton', { name: 'Straighten angle' });
  fireEvent.change(angle, { target: { value: '45' } }); fireEvent.blur(angle);
  expect(p.onChange).toHaveBeenLastCalledWith({ ...identityFrame(), straighten: 45 });
  mounted.rerender(<FrameDialog {...p} adjustments={{ ...p.adjustments, frame: vi.mocked(p.onChange).mock.calls[0][0] }} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  expect(screen.getByRole('option', { name: 'Original' })).toBeDisabled();
  expect(screen.getByRole('option', { name: '1:1' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Crop aspect ratio' })).toHaveValue('free');
  expect(screen.getByText(/switches to Free if the lock no longer fits/i)).toBeVisible();
});

it.each(['nw', 'ne', 'sw', 'se'] as const)('preserves an API hint mismatch through %s keyboard and pointer resizing', async handle => {
  vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props();
  p.adjustments.frame = { ...identityFrame(), aspect: '1:1', crop: { x: handle.includes('w') ? 0 : .999, y: handle.includes('n') ? 0 : .999, width: .001, height: .001 } };
  render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface(); const corner = screen.getByTestId(`crop-handle-${handle}`);
  fireEvent.keyDown(corner, { key: 'ArrowLeft' });
  expect(p.onChange).toHaveBeenLastCalledWith(p.adjustments.frame);
  fireEvent.pointerDown(corner, { pointerId: 1, clientX: 360, clientY: 240, button: 0 });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 350, clientY: 240 });
  expect(p.onChange).toHaveBeenLastCalledWith(p.adjustments.frame);
  if (handle === 'se') {
    for (const dimension of ['width', 'height']) {
      const input = screen.getByRole('spinbutton', { name: `Crop ${dimension} (%)` });
      fireEvent.change(input, { target: { value: '50' } }); fireEvent.blur(input);
      expect(input).toHaveValue(.1);
      expect(p.onChange).toHaveBeenLastCalledWith(p.adjustments.frame);
    }
  }
});

it('resizes a local pointer draft and commits exactly once on release', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('crop-handle-se'), { pointerId: 1, clientX: 720, clientY: 480, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 540, clientY: 360 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(p.onChange).not.toHaveBeenCalled();
  expect(screen.getByTestId('crop-selection')).toHaveStyle({ width: '50%', height: '50%' });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ ...identityFrame(), crop: { x: 0, y: 0, width: .5, height: .5 } });
  fireEvent.lostPointerCapture(canvas, { pointerId: 1 });
  expect(p.onChange).toHaveBeenCalledOnce();
  preview.mockRestore();
});

it.each(['lostPointerCapture', 'pointerCancel'] as const)('cancels a pointer draft on %s without a later accidental commit', async event => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('crop-handle-se'), { pointerId: 1, clientX: 720, clientY: 480, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  fireEvent[event](canvas, { pointerId: 1 });
  expect(screen.getByTestId('crop-selection')).toHaveStyle({ width: '100%', height: '100%' });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(p.onChange).not.toHaveBeenCalled(); preview.mockRestore();
});

it('moves the selection with pointer and keyboard and exposes four keyboard resize corners', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); p.adjustments.frame = { ...identityFrame(), crop: { x: .25, y: .25, width: .5, height: .5 } };
  render(<FrameDialog {...p} />); await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface(); const selection = screen.getByTestId('crop-selection');
  fireEvent.pointerDown(selection, { pointerId: 1, clientX: 360, clientY: 240, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 540, clientY: 360 });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 540, clientY: 360 });
  expect(p.onChange).toHaveBeenLastCalledWith({ ...identityFrame(), crop: { x: .5, y: .5, width: .5, height: .5 } });
  fireEvent.keyDown(selection, { key: 'ArrowLeft' });
  expect(p.onChange).toHaveBeenLastCalledWith({ ...p.adjustments.frame, crop: { ...p.adjustments.frame!.crop, x: .24 } });
  for (const corner of ['northwest', 'northeast', 'southwest', 'southeast']) expect(screen.getByRole('button', { name: `Resize crop ${corner}` })).toHaveAttribute('tabindex', '0');
  fireEvent.keyDown(screen.getByRole('button', { name: 'Resize crop southeast' }), { key: 'ArrowLeft' });
  expect(p.onChange).toHaveBeenLastCalledWith({ ...p.adjustments.frame, crop: { ...p.adjustments.frame!.crop, width: .49 } });
  preview.mockRestore();
});

it('selects aspect constraints and resets crop explicitly for rotate/straighten but not flips', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); const mounted = render(<FrameDialog {...p} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Crop aspect ratio' }), { target: { value: '1:1' } });
  expect(p.onChange).toHaveBeenCalledWith(expect.objectContaining({ aspect: '1:1', crop: expect.objectContaining({ width: 2 / 3, height: 1 }) }));
  p.adjustments.frame = { ...identityFrame(), crop: { x: .25, y: .25, width: .5, height: .5 } }; mounted.rerender(<FrameDialog {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Flip horizontal' }));
  expect(p.onChange).toHaveBeenLastCalledWith({ ...p.adjustments.frame, flip_horizontal: true });
  fireEvent.click(screen.getByRole('button', { name: 'Flip vertical' }));
  expect(p.onChange).toHaveBeenLastCalledWith({ ...p.adjustments.frame, flip_vertical: true });
  fireEvent.click(screen.getByRole('button', { name: 'Rotate clockwise' }));
  expect(p.onChange).toHaveBeenLastCalledWith({ ...identityFrame(), rotation: 90 });
  fireEvent.click(screen.getByRole('button', { name: 'Rotate counterclockwise' }));
  expect(p.onChange).toHaveBeenLastCalledWith({ ...identityFrame(), rotation: 270 });
  const angle = screen.getByRole('spinbutton', { name: 'Straighten angle' });
  fireEvent.change(angle, { target: { value: '70' } }); fireEvent.blur(angle);
  expect(p.onChange).toHaveBeenLastCalledWith({ ...identityFrame(), straighten: 45 });
  expect(screen.getByText(/rotation or straighten resets the crop/i)).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'Crop guides' }), { target: { value: 'grid' } });
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  expect(screen.getByTestId('crop-selection')).toHaveAttribute('data-guides', 'grid');
  preview.mockRestore();
});

it('discards an active gesture if history changes the committed crop', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); const mounted = render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('crop-handle-se'), { pointerId: 1, clientX: 720, clientY: 480, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  mounted.rerender(<FrameDialog {...p} adjustments={{ ...defaults(), frame: { ...identityFrame(), crop: { x: .25, y: .25, width: .5, height: .5 } } }} />);
  expect(screen.getByTestId('crop-selection')).toHaveStyle({ left: '25%' });
  fireEvent.pointerUp(screen.getByRole('group', { name: 'Crop canvas' }), { pointerId: 1, clientX: 360, clientY: 240 });
  expect(p.onChange).not.toHaveBeenCalled(); preview.mockRestore();
});

it('shows the canonical bounded numeric value even when the requested edit is a no-op', () => {
  const preview = vi.spyOn(api, 'preview').mockImplementation(() => new Promise(() => {}));
  const p = props(); p.adjustments.frame = { ...identityFrame(), crop: { x: .5, y: 0, width: .5, height: 1 } };
  render(<FrameDialog {...p} />);
  const width = screen.getByRole('spinbutton', { name: 'Crop width (%)' });
  fireEvent.change(width, { target: { value: '100' } }); fireEvent.blur(width);
  expect(width).toHaveValue(50);
  preview.mockRestore();
});

it('preserves keyboard focus after a committed crop change', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); const mounted = render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const handle = screen.getByRole('button', { name: 'Resize crop southeast' }); handle.focus();
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  const frame = vi.mocked(p.onChange).mock.calls[0][0];
  mounted.rerender(<FrameDialog {...p} adjustments={{ ...defaults(), frame }} />);
  expect(screen.getByRole('button', { name: 'Resize crop southeast' })).toHaveFocus();
  preview.mockRestore();
});

it('uses the final release coordinates even if no intermediate move was delivered', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('crop-handle-se'), { pointerId: 1, clientX: 720, clientY: 480, button: 0 });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(p.onChange).toHaveBeenCalledExactlyOnceWith({ ...identityFrame(), crop: { x: 0, y: 0, width: .5, height: .5 } });
  preview.mockRestore();
});

it('locks all Frame controls and cancels the active drag when a job or Before locks the editor', async () => {
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(rendered('a'));
  const p = props(); const mounted = render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  const canvas = surface();
  fireEvent.pointerDown(screen.getByTestId('crop-handle-se'), { pointerId: 1, clientX: 720, clientY: 480, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  mounted.rerender(<FrameDialog {...p} disabled />);
  for (const input of [...screen.getAllByRole('spinbutton'), ...screen.getAllByRole('combobox')]) expect(input).toBeDisabled();
  for (const name of ['Rotate clockwise', 'Rotate counterclockwise', 'Flip horizontal', 'Flip vertical', 'Reset frame', 'Undo', 'Redo']) expect(screen.getByRole('button', { name })).toBeDisabled();
  expect(screen.queryByRole('group', { name: 'Crop canvas' })).not.toBeInTheDocument();
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 360, clientY: 240 });
  expect(p.onChange).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled(); preview.mockRestore();
});

it('accepts authoritative full-preview fields without confusing them with cropped export dimensions', async () => {
  const full: Preview = { ...rendered('a'), output_width: 720, output_height: 480 };
  const preview = vi.spyOn(api, 'preview').mockResolvedValue(full);
  const p = props(); p.adjustments.frame = { ...identityFrame(), crop: { x: .25, y: .25, width: .5, height: .5 } };
  render(<FrameDialog {...p} />);
  await screen.findByRole('img', { name: 'Uncropped frame preview of a.jpg' });
  expect(screen.getByLabelText('Framed dimensions')).toHaveTextContent('360 × 240');
  preview.mockRestore();
});

it('fetches uncropped transformed preview and rejects late selection/transform results', async () => {
  const requests: { resolve: (preview: Preview) => void }[] = [];
  const preview = vi.spyOn(api, 'preview').mockImplementation(() => new Promise(resolve => requests.push({ resolve })));
  const p = props(); p.adjustments = { ...defaults(), frame: { ...identityFrame(), rotation: 90, flip_horizontal: true, crop: { x: .25, y: .25, width: .5, height: .5 } } };
  const mounted = render(<FrameDialog {...p} />);
  expect(preview).toHaveBeenCalledOnce();
  expect(preview.mock.calls[0][1].frame).toEqual({ ...p.adjustments.frame, crop: identityFrame().crop });
  const next = { ...p, image: { ...p.image, id: 'b', filename: 'b.jpg' } };
  mounted.rerender(<FrameDialog {...next} />);
  expect(preview.mock.calls[0][2]?.aborted).toBe(true);
  await act(async () => requests[1].resolve(rendered('new')));
  expect(screen.getByRole('img', { name: 'Uncropped frame preview of b.jpg' })).toHaveAttribute('src', rendered('new').image);
  await act(async () => requests[0].resolve(rendered('old')));
  expect(screen.getByRole('img', { name: 'Uncropped frame preview of b.jpg' })).toHaveAttribute('src', rendered('new').image);
  mounted.rerender(<FrameDialog {...next} adjustments={{ ...next.adjustments, frame: { ...next.adjustments.frame!, crop: identityFrame().crop } }} />);
  expect(preview).toHaveBeenCalledTimes(2);
  mounted.unmount(); preview.mockRestore();
});
