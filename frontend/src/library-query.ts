import { defaults, type Adjustments, type ImageRecord } from './types';

export interface CatalogQuery {
  query: string;
  kinds: NonNullable<ImageRecord['kind']>[];
  sort: 'import' | 'capture' | 'filename' | 'rating' | 'flag';
  flag: 'all' | 'unflagged' | 'picked' | 'rejected';
  rating: 'all' | 'unrated' | '1' | '2' | '3' | '4' | '5';
  direction: 'asc' | 'desc';
  editedOnly: boolean;
}

/** Only saved catalog adjustments count, never a pending Develop session. */
export function hasSavedEdits(image: ImageRecord): boolean {
  const base = defaults(image.kind);
  const saved = { ...base, ...image.adjustments };
  return (Object.keys(base) as (keyof Adjustments)[]).some(key => {
    if (key === 'curve') return saved.curve.length !== base.curve.length
      || saved.curve.some((point, index) => point.x !== base.curve[index].x || point.y !== base.curve[index].y);
    if (key === 'local_masks') return (saved.local_masks?.items.length ?? 0) > 0;
    if (key === 'detail') {
      const a = saved.detail ?? base.detail!; const b = base.detail!;
      return a.luminance !== b.luminance || a.color !== b.color || a.sharpening !== b.sharpening;
    }
    if (key === 'lens') {
      const a = saved.lens ?? base.lens!; const b = base.lens!;
      return a.profile !== b.profile || a.distortion !== b.distortion || a.vignetting !== b.vignetting || a.tca !== b.tca;
    }
    if (key === 'frame') {
      const a = saved.frame ?? base.frame!; const b = base.frame!;
      return a.rotation !== b.rotation || a.straighten !== b.straighten || a.flip_horizontal !== b.flip_horizontal || a.flip_vertical !== b.flip_vertical || a.aspect !== b.aspect
        || (Object.keys(b.crop) as (keyof typeof b.crop)[]).some(edge => a.crop[edge] !== b.crop[edge]);
    }
    return saved[key] !== base[key];
  });
}
function timestamp(value: string | null | undefined): number | null {
  // Date.parse otherwise accepts non-ISO inputs and silently rolls February 30 forward.
  const parts = value?.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/);
  if (!parts) return null;
  const [, year, month, day, hour = '0', minute = '0', second = '0'] = parts;
  const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() + 1 !== Number(month)
    || calendar.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  // Deliberately retain browser-local interpretation when a camera did not record an offset.
  const time = Date.parse(value!);
  return Number.isFinite(time) ? time : null;
}

/** Query full metadata before pagination; never mutate catalog order or records. */
export function queryCatalog(images: readonly ImageRecord[], query: Partial<CatalogQuery> = {}): ImageRecord[] {
  const { sort = 'import', direction = 'desc' } = query;
  const key = (image: ImageRecord) => sort === 'rating' ? image.review?.rating ?? 0
    : sort === 'flag' ? ['unflagged', 'picked', 'rejected'].indexOf(image.review?.flag ?? 'unflagged')
    : sort === 'filename' ? image.filename.toLowerCase()
    : (sort === 'capture' ? timestamp(image.captured_at) : null) ?? timestamp(image.created_at);
  const needle = (query.query ?? '').trim().toLowerCase();
  return images.filter(image => image.filename.toLowerCase().includes(needle)
    && (!query.kinds?.length || query.kinds.includes(image.kind ?? 'original'))
    && (!query.editedOnly || hasSavedEdits(image))
    && (!query.flag || query.flag === 'all' || (image.review?.flag ?? 'unflagged') === query.flag)
    && (!query.rating || query.rating === 'all' || (query.rating === 'unrated' ? (image.review?.rating ?? 0) === 0 : (image.review?.rating ?? 0) >= Number(query.rating)))
  ).map((image, index) => ({ image, index, key: key(image) })).sort((a, b) => {
    // Missing keys remain last in either direction. Equal keys retain catalog order.
    if (a.key === null) return b.key === null ? a.index - b.index : 1;
    if (b.key === null) return -1;
    const order = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    return order * (direction === 'asc' ? 1 : -1) || a.index - b.index;
  }).map(item => item.image);
}
