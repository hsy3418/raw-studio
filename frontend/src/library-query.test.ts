import { expect, it } from 'vitest';
import { queryCatalog } from './library-query';
import { defaults, type ImageRecord } from './types';

const photo = (id: string, patch: Partial<ImageRecord> = {}): ImageRecord => ({
  id, filename: `${id}.CR2`, width: 100, height: 100, is_raw: true,
  created_at: '2026-01-01T00:00:00Z', adjustments: defaults(), ...patch,
});
const ids = (images: ImageRecord[]) => images.map(image => image.id);

it.each(['asc', 'desc'] as const)('sorts import %s with invalid dates last and stable ties', direction => {
  const images = [photo('invalid', { created_at: 'broken' }), photo('old', { created_at: '2020-01-01T00:00:00Z' }), photo('z'), photo('a'), photo('missing', { created_at: '' })];
  expect(ids(queryCatalog(images, { direction }))).toEqual(direction === 'asc' ? ['old', 'z', 'a', 'invalid', 'missing'] : ['z', 'a', 'old', 'invalid', 'missing']);
});

it.each(['asc', 'desc'] as const)('sorts capture %s, using import fallback for missing or malformed capture', direction => {
  const images = [
    photo('late', { captured_at: '2027-01-01T00:00:00+03:00' }),
    photo('fallback', { captured_at: null }),
    photo('bad-capture', { captured_at: 'invalid' }),
    photo('early', { captured_at: '2020-01-01T00:00:00Z' }),
    photo('invalid', { captured_at: 'invalid', created_at: '' }),
  ];
  expect(ids(queryCatalog(images, { sort: 'capture', direction }))).toEqual(direction === 'asc' ? ['early', 'fallback', 'bad-capture', 'late', 'invalid'] : ['late', 'fallback', 'bad-capture', 'early', 'invalid']);
});

it.each(['2026-02-30T12:00:00Z', '2026-02-29T12:00:00Z', '2026-04-31', '123', 'March 1, 2026', '2026-01-01T24:00:00Z'])('rejects malformed/overflowing ISO dates rather than silently normalizing: %s', invalid => {
  const images = [photo('invalid', { created_at: invalid }), photo('valid', { created_at: '2026-01-01T12:00:00Z' })];
  expect(ids(queryCatalog(images))).toEqual(['valid', 'invalid']);
  expect(ids(queryCatalog([photo('fallback', { captured_at: invalid }), photo('valid', { captured_at: '2026-01-01T12:00:00Z' })], { sort: 'capture' }))).toEqual(['valid', 'fallback']);
});

it('interprets camera-local capture timestamps as browser-local, not fabricated UTC', () => {
  const local = '2026-02-01T12:30:00';
  const sameInstant = new Date(local).toISOString();
  expect(ids(queryCatalog([photo('z', { captured_at: local }), photo('a', { captured_at: sameInstant })], { sort: 'capture' }))).toEqual(['z', 'a']);
});

it.each(['asc', 'desc'] as const)('sorts filenames %s case-insensitively and keeps equal-key catalog order', direction => {
  const images = [photo('b', { filename: 'b.CR2' }), photo('z', { filename: 'A.CR2' }), photo('a', { filename: 'a.CR2' })];
  expect(ids(queryCatalog(images, { sort: 'filename', direction }))).toEqual(direction === 'asc' ? ['z', 'a', 'b'] : ['b', 'z', 'a']);
});

it('matches trimmed case-insensitive literal filename substrings across the entire catalog', () => {
  const images = Array.from({ length: 100 }, (_, i) => photo(`photo-${i}`));
  images[90].filename = 'Trip [A]+.CR2';
  images[91].filename = 'Trip aaa.CR2';
  const snapshot = structuredClone(images);
  expect(ids(queryCatalog(images, { query: '  [a]+  ' }))).toEqual(['photo-90']);
  expect(queryCatalog(images, { query: '  ' })).toHaveLength(100);
  expect(queryCatalog(images, { query: '../' })).toEqual([]);
  expect(images).toEqual(snapshot);
});

it('combines selected kinds with OR and filename with AND, treating legacy kind as original', () => {
  const images = [photo('legacy'), photo('hdr', { kind: 'hdr' }), photo('focus', { kind: 'focus' }), photo('noise', { kind: 'noise' }), photo('original', { kind: 'original' })];
  expect(ids(queryCatalog(images, { kinds: ['original', 'hdr'] }))).toEqual(['legacy', 'hdr', 'original']);
  expect(ids(queryCatalog(images, { kinds: ['focus', 'noise'], query: 'noise' }))).toEqual(['noise']);
  expect(queryCatalog(images, { kinds: [] })).toHaveLength(5);
});

it.each([undefined, 'original', 'hdr', 'focus', 'noise'] as const)('uses persisted kind-specific defaults for Edited only (%s)', kind => {
  const base = defaults(kind);
  const reordered = Object.fromEntries(Object.entries(base).reverse());
  reordered.curve = [{ y: 0, x: 0 }, { y: 1, x: 1 }];
  reordered.future_field = 123;
  const images = [
    photo('default', { kind, adjustments: reordered as unknown as ImageRecord['adjustments'] }),
    photo('legacy', { kind, adjustments: {} as ImageRecord['adjustments'] }),
    photo('exposure', { kind, adjustments: { ...base, exposure: 1 } }),
    photo('curve', { kind, adjustments: { ...base, curve: [{ x: 0, y: 0.1 }, { x: 1, y: 1 }] } }),
    photo('tone', { kind, adjustments: { ...base, tone_mapping: kind === 'hdr' ? 'none' : 'reinhard' } }),
  ];
  expect(ids(queryCatalog(images, { editedOnly: true }))).toEqual(['exposure', 'curve', 'tone']);
  expect(ids(queryCatalog(images, { editedOnly: true, kinds: [kind ?? 'original'], query: 'curve' }))).toEqual(['curve']);
  expect(queryCatalog(images, { editedOnly: true, kinds: [kind === 'hdr' ? 'noise' : 'hdr'] })).toEqual([]);
});

it('defaults to newest import first, preserving catalog order for ties without mutation', () => {
  const images = [photo('old', { created_at: '2020-01-01T00:00:00Z' }), photo('z'), photo('a')];
  const snapshot = structuredClone(images);
  expect(ids(queryCatalog(images))).toEqual(['z', 'a', 'old']);
  expect(images).toEqual(snapshot);
  expect(queryCatalog(images)[0]).toBe(images[1]);
});
