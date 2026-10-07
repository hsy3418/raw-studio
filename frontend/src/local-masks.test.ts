import { expect, it } from 'vitest';
import { createLinearMask, validateLocalMasks, linearMaskWeight, localExposure, moveLinearMask, gradientGeometry } from './local-masks';

it('uses the isotropic source metric for analytic nonsquare diagonal feathering', () => {
  const mask = { ...createLinearMask([]), start: { x: .2, y: .2 }, end: { x: .8, y: .8 } };
  expect(linearMaskWeight(mask, mask.start, 200, 100)).toBe(0);
  expect(linearMaskWeight(mask, mask.end, 200, 100)).toBe(1);
  expect(linearMaskWeight(mask, { x: .5, y: .5 }, 200, 100)).toBeCloseTo(.5);
  expect(linearMaskWeight(mask, { x: .8, y: .2 }, 200, 100)).toBeCloseTo(.8);
  expect(linearMaskWeight({ ...mask, inverted: true }, { x: .8, y: .2 }, 200, 100)).toBeCloseTo(.2);
  expect(linearMaskWeight(mask, { x: 0, y: 0 }, 200, 100)).toBe(0);
  const g = gradientGeometry(mask, 200, 100);
  expect(g.start).toEqual({ x: 40, y: 20 }); expect(g.end).toEqual({ x: 160, y: 80 });
  for (const [index, boundary] of g.boundaries.entries()) {
    for (const p of boundary) expect(linearMaskWeight(mask, { x: p.x / 200, y: p.y / 100 }, 200, 100)).toBeCloseTo(index);
    expect((boundary[1].x - boundary[0].x) * 120 + (boundary[1].y - boundary[0].y) * 60).toBeCloseTo(0);
  }
});

it('sums enabled nonzero masks commutatively and clamps only the combined local EV', () => {
  const mask = { ...createLinearMask([]), exposure: 4 };
  const masks = [mask, { ...mask, id: crypto.randomUUID() }, { ...mask, id: crypto.randomUUID() }];
  expect(localExposure(masks, mask.end, 200, 100)).toBe(8);
  expect(localExposure(masks.map(m => ({ ...m, exposure: -4 })), mask.end, 200, 100)).toBe(-8);
  expect(localExposure([{ ...mask, enabled: false }, { ...mask, exposure: 0 }], mask.end, 200, 100)).toBe(0);
  expect(localExposure([...masks].reverse(), mask.start, 200, 100)).toBe(localExposure(masks, mask.start, 200, 100));
});

it('bounds immutable endpoint and whole-gradient moves without collapsing the pair', () => {
  const mask = createLinearMask([]), before = structuredClone(mask);
  expect(moveLinearMask(mask, 'start', { x: .5, y: .35 })).toEqual(mask);
  expect(moveLinearMask(mask, 'end', { x: Infinity, y: 0 })).toEqual(mask);
  expect(moveLinearMask(mask, 'start', { x: -3, y: 2 }).start).toEqual({ x: 0, y: 1 });
  const moved = moveLinearMask(mask, 'translate', { x: 2, y: 2 });
  expect(moved.start).toEqual({ x: 1, y: 1 }); expect(moved.end.x).toBe(1); expect(moved.end.y).toBeCloseTo(.7);
  expect(mask).toEqual(before); expect(moved.start).not.toBe(mask.start); expect(moved.end).not.toBe(mask.end);
});

it('validates the exact group shape and returns deeply independent trimmed names', () => {
  const item = createLinearMask([]); item.name = '  Sky 🌅  ';
  const input = { version: 1, items: [item] };
  const parsed = validateLocalMasks(input);
  expect(parsed).toEqual({ version: 1, items: [{ ...item, name: 'Sky 🌅' }] });
  (parsed.items[0] as import('./types').GradientMask).start.x = 0; expect(item.start.x).toBe(.5);
});

it.each([
  { version: 2, items: [] }, { version: 1, items: [], extra: 0 }, { version: true, items: [] },
])('rejects invalid group %j', input => expect(() => validateLocalMasks(input)).toThrow());

it.each([
  { id: 'not-a-uuid' }, { kind: 'radial' }, { name: '' }, { name: 'x'.repeat(81) },
  { name: 'hello\u0000' }, { name: '\ud800' }, { enabled: 1 }, { inverted: 'false' },
  { exposure: true }, { exposure: NaN }, { exposure: Infinity }, { exposure: 4.001 },
  { start: { x: -.001, y: .5 } }, { end: { x: 1.001, y: .5 } }, { start: { x: true, y: .5 } },
  { start: { x: .5, y: .35 } }, { start: { x: .5009, y: .35 } },
  { start: { x: .5, y: .65, z: 1 } }, { unknown: 1 },
])('rejects invalid mask patch %j', patch => expect(() => validateLocalMasks({ version: 1, items: [{ ...createLinearMask([]), ...patch }] })).toThrow());

it('enforces eight unique IDs, Unicode code-point names and exact minimum separation', () => {
  const a = createLinearMask([]);
  expect(() => validateLocalMasks({ version: 1, items: [a, a] })).toThrow();
  expect(() => validateLocalMasks({ version: 1, items: Array.from({ length: 9 }, () => createLinearMask([])) })).toThrow();
  const exact = { ...a, name: '🌅'.repeat(80), start: { x: 0, y: 0 }, end: { x: .001, y: 0 } };
  expect(validateLocalMasks({ version: 1, items: [exact] }).items[0]).toEqual(exact);
});

it('creates independent named UUID gradients with the contract defaults', () => {
  const a = createLinearMask([]), b = createLinearMask([a]);
  expect(a).toEqual({ id: expect.stringMatching(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i), name: 'Linear mask 1', kind: 'linear', enabled: true, inverted: false, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, exposure: -1 });
  expect(b.name).toBe('Linear mask 2'); expect(b.id).not.toBe(a.id);
  b.start.x = 0; expect(a.start.x).toBe(.5);
});
