import { expect, it } from 'vitest';
import { defaults, identityFrame, type Aspect, type Crop } from './types';

// Match backend Crop validation: no tolerance on the .001 minimum or individual
// fields, and just one binary64 epsilon on the sum of normalized edges.
function expectValidCrop(crop: Crop) {
  for (const value of Object.values(crop)) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeLessThanOrEqual(1);
  }
  expect(crop.x).toBeGreaterThanOrEqual(0);
  expect(crop.y).toBeGreaterThanOrEqual(0);
  expect(crop.width).toBeGreaterThanOrEqual(.001);
  expect(crop.height).toBeGreaterThanOrEqual(.001);
  expect(crop.x + crop.width).toBeLessThanOrEqual(1 + Number.EPSILON);
  expect(crop.y + crop.height).toBeLessThanOrEqual(1 + Number.EPSILON);
}

it.each([[50000, 1], [1, 50000]])('falls back to Free for infeasible presets on %s × %s sources', (width, height) => {
  const crop = { x: .2, y: .3, width: .5, height: .4 };
  for (const aspect of ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] as Aspect[]) {
    const fitted = fitAspect({ ...identityFrame(), aspect, crop }, width, height);
    expectValidCrop(fitted.crop);
    expect(fitted.aspect).toBe('free');
    expect(fitted.crop).toEqual(crop);
  }
});

it.each([[50000, 1], [1, 50000]])('falls back to Free when straightening invalidates Original on %s × %s', (width, height) => {
  const frame = fitAspect({ ...identityFrame(), aspect: 'original' }, width, height);
  expect(frame.aspect).toBe('original');
  const transformed = fitAspect({ ...frame, straighten: 45, crop: identityFrame().crop }, width, height);
  expectValidCrop(transformed.crop);
  expect(transformed).toEqual({ ...identityFrame(), straighten: 45 });
});

it.each(['nw', 'ne', 'sw', 'se'] as const)('preserves an infeasible anchored API hint mismatch at %s', handle => {
  for (const [sourceWidth, sourceHeight] of [[720, 480], [480, 720]]) {
    const crop = { x: handle.includes('w') ? 0 : .999, y: handle.includes('n') ? 0 : .999, width: .001, height: .001 };
    const frame = { ...identityFrame(), aspect: '1:1' as const, crop };
    expectValidCrop(crop); // The backend accepts aspect as a hint, not geometry.
    for (const [dx, dy] of [[-.01, 0], [.01, 0], [0, -.01], [0, .01]]) {
      const resized = resizeCrop(crop, handle, dx, dy, normalizedAspect(frame, sourceWidth, sourceHeight));
      expectValidCrop(resized);
      expect(resized).toEqual(crop);
    }
    for (const key of ['width', 'height'] as const) {
      for (const value of [0, .001, .5, 2]) {
        const edited = editCrop(frame, key, value, sourceWidth, sourceHeight);
        expectValidCrop(edited.crop);
        if (handle === 'se') expect(edited).toEqual(frame);
      }
    }
  }
});

it.each([[50000, 1], [1, 50000]])('preserves an infeasible API lock during anchored edits on %s × %s', (width, height) => {
  const frame = { ...identityFrame(), aspect: '1:1' as const };
  for (const handle of ['nw', 'ne', 'sw', 'se'] as const) {
    const crop = resizeCrop(frame.crop, handle, -.01, -.01, normalizedAspect(frame, width, height));
    expectValidCrop(crop);
    expect(crop).toEqual(frame.crop);
  }
  for (const key of ['width', 'height'] as const) {
    const edited = editCrop(frame, key, .001, width, height);
    expectValidCrop(edited.crop);
    expect(edited).toEqual(frame);
  }
});

it('does not round a locked minimum height below the strict backend minimum', () => {
  const frame = fitAspect({ ...identityFrame(), aspect: '1:1' }, 103, 403);
  for (const key of ['width', 'height'] as const) expectValidCrop(editCrop(frame, key, 0, 103, 403).crop);
  for (const handle of ['nw', 'ne', 'sw', 'se'] as const) {
    expectValidCrop(resizeCrop(frame.crop, handle, handle.includes('w') ? 2 : -2, handle.includes('n') ? 2 : -2, normalizedAspect(frame, 103, 403)));
  }
});

it('keeps numeric and pointer minimum crops valid for every common preset', () => {
  for (const [width, height] of [[720, 480], [480, 720], [6001, 4003]]) {
    for (const aspect of ['original', '1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] as Aspect[]) {
      const frame = fitAspect({ ...identityFrame(), aspect, straighten: 12.3 }, width, height);
      const ratio = normalizedAspect(frame, width, height);
      const candidates = [editCrop(frame, 'width', 0, width, height).crop, editCrop(frame, 'height', 0, width, height).crop, resizeCrop(frame.crop, 'se', -2, -2, ratio)];
      for (const crop of candidates) {
        expect(crop.width).toBeGreaterThanOrEqual(.001); expect(crop.height).toBeGreaterThanOrEqual(.001);
        expect(crop.x).toBeGreaterThanOrEqual(0); expect(crop.y).toBeGreaterThanOrEqual(0);
        expect(crop.x + crop.width).toBeLessThanOrEqual(1 + Number.EPSILON);
        expect(crop.y + crop.height).toBeLessThanOrEqual(1 + Number.EPSILON);
      }
    }
  }
});
import { canFitAspect, frameDimensions, fitAspect, editCrop, resizeCrop, normalizedAspect } from './frame';

it.each([[1000, 1], [1, 1000], [1001, 1], [1, 1001]])('uses strict minimum feasibility at %s × %s', (width, height) => {
  const frame = { ...identityFrame(), aspect: '1:1' as const };
  const feasible = Math.max(width, height) === 1000;
  expect(canFitAspect(frame, width, height)).toBe(feasible);
  const fitted = fitAspect(frame, width, height);
  expect(fitted.aspect).toBe(feasible ? '1:1' : 'free');
  expectValidCrop(fitted.crop);
});

it('keeps seeded API hint mismatches and fitted crops within backend bounds across edits', () => {
  let seed = 0x5eed;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const aspects: Aspect[] = ['free', 'original', '1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'];
  for (let index = 0; index < 400; index++) {
    const width = 1 + Math.floor(random() * 50000);
    const height = index % 5 === 0 ? 1 : 1 + Math.floor(random() * 50000);
    const cropWidth = index % 3 === 0 ? .001 : .001 + random() * .999;
    const cropHeight = index % 4 === 0 ? .001 : .001 + random() * .999;
    const apiFrame = { ...identityFrame(), aspect: aspects[index % aspects.length], rotation: ([0, 90, 180, 270] as const)[index % 4], straighten: random() * 90 - 45,
      crop: { x: index % 2 ? 1 - cropWidth : random() * (1 - cropWidth), y: index % 3 ? 1 - cropHeight : random() * (1 - cropHeight), width: cropWidth, height: cropHeight } };
    for (const frame of [apiFrame, fitAspect(apiFrame, width, height)]) {
      expectValidCrop(frame.crop);
      const ratio = normalizedAspect(frame, width, height);
      for (const handle of ['move', 'nw', 'ne', 'sw', 'se'] as const) {
        for (const delta of [-2, 2, random() * 2 - 1]) {
          const resized = resizeCrop(frame.crop, handle, delta, -delta, ratio);
          expectValidCrop(resized);
          if (handle !== 'move') {
            expect(resized.x + (handle.includes('w') ? resized.width : 0)).toBeCloseTo(frame.crop.x + (handle.includes('w') ? frame.crop.width : 0), 14);
            expect(resized.y + (handle.includes('n') ? resized.height : 0)).toBeCloseTo(frame.crop.y + (handle.includes('n') ? frame.crop.height : 0), 14);
            if (ratio !== undefined && resized !== frame.crop) expect(resized.width / resized.height / ratio).toBeCloseTo(1, 12);
          }
        }
      }
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        for (const value of [-1, .001, 2, random()]) expectValidCrop(editCrop(frame, key, value, width, height).crop);
      }
    }
  }
  // This bounded 400-case correctness corpus is not a latency benchmark.
  // Keep every seeded input/assertion; allow slower CI CPUs to finish the batch.
}, 15_000);

it('fits pixel aspect presets, rotated original ratio and bounded numeric edits', () => {
  const square = fitAspect({ ...identityFrame(), aspect: '1:1' }, 720, 480);
  expect(square.crop.width).toBeCloseTo(2 / 3);
  expect(square.crop.height).toBe(1);
  expect(square.crop.x).toBeCloseTo(1 / 6);
  expect(normalizedAspect(square, 720, 480)).toBeCloseTo(2 / 3);
  const portrait = fitAspect({ ...identityFrame(), aspect: 'original', rotation: 90, straighten: 10 }, 720, 480);
  expect(frameDimensions(720, 480, portrait).width / frameDimensions(720, 480, portrait).height).toBeCloseTo(2 / 3, 2);
  const half = editCrop(square, 'width', .5, 720, 480);
  expect(half.crop.height).toBeCloseTo(.75);
  const edge = editCrop(half, 'x', 5, 720, 480);
  expect(edge.crop.x + edge.crop.width).toBeCloseTo(1);
  expect(editCrop(identityFrame(), 'width', -1, 720, 480).crop.width).toBe(.001);
  expect(editCrop(identityFrame(), 'x', NaN, 720, 480)).toEqual(identityFrame());
});

it('moves and resizes all crop corners within bounds with a locked ratio', () => {
  const crop = { x: .25, y: .25, width: .5, height: .5 };
  expect(resizeCrop(crop, 'move', 2, -2)).toEqual({ ...crop, x: .5, y: 0 });
  expect(resizeCrop(crop, 'nw', -.25, -.25)).toEqual({ x: 0, y: 0, width: .75, height: .75 });
  expect(resizeCrop(crop, 'ne', .25, -.25)).toEqual({ x: .25, y: 0, width: .75, height: .75 });
  expect(resizeCrop(crop, 'sw', -.25, .25)).toEqual({ x: 0, y: .25, width: .75, height: .75 });
  expect(resizeCrop(crop, 'se', 2, 2, 1)).toEqual({ x: .25, y: .25, width: .75, height: .75 });
});

it('maps quarter-turns, safe straightening and fractional integer crop edges canonically', () => {
  expect(frameDimensions(720, 480, identityFrame())).toMatchObject({ width: 720, height: 480 });
  expect(frameDimensions(720, 480, { ...identityFrame(), rotation: 90 })).toMatchObject({ width: 480, height: 720 });
  expect(frameDimensions(720, 480, { ...identityFrame(), crop: { x: .25, y: .25, width: .5, height: .5 } })).toMatchObject({ width: 360, height: 240 });
  expect(frameDimensions(720, 480, { ...identityFrame(), straighten: 30 })).toMatchObject({ safeWidth: 445, safeHeight: 297, width: 445, height: 297 });
  expect(frameDimensions(7, 11, { ...identityFrame(), crop: { x: .1, y: .2, width: .3, height: .4 } })).toMatchObject({ width: 3, height: 5 });
});
import { hasSavedEdits } from './library-query';

it('creates independent identity frames and compares nested saved defaults by value', () => {
  const a = defaults(); const b = defaults();
  expect(a.frame).toEqual({ rotation: 0, flip_horizontal: false, flip_vertical: false, straighten: 0, crop: { x: 0, y: 0, width: 1, height: 1 }, aspect: 'free' });
  expect(a.frame).not.toBe(b.frame);
  const image = { id: 'a', filename: 'a.jpg', width: 720, height: 480, is_raw: false, created_at: '', adjustments: a };
  expect(hasSavedEdits(image)).toBe(false);
  expect(hasSavedEdits({ ...image, adjustments: { ...a, frame: { ...a.frame!, crop: { x: .25, y: .25, width: .5, height: .5 } } } })).toBe(true);
  const { frame: _, ...legacy } = a;
  expect(hasSavedEdits({ ...image, adjustments: legacy })).toBe(false);
});
