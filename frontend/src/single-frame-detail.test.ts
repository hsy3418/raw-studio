import { expect, it } from 'vitest';
import { defaults, type ImageRecord } from './types';
import { hasSavedEdits } from './library-query';

it.each(['original', 'hdr', 'focus', 'noise'] as const)('detects saved detail edits by value and hydrates legacy identity for %s', kind => {
  const image: ImageRecord = { id: 'a', filename: 'a.CR2', width: 10, height: 10, is_raw: true, created_at: '', kind, adjustments: defaults(kind) };
  expect(hasSavedEdits(image)).toBe(false);
  delete image.adjustments.detail;
  expect(hasSavedEdits(image)).toBe(false);
  image.adjustments.detail = { sharpening: 0, color: 0, luminance: 0 };
  expect(hasSavedEdits(image)).toBe(false);
  for (const key of ['luminance', 'color', 'sharpening'] as const) {
    image.adjustments.detail = { luminance: 0, color: 0, sharpening: 0, [key]: 1 };
    expect(hasSavedEdits(image)).toBe(true);
  }
});

it.each(['original', 'hdr', 'focus', 'noise'] as const)('creates independent all-off detail defaults for %s', kind => {
  const a = defaults(kind); const b = defaults(kind);
  expect(a.detail).toEqual({ luminance: 0, color: 0, sharpening: 0 });
  expect(a.detail).not.toBe(b.detail);
});
