import { defaults, type Adjustments, type ImageRecord } from './types';

export interface TransferCategories {
  exposure: Pick<Adjustments, 'exposure'>;
  light: Pick<Adjustments, 'contrast' | 'highlights' | 'shadows'>;
  white_balance: Pick<Adjustments, 'white_balance_red' | 'white_balance_blue'>;
  color: Pick<Adjustments, 'temperature' | 'tint' | 'saturation'>;
  levels: Pick<Adjustments, 'black_point' | 'white_point' | 'gamma'>;
  curve: Pick<Adjustments, 'curve'>;
  detail: Required<Pick<Adjustments, 'detail'>>;
  lens: Required<Pick<Adjustments, 'lens'>>;
  frame: Required<Pick<Adjustments, 'frame'>>;
  hdr: Pick<Adjustments, 'tone_mapping' | 'hdr_white_point'>;
}
export type TransferCategory = keyof TransferCategories;
export interface EditTransfer { format: 'raw-studio-edit-transfer'; version: 1; categories: Partial<TransferCategories> }
export interface PortablePreset { format: 'raw-studio-preset'; version: 1; name: string; transfer: EditTransfer }
export interface PresetRecord extends PortablePreset { id: string; revision: number; created_at: string; updated_at: string }
export interface EditTarget { record_token?: string; id: string; filename: string; generation: string | null }
export interface SaveGuard { expected_record_token?: string; expected_generation: string | null; expected_adjustments: Adjustments }
export interface ApplyEditsRequest extends SaveGuard { transfer: EditTransfer; base_adjustments: Adjustments }
export interface ApplyEditsResponse { image: ImageRecord; changed: boolean }

/** A private deep copy: clipboard edits must never share mutable history groups. */
export function transferFromAdjustments(adjustments: Adjustments, kind?: ImageRecord['kind']): EditTransfer {
  const a = { ...defaults(kind), ...structuredClone(adjustments) };
  return { format: 'raw-studio-edit-transfer', version: 1, categories: {
    exposure: { exposure: a.exposure }, light: { contrast: a.contrast, highlights: a.highlights, shadows: a.shadows },
    white_balance: { white_balance_red: a.white_balance_red, white_balance_blue: a.white_balance_blue },
    color: { temperature: a.temperature, tint: a.tint, saturation: a.saturation },
    levels: { black_point: a.black_point, white_point: a.white_point, gamma: a.gamma }, curve: { curve: a.curve },
    detail: { detail: a.detail! }, lens: { lens: a.lens! }, frame: { frame: a.frame! },
    ...(kind === 'hdr' ? { hdr: { tone_mapping: a.tone_mapping, hdr_white_point: a.hdr_white_point } } : {}),
  } };
}
