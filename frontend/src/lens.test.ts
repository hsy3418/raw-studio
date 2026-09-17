import { expect, it } from 'vitest';
import { defaults, type ImageRecord } from './types';
import { hasSavedEdits } from './library-query';

it('compares saved lens edits by value, not object identity', () => {
  const image: ImageRecord = { id: 'a', filename: 'a.CR2', width: 10, height: 10, is_raw: true, created_at: '', adjustments: defaults() };
  expect(hasSavedEdits(image)).toBe(false);
  image.adjustments.lens = { ...defaults().lens!, profile: 'saved-profile' };
  expect(hasSavedEdits(image)).toBe(true);
});

it('creates independent identity lens defaults for every image kind', () => {
  const identity = { profile: null, distortion: false, vignetting: false, tca: false };
  for (const kind of ['original', 'hdr', 'focus', 'noise'] as const) {
    expect(defaults(kind).lens).toEqual(identity);
    expect(defaults(kind).lens).not.toBe(defaults(kind).lens);
  }
});
