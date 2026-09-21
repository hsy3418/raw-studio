import type { ImageRecord } from './types';

export function mergeEligibility(ids: string[], images: ImageRecord[]) {
  const records = new Map(images.map(image => [image.id, image]));
  const selected = ids.map(id => records.get(id));
  const first = selected[0];
  const reason = ids.length < 2 ? 'Select at least two originals to merge.'
    : selected.some(image => !image || (image.kind && image.kind !== 'original')) ? 'Select originals only; derived photographs cannot be merged.'
    : selected.some(image => image!.width !== first!.width || image!.height !== first!.height) ? 'Select originals with matching oriented dimensions.'
    : ids.length > 12 ? 'Select at most 12 originals (HDR supports 2–7; focus and noise 2–12).'
    : null;
  return { reason, hdr: !reason && ids.length <= 7, focus: !reason, noise: !reason };
}

export interface LibrarySelection {
  ids: string[];
  primaryId: string | null;
  anchorId: string | null;
}
export interface SelectionGesture { toggle?: boolean; range?: boolean; focusOnly?: boolean }
export const emptySelection: LibrarySelection = { ids: [], primaryId: null, anchorId: null };

export function reconcileSelection(state: LibrarySelection, order: string[], resetAnchor = false): LibrarySelection {
  const visible = new Set(order), selected = new Set(state.ids);
  return {
    ids: order.filter(id => selected.has(id)),
    primaryId: state.primaryId && visible.has(state.primaryId) ? state.primaryId : null,
    anchorId: !resetAnchor && state.anchorId && visible.has(state.anchorId) ? state.anchorId : null,
  };
}

export function selectPhotograph(state: LibrarySelection, order: string[], id: string, gesture: SelectionGesture = {}): LibrarySelection {
  if (!order.includes(id)) return state;
  if (gesture.focusOnly) return { ...state, primaryId: id };
  const anchorId = gesture.range && state.anchorId && order.includes(state.anchorId) ? state.anchorId : id;
  let selected = new Set(gesture.toggle ? state.ids : []);
  if (gesture.range) {
    const start = order.indexOf(anchorId), end = order.indexOf(id);
    for (const value of order.slice(Math.min(start, end), Math.max(start, end) + 1)) selected.add(value);
  } else if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  return { ids: order.filter(value => selected.has(value)), primaryId: id, anchorId };
}
