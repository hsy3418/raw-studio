import { expect, it } from 'vitest';
import { outputToSource, panCenter, planDetailRegion, remapCenter, sourceToOutput } from './detail-geometry';
import { identityFrame } from './types';

it('maps an identity-framed output pixel edge to the same upright source coordinate', () => {
  expect(outputToSource({ x: 30, y: 20 }, 720, 480, identityFrame())).toEqual({ x: 30, y: 20 });
});

it('undoes a clockwise quarter turn when mapping output back to the upright source', () => {
  // Clockwise 90 sends upright (sx,sy) to rotated (H-sy, sx); 720x480 becomes 480x720.
  const frame = { ...identityFrame(), rotation: 90 as const };
  expect(outputToSource({ x: 30, y: 20 }, 720, 480, frame)).toEqual({ x: 20, y: 450 });
});

it('round-trips output and source coordinates through rotation, flip, straighten and crop', () => {
  const frame = { ...identityFrame(), rotation: 270 as const, flip_vertical: true, straighten: 12,
    crop: { x: .2, y: .1, width: .5, height: .6 } };
  for (const point of [{ x: 0, y: 0 }, { x: 137, y: 249 }, { x: 300.5, y: 12.25 }]) {
    const source = outputToSource(point, 720, 480, frame);
    const back = sourceToOutput(source, 720, 480, frame);
    expect(back.x).toBeCloseTo(point.x, 6);
    expect(back.y).toBeCloseTo(point.y, 6);
  }
});

it('requests exactly the visible viewport rectangle at 100% and centres it on the anchor', () => {
  const plan = planDetailRegion({ outputWidth: 5760, outputHeight: 3840, viewportWidth: 800, viewportHeight: 600, zoom: 1, center: { x: 2000, y: 1500 } });
  expect(plan).toMatchObject({ x: 1600, y: 1200, width: 800, height: 600 });
  // One output pixel per CSS pixel: the PNG is displayed at its own size.
  expect(plan.displayWidth).toBe(800);
  expect(plan.displayHeight).toBe(600);
  expect(plan.offsetX).toBe(0);
  expect(plan.offsetY).toBe(0);
});

it('reduces the requested rectangle when magnifying above 100%', () => {
  const plan = planDetailRegion({ outputWidth: 5760, outputHeight: 3840, viewportWidth: 800, viewportHeight: 600, zoom: 4, center: { x: 2000, y: 1500 } });
  expect(plan.width).toBe(200);
  expect(plan.height).toBe(150);
  // 200 output pixels magnified 4x fill the 800 CSS pixel viewport.
  expect(plan.displayWidth).toBe(800);
  expect(plan.displayHeight).toBe(600);
});

it('centres a small image in background without upscaling it at 100%', () => {
  const plan = planDetailRegion({ outputWidth: 300, outputHeight: 200, viewportWidth: 800, viewportHeight: 600, zoom: 1, center: { x: 150, y: 100 } });
  expect(plan).toMatchObject({ x: 0, y: 0, width: 300, height: 200, displayWidth: 300, displayHeight: 200, offsetX: 250, offsetY: 200 });
});

it('never requests more than 1024 output pixels per axis', () => {
  const plan = planDetailRegion({ outputWidth: 8000, outputHeight: 6000, viewportWidth: 2000, viewportHeight: 1600, zoom: 1, center: { x: 4000, y: 3000 } });
  expect(plan.width).toBe(1024);
  expect(plan.height).toBe(1024);
});

it('clamps a region against the output edges instead of requesting out-of-bounds pixels', () => {
  const plan = planDetailRegion({ outputWidth: 1000, outputHeight: 800, viewportWidth: 400, viewportHeight: 400, zoom: 1, center: { x: 0, y: 800 } });
  expect(plan).toMatchObject({ x: 0, y: 400, width: 400, height: 400 });
});

it('carries the inspected source location through a frame change instead of recentring', () => {
  const oldFrame = identityFrame();
  const newFrame = { ...identityFrame(), rotation: 90 as const };
  // Output centre (300,200) under identity is source (300,200); after a
  // clockwise turn that source point sits at output (480-200, 300)=(280,300).
  const moved = remapCenter({ x: 300, y: 200 }, 720, 480, oldFrame, newFrame);
  expect(moved.x).toBeCloseTo(280, 6);
  expect(moved.y).toBeCloseTo(300, 6);
});

it('translates a CSS pan delta into output pixels scaled by the magnification', () => {
  // Dragging 80 CSS pixels right at 4x moves only 20 output pixels of content.
  const moved = panCenter({ x: 500, y: 400 }, -80, -40, 4);
  expect(moved).toEqual({ x: 520, y: 410 });
});

it('keeps the requested region centre on the same source point across a zoom change', () => {
  const frame = { ...identityFrame(), rotation: 270 as const, straighten: 7, crop: { x: .1, y: .05, width: .7, height: .8 } };
  const base = planDetailRegion({ outputWidth: 3000, outputHeight: 2000, viewportWidth: 800, viewportHeight: 600, zoom: 1, center: { x: 1500, y: 1000 } });
  const magnified = planDetailRegion({ outputWidth: 3000, outputHeight: 2000, viewportWidth: 800, viewportHeight: 600, zoom: 3, center: base.center });
  const a = outputToSource(base.center, 2000, 3000, frame);
  const b = outputToSource(magnified.center, 2000, 3000, frame);
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
});
