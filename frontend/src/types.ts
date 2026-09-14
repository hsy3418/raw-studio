export interface NoiseRequest { image_ids: string[]; reference_id: string; align: boolean }
export type NoiseJob = HDRJob;
export interface FocusRequest { image_ids: string[]; reference_id: string; align: boolean }
export type FocusJob = HDRJob;
export interface HDRRequest {
  image_ids: string[]; exposure_evs: number[]; reference_id: string;
  align: boolean; deghost: 'off' | 'reference';
}
export interface HDRJob {
  id: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress: number; stage: string; result_id: string | null; error: string | null;
}
export interface Point { x: number; y: number }
export interface Adjustments {
  exposure: number; contrast: number; temperature: number; tint: number;
  saturation: number; black_point: number; white_point: number; gamma: number;
  curve: Point[]; tone_mapping: 'none' | 'reinhard'; hdr_white_point: number;
}
export type Scalar = Exclude<keyof Adjustments, 'curve' | 'tone_mapping'>;
export interface ImageRecord {
  id: string; filename: string; width: number; height: number; is_raw: boolean;
  created_at: string; captured_at?: string | null; adjustments: Adjustments;
  kind?: 'original' | 'hdr' | 'focus' | 'noise'; exposure_ev?: number | null;
  hdr?: { warnings?: string[]; [key: string]: unknown };
  focus?: { warnings?: string[]; [key: string]: unknown };
  noise?: { image_ids?: string[]; reference_id?: string; align?: boolean; algorithm?: string; alignment?: Record<string, unknown>; warnings?: string[]; [key: string]: unknown };
}
export interface Preview {
  image: string; width: number; height: number;
  histogram: { red: number[]; green: number[]; blue: number[]; luminance: number[] };
  clipping: { shadows: number; highlights: number };
}
export interface Health { status: string; raw_supported: boolean; version: string }
export const defaults = (kind?: ImageRecord['kind']): Adjustments => ({
  tone_mapping: kind === 'hdr' ? 'reinhard' : 'none', hdr_white_point: 4,
  exposure: 0, contrast: 0, temperature: 0, tint: 0, saturation: 0,
  black_point: 0, white_point: 1, gamma: 1, curve: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});
