import { expect, it } from 'vitest';
import { createRadialMask, validateLocalMasks, localExposure, moveLinearMask } from './local-masks';

it('creates and strictly round-trips an independent feathered radial mask', () => {
  const mask = createRadialMask([]);
  expect(mask).toMatchObject({ kind: 'radial', name: 'Radial mask 1', start: { x: .25, y: .25 }, end: { x: .75, y: .75 }, exposure: 1, feather: .5 });
  const result = validateLocalMasks({ version: 1, items: [mask] });
  expect(result.items[0]).toEqual(mask); (result.items[0] as import('./types').GradientMask).start.x = .1; expect(mask.start.x).toBe(.25);
  expect(createRadialMask([mask]).name).toBe('Radial mask 2');
});

it('evaluates ellipse interior, linear feather, exterior, hard edge and inversion', () => {
  const mask = createRadialMask([]);
  for (const [x, weight] of [[.5,1],[.625,1],[.6875,.5],[.75,0],[1,0]]) {
    expect(localExposure([mask], { x, y: .5 }, 200,100)).toBeCloseTo(weight);
    expect(localExposure([{ ...mask, inverted: true }], { x, y: .5 }, 200,100)).toBeCloseTo(1-weight);
  }
  expect(localExposure([{ ...mask, feather: 0 }], { x: .749, y: .5 }, 200,100)).toBe(1);
  expect(localExposure([{ ...mask, feather: 0 }], { x: .75, y: .5 }, 200,100)).toBe(0);
});

it('rejects collapsed/reversed ellipses and malformed feather without relaxing linear schema', () => {
  const mask = createRadialMask([]);
  for (const change of [{ feather: -1 }, { feather: 1.01 }, { feather: true }, { feather: '0.5' }, { feather: NaN }, { feather: undefined }, { start: mask.end }, { end: { x: .25, y: .75 } }, { end: { x: .1, y: .75 } }, { unknown: true }]) {
    expect(() => validateLocalMasks({ version: 1, items: [{ ...mask, ...change }] })).toThrow();
  }
  expect(moveLinearMask(mask, 'start', { x: .8, y: .2 })).toEqual(mask);
  const moved = moveLinearMask(mask, 'translate', { x: 1, y: 1 });
  expect(moved.start).toEqual({x:.5,y:.5}); expect(moved.end).toEqual({x:1,y:1});
});
