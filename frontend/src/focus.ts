import type { FocusRequest, ImageRecord } from './types';

export const isOriginal = (image: ImageRecord) => !image.kind || image.kind === 'original';

export function validateFocus(request: FocusRequest, images: ImageRecord[]): string | null {
  const { image_ids: ids, reference_id: reference, align } = request;
  if (ids.length < 2 || ids.length > 12 || new Set(ids).size !== ids.length) return 'Choose 2–12 unique imported originals.';
  const selected = ids.map(id => images.find(image => image.id === id && isOriginal(image)));
  if (selected.some(image => !image)) return 'Only available imported originals can be stacked.';
  if (!ids.includes(reference)) return 'Choose a selected frame as the reference.';
  if (selected.some(image => image!.width !== selected[0]!.width || image!.height !== selected[0]!.height)) return 'Focus frames must have matching oriented dimensions.';
  if (typeof align !== 'boolean') return 'Choose whether to align the frames.';
  return null;
}
