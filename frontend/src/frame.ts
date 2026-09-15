import { identityFrame, type Crop, type Frame } from './types';

const MIN = .001;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export type CropHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se';

/** Pixel aspect expressed in normalized safe-canvas coordinates. */
export function normalizedAspect(frame: Frame, width: number, height: number): number | undefined {
  if (frame.aspect === 'free') return undefined;
  const { safeWidth, safeHeight } = frameDimensions(width, height, frame);
  const [a, b] = frame.aspect === 'original' ? (frame.rotation % 180 ? [height, width] : [width, height]) : frame.aspect.split(':').map(Number);
  return (a / b) / (safeWidth / safeHeight);
}

/** A lock must admit both normalized minimum dimensions on the safe canvas. */
export function canFitAspect(frame: Frame, sourceWidth: number, sourceHeight: number): boolean {
  const ratio = normalizedAspect(frame, sourceWidth, sourceHeight);
  return ratio === undefined || (Number.isFinite(ratio) && ratio >= MIN && ratio <= 1 / MIN);
}

export function fitAspect(frame: Frame, sourceWidth: number, sourceHeight: number): Frame {
  if (!canFitAspect(frame, sourceWidth, sourceHeight)) return { ...frame, aspect: 'free' };
  const ratio = normalizedAspect(frame, sourceWidth, sourceHeight);
  if (ratio === undefined) return frame;
  const width = Math.min(1, ratio); const height = Math.min(1, 1 / ratio);
  return { ...frame, crop: { x: (1 - width) / 2, y: (1 - height) / 2, width, height } };
}

/** Return no size when the fixed anchor cannot accommodate the lock. */
function lockedSize(requestedWidth: number, ratio: number, maxWidth: number, maxHeight: number): Pick<Crop, 'width' | 'height'> | undefined {
  const minWidth = Math.max(MIN, MIN * ratio);
  const upperWidth = Math.min(maxWidth, maxHeight * ratio);
  if (!Number.isFinite(ratio) || ratio <= 0 || maxWidth < MIN || maxHeight < MIN || minWidth > upperWidth) return undefined;
  const width = clamp(requestedWidth, minWidth, upperWidth);
  // Multiplication followed by division can round .001 down one ulp. The
  // backend minimum is strict; only normalized edge sums allow epsilon.
  return { width, height: clamp(width / ratio, MIN, maxHeight) };
}

/** Corner resizing keeps the opposite corner fixed; movement preserves size. */
export function resizeCrop(crop: Crop, handle: CropHandle, dx: number, dy: number, ratio?: number): Crop {
  if (handle === 'move') return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) };
  const west = handle.includes('w'); const north = handle.includes('n');
  const anchorX = west ? crop.x + crop.width : crop.x;
  const anchorY = north ? crop.y + crop.height : crop.y;
  const maxWidth = Math.min(1, west ? anchorX : 1 - anchorX);
  const maxHeight = Math.min(1, north ? anchorY : 1 - anchorY);
  if (maxWidth < MIN || maxHeight < MIN) return crop;
  let width = crop.width + (west ? -dx : dx);
  let height = crop.height + (north ? -dy : dy);
  if (ratio !== undefined) {
    const size = lockedSize(Math.abs(dx) >= Math.abs(dy * ratio) ? width : height * ratio, ratio, maxWidth, maxHeight);
    if (!size) return crop;
    ({ width, height } = size);
  } else { width = clamp(width, MIN, maxWidth); height = clamp(height, MIN, maxHeight); }
  return { x: west ? anchorX - width : anchorX, y: north ? anchorY - height : anchorY, width, height };
}

export function editCrop(frame: Frame, key: keyof Crop, value: number, sourceWidth: number, sourceHeight: number): Frame {
  if (!Number.isFinite(value)) return frame;
  const crop = { ...frame.crop };
  const ratio = normalizedAspect(frame, sourceWidth, sourceHeight);
  if (key === 'x' || key === 'y') {
    const size = key === 'x' ? 'width' : 'height';
    crop[key] = clamp(value, 0, 1 - (ratio ? crop[size] : MIN));
    crop[size] = Math.min(crop[size], 1 - crop[key]);
  } else if (ratio !== undefined) {
    const size = lockedSize(key === 'width' ? value : value * ratio, ratio, 1 - crop.x, 1 - crop.y);
    if (!size) return frame;
    Object.assign(crop, size);
  } else {
    const max = 1 - crop[key === 'width' ? 'x' : 'y'];
    if (max < MIN) return frame;
    crop[key] = clamp(value, MIN, max);
  }
  return { ...frame, crop };
}

/** Matches the renderer's full-resolution safe canvas and integer edge contract. */
export function frameDimensions(width: number, height: number, frame: Frame = identityFrame()) {
  const [w, h] = frame.rotation % 180 ? [height, width] : [width, height];
  const angle = Math.abs(frame.straighten) * Math.PI / 180;
  const scale = Math.min(w / (w * Math.cos(angle) + h * Math.sin(angle)), h / (w * Math.sin(angle) + h * Math.cos(angle)));
  const safeWidth = Math.max(1, Math.floor(w * scale));
  const safeHeight = Math.max(1, Math.floor(h * scale));
  const { x, y, width: cw, height: ch } = frame.crop;
  const left = Math.max(0, Math.min(safeWidth - 1, Math.floor(x * safeWidth + 1e-9)));
  const top = Math.max(0, Math.min(safeHeight - 1, Math.floor(y * safeHeight + 1e-9)));
  const right = Math.max(left + 1, Math.min(safeWidth, Math.ceil((x + cw) * safeWidth - 1e-9)));
  const bottom = Math.max(top + 1, Math.min(safeHeight, Math.ceil((y + ch) * safeHeight - 1e-9)));
  return { width: right - left, height: bottom - top, safeWidth, safeHeight };
}
