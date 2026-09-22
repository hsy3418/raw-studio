import { expect, it } from 'vitest';
import { queryCatalog } from './library-query';
import { defaults, type ImageRecord } from './types';
const photos: ImageRecord[] = Array.from({ length: 7 }, (_, index) => ({ id: String(index), filename: `photo${index}.CR2`, width: 100, height: 100, is_raw: true, created_at: '', adjustments: defaults(),
  ...(index ? { review: { flag: index % 2 ? 'picked' as const : 'rejected' as const, rating: (index - 1) as 0 | 1 | 2 | 3 | 4 | 5 } } : {}) }));
it.each(['1', '2', '3', '4', '5'] as const)('filters at least %s stars across legacy and reviewed photos', rating => {
  expect(queryCatalog(photos, { rating }).map(image => image.id)).toEqual(photos.filter(image => (image.review?.rating ?? 0) >= Number(rating)).map(image => image.id));
});
it('treats absent review as unflagged and unrated without mutating records or considering them edited', () => {
  expect(queryCatalog(photos, { rating: 'unrated' }).map(image => image.id)).toEqual(['0', '1']);
  expect(queryCatalog(photos, { flag: 'unflagged' }).map(image => image.id)).toEqual(['0']);
  expect(queryCatalog(photos, { editedOnly: true })).toEqual([]);
  expect(photos[0]).not.toHaveProperty('review');
});
it('composes review with filename, kind, saved edits and stable directional sorting', () => {
  const records = [{ ...photos[6], kind: 'noise' as const, adjustments: { ...defaults('noise'), exposure: 1 } }, { ...photos[6], id: 'second', kind: 'noise' as const, adjustments: { ...defaults('noise'), exposure: 1 } }, ...photos];
  expect(queryCatalog(records, { query: 'photo6', kinds: ['noise'], editedOnly: true, rating: '5', flag: 'rejected', sort: 'rating', direction: 'desc' }).map(image => image.id)).toEqual(['6', 'second']);
  expect(queryCatalog(photos, { sort: 'flag', direction: 'asc' }).map(image => image.id)).toEqual(['0', '1', '3', '5', '2', '4', '6']);
  expect(queryCatalog(photos, { sort: 'flag', direction: 'desc' }).map(image => image.id)).toEqual(['2', '4', '6', '1', '3', '5', '0']);
});
