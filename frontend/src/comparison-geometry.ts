import { outputToSource, sourceToOutput, planDetailRegion } from './detail-geometry';
import { frameDimensions } from './frame';
import { identityFrame, type Adjustments, type Frame, type Point } from './types';

/** Passive planning never writes the shared requested anchor. */
export function comparisonPlan(image: { width: number; height: number }, adjustments: Adjustments, before: boolean, anchor: Point, zoom: number, viewport: { width: number; height: number }) {
  const frame = before ? identityFrame() : adjustments.frame ?? identityFrame();
  const output = frameDimensions(image.width, image.height, frame);
  return { ...planDetailRegion({ outputWidth: output.width, outputHeight: output.height,
    viewportWidth: viewport.width, viewportHeight: viewport.height, zoom,
    center: anchorToOutput(anchor, image.width, image.height, frame) }),
    outputWidth: output.width, outputHeight: output.height, frame };
}

/** Positional convention in upright source coordinates, NOT lens/feature registration. */
export function anchorToOutput(anchor: Point, width: number, height: number, frame: Frame): Point {
  return sourceToOutput({ x: anchor.x * width, y: anchor.y * height }, width, height, frame);
}
export function outputToAnchor(output: Point, width: number, height: number, frame: Frame): Point {
  const source = outputToSource(output, width, height, frame);
  return { x: source.x / width, y: source.y / height };
}
