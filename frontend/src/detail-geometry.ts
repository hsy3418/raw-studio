import { identityFrame, type Frame, type Point } from './types';
import { frameDimensions } from './frame';

/** Integer safe-canvas rectangle of the framed full-resolution output. */
export function frameRect(sourceWidth: number, sourceHeight: number, frame: Frame = identityFrame()) {
  const { width, height, safeWidth, safeHeight } = frameDimensions(sourceWidth, sourceHeight, frame);
  const { x, y } = frame.crop;
  const left = Math.max(0, Math.min(safeWidth - 1, Math.floor(x * safeWidth + 1e-9)));
  const top = Math.max(0, Math.min(safeHeight - 1, Math.floor(y * safeHeight + 1e-9)));
  const [canvasWidth, canvasHeight] = frame.rotation % 180 ? [sourceHeight, sourceWidth] : [sourceWidth, sourceHeight];
  return { left, top, outputWidth: width, outputHeight: height, safeWidth, safeHeight, canvasWidth, canvasHeight };
}

/**
 * Map a full-resolution framed OUTPUT pixel-edge coordinate back to the upright
 * decoded source pixel-edge coordinate, inverting the renderer's sampling map:
 * quarter turn, rotated-axis flips, centered straighten, integer crop offset.
 */
export function outputToSource(point: Point, sourceWidth: number, sourceHeight: number, frame: Frame = identityFrame()): Point {
  const { left, top, safeWidth, safeHeight, canvasWidth, canvasHeight } = frameRect(sourceWidth, sourceHeight, frame);
  const angle = frame.straighten * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const dx = point.x + left - safeWidth / 2, dy = point.y + top - safeHeight / 2;
  let x = c * dx + s * dy + canvasWidth / 2;
  let y = -s * dx + c * dy + canvasHeight / 2;
  if (frame.flip_horizontal) x = canvasWidth - x;
  if (frame.flip_vertical) y = canvasHeight - y;
  if (frame.rotation === 90) return { x: y, y: sourceHeight - x };
  if (frame.rotation === 180) return { x: sourceWidth - x, y: sourceHeight - y };
  if (frame.rotation === 270) return { x: sourceWidth - y, y: x };
  return { x, y };
}

/** Forward map: upright decoded source pixel edge to framed output pixel edge. */
export function sourceToOutput(point: Point, sourceWidth: number, sourceHeight: number, frame: Frame = identityFrame()): Point {
  const { left, top, safeWidth, safeHeight, canvasWidth, canvasHeight } = frameRect(sourceWidth, sourceHeight, frame);
  let x = point.x, y = point.y;
  if (frame.rotation === 90) ({ x, y } = { x: sourceHeight - y, y: x });
  else if (frame.rotation === 180) ({ x, y } = { x: sourceWidth - x, y: sourceHeight - y });
  else if (frame.rotation === 270) ({ x, y } = { x: y, y: sourceWidth - x });
  if (frame.flip_horizontal) x = canvasWidth - x;
  if (frame.flip_vertical) y = canvasHeight - y;
  const angle = frame.straighten * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const dx = x - canvasWidth / 2, dy = y - canvasHeight / 2;
  return {
    x: c * dx - s * dy + safeWidth / 2 - left,
    y: s * dx + c * dy + safeHeight / 2 - top,
  };
}

export const MAX_REGION = 1024;

export interface RegionPlan {
  x: number; y: number; width: number; height: number;
  displayWidth: number; displayHeight: number; offsetX: number; offsetY: number;
  center: Point;
}

/**
 * Plan the region request for an inspection viewport. Coordinates are
 * full-resolution OUTPUT pixels, never CSS/device or reduced-preview pixels.
 * At zoom z each requested output pixel is drawn across z CSS pixels, so a
 * viewport of W CSS pixels needs only ceil(W / z) output pixels.
 */
export function planDetailRegion({ outputWidth, outputHeight, viewportWidth, viewportHeight, zoom, center }: {
  outputWidth: number; outputHeight: number; viewportWidth: number; viewportHeight: number; zoom: number; center: Point;
}): RegionPlan {
  const scale = Math.max(1, zoom);
  const width = Math.max(1, Math.min(outputWidth, MAX_REGION, Math.ceil(viewportWidth / scale)));
  const height = Math.max(1, Math.min(outputHeight, MAX_REGION, Math.ceil(viewportHeight / scale)));
  const cx = Math.min(Math.max(center.x, 0), outputWidth);
  const cy = Math.min(Math.max(center.y, 0), outputHeight);
  const x = Math.max(0, Math.min(outputWidth - width, Math.round(cx - width / 2)));
  const y = Math.max(0, Math.min(outputHeight - height, Math.round(cy - height / 2)));
  const displayWidth = width * scale, displayHeight = height * scale;
  return {
    x, y, width, height, displayWidth, displayHeight,
    // Smaller-than-viewport regions centre in background rather than upscaling.
    offsetX: Math.max(0, (viewportWidth - displayWidth) / 2),
    offsetY: Math.max(0, (viewportHeight - displayHeight) / 2),
    center: { x: x + width / 2, y: y + height / 2 },
  };
}

/**
 * Carry an inspected output centre across a Frame/Before change: back to the
 * upright decoded source, then forward through the new frame. Clamping happens
 * only in planDetailRegion, when the point falls outside the new crop.
 */
export function remapCenter(center: Point, sourceWidth: number, sourceHeight: number, oldFrame: Frame, newFrame: Frame): Point {
  return sourceToOutput(outputToSource(center, sourceWidth, sourceHeight, oldFrame), sourceWidth, sourceHeight, newFrame);
}

/** Convert a CSS drag delta into a new output-pixel centre at the given zoom. */
export function panCenter(center: Point, dxCss: number, dyCss: number, zoom: number): Point {
  const scale = Math.max(1, zoom);
  return { x: center.x - dxCss / scale, y: center.y - dyCss / scale };
}
