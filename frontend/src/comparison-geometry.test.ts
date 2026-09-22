import { expect, it } from 'vitest';
import { anchorToOutput, outputToAnchor, comparisonPlan } from './comparison-geometry';
import { defaults, identityFrame } from './types';

it('clamps each different-aspect crop without mutating or feeding back the requested anchor; lens is not feature alignment', () => {
  const anchor = Object.freeze({ x: .9, y: .2 });
  const wide = { width: 6000, height: 4000 };
  const portrait = { width: 3000, height: 5000 };
  const edits = defaults();
  const crop = { ...defaults(), frame: { ...identityFrame(), crop: { x: .1, y: .3, width: .3, height: .4 } } };
  const size = { width: 600, height: 400 };
  const left = comparisonPlan(wide, edits, false, anchor, 1, size);
  const right = comparisonPlan(portrait, crop, false, anchor, 1, size);
  expect(left).toMatchObject({ x: 5100, y: 600, width: 600, height: 400 });
  expect(right).toMatchObject({ x: 300, y: 0, width: 600, height: 400 });
  expect(anchor).toEqual({ x: .9, y: .2 });
  expect(comparisonPlan(wide, edits, false, anchor, 1, size)).toEqual(left);
  expect(comparisonPlan(wide, { ...edits, lens: { profile: 'lens', distortion: true, vignetting: true, tca: true } }, false, anchor, 1, size)).toEqual(left);
  expect(comparisonPlan(portrait, crop, true, anchor, 4, size)).toMatchObject({ width: 150, height: 100, outputWidth: 3000, outputHeight: 5000 });
});

it('round-trips normalized upright source positions through rotation, flips, straighten and integer crop edges', () => {
  for (const rotation of [0, 90, 180, 270] as const) {
    const frame = { ...identityFrame(), rotation, flip_horizontal: true, flip_vertical: true, straighten: 7.3,
      crop: { x: .173, y: .219, width: .6, height: .5 } };
    const anchor = { x: .37, y: .63 };
    const output = anchorToOutput(anchor, 5760, 3840, frame);
    const roundTrip = outputToAnchor(output, 5760, 3840, frame);
    expect(roundTrip.x).toBeCloseTo(anchor.x, 12);
    expect(roundTrip.y).toBeCloseTo(anchor.y, 12);
  }
});
