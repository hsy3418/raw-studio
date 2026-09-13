import { isOriginal } from './focus';
import type { HDRRequest, ImageRecord } from './types';

/** Validate without coercing missing EVs to zero or inferring bracket spacing. */
export function validateHDR(request: HDRRequest, images: ImageRecord[]): string | null {
  const { image_ids: ids, exposure_evs: evs, reference_id: reference } = request;
  if (ids.length < 2 || ids.length > 7 || new Set(ids).size !== ids.length) return 'Choose 2–7 unique imported originals.';
  if (ids.some((id) => !images.some((image) => image.id === id && isOriginal(image)))) return 'Only available imported originals can be merged.';
  if (evs.length !== ids.length || evs.some((value) => !Number.isFinite(value))) return 'Enter a finite EV for every selected frame. No exposures are guessed.';
  if (evs.some((value) => value < -30 || value > 30)) return 'Exposure EV must be between −30 and 30.';
  const span = Math.max(...evs) - Math.min(...evs);
  if (span < 0.5 || span > 16) return 'Exposure span must be between 0.5 and 16 stops.';
  if (!ids.includes(reference)) return 'Choose a selected frame as the reference.';
  return null;
}
