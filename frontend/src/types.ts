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
export interface Crop { x: number; y: number; width: number; height: number }
export type Aspect = 'free' | 'original' | '1:1' | '3:2' | '2:3' | '4:3' | '3:4' | '16:9' | '9:16';
export interface Frame { rotation: 0 | 90 | 180 | 270; flip_horizontal: boolean; flip_vertical: boolean; straighten: number; crop: Crop; aspect: Aspect }
export const identityFrame = (): Frame => ({ rotation: 0, flip_horizontal: false, flip_vertical: false, straighten: 0, crop: { x: 0, y: 0, width: 1, height: 1 }, aspect: 'free' });
export interface LensProfile { id: string; label: string; distortion: boolean; vignetting: boolean; tca: boolean }
export interface LensProfiles {
  status: 'ready' | 'unsupported'; reason: string | null;
  camera: string | null; lens: string | null; focal_length: number | null; aperture: number | null;
  matched_profile: string | null; profiles: LensProfile[];
}
export interface Lens { profile: string | null; distortion: boolean; vignetting: boolean; tca: boolean }
export const identityLens = (): Lens => ({ profile: null, distortion: false, vignetting: false, tca: false });
export interface Detail { luminance: number; color: number; sharpening: number }
export const identityDetail = (): Detail => ({ luminance: 0, color: 0, sharpening: 0 });
interface LocalMaskBase {
  id: string; name: string; enabled: boolean; inverted: boolean;
  exposure: number;
}
export type GradientMask = LocalMaskBase & { start: Point; end: Point } & ({ kind: 'linear' } | { kind: 'radial'; feather: number });
export interface BrushStroke { operation: 'add' | 'erase'; radius: number; feather: number; points: Point[] }
export interface BrushMask extends LocalMaskBase { kind: 'brush'; strokes: BrushStroke[] }
export type LocalMask = GradientMask | BrushMask;
export interface LocalMasks { version: 1; items: LocalMask[] }
export const identityLocalMasks = (): LocalMasks => ({ version: 1, items: [] });
export interface Adjustments {
  local_masks?: LocalMasks;
  detail?: Detail;
  lens?: Lens;
  frame?: Frame;
  white_balance_red: number; white_balance_blue: number;
  highlights: number; shadows: number;
  exposure: number; contrast: number; temperature: number; tint: number;
  saturation: number; black_point: number; white_point: number; gamma: number;
  curve: Point[]; tone_mapping: 'none' | 'reinhard'; hdr_white_point: number;
}
export type Scalar = Exclude<keyof Adjustments, 'curve' | 'tone_mapping' | 'frame' | 'lens' | 'detail' | 'local_masks'>;
export interface FolderPlace { id: string; name: string; path: string }
export interface FolderBrowserListing {
  place: FolderPlace; directory: string; entries: { name: string; directory: string }[];
  total: number; truncated: boolean; skipped_unsupported_names: number;
}
export interface FolderRoot { id: string; name: string; path: string; status: 'online' | 'offline' }

export interface FolderEntry { name: string; relative_path: string; kind: 'directory' | 'image'; image_id: string | null }
export interface FolderListing { folder: FolderRoot; directory: string; entries: FolderEntry[]; total: number; truncated: boolean; skipped_unsupported_names?: number }

export interface Review { rating: 0 | 1 | 2 | 3 | 4 | 5; flag: 'unflagged' | 'picked' | 'rejected' }
export type ReviewPatch = Partial<Review>;
export const recordToken = (image: ImageRecord): string => image.record_token ?? image.source?.generation ?? image.id;
export interface ImageRecord {
  record_token?: string;
  review?: Review;
  source?: { kind: 'linked'; folder_id: string; relative_path: string; generation?: string };
  id: string; filename: string; width: number; height: number; is_raw: boolean;
  created_at: string; captured_at?: string | null; adjustments: Adjustments;
  kind?: 'original' | 'hdr' | 'focus' | 'noise'; exposure_ev?: number | null;
  hdr?: { warnings?: string[]; [key: string]: unknown };
  focus?: { warnings?: string[]; [key: string]: unknown };
  noise?: { image_ids?: string[]; reference_id?: string; align?: boolean; algorithm?: string; alignment?: Record<string, unknown>; warnings?: string[]; [key: string]: unknown };
}
export interface Preview {
  image: string; width: number; height: number;
  output_width?: number; output_height?: number;
  histogram: { red: number[]; green: number[]; blue: number[]; luminance: number[] };
  clipping: { shadows: number; highlights: number };
}
export interface WhiteBalanceRequest { frame: Frame; lens?: Lens; x: number; y: number }
export interface WhiteBalanceSample {
  white_balance_red: number; white_balance_blue: number;
  sample_rgb: [number, number, number]; sample_count: number; basis: 'decoded-linear-srgb';
}
export interface Health { status: string; raw_supported: boolean; version: string }
/** Strict full-resolution OUTPUT-pixel region request body from the inspection contract. */
export interface DetailRequest { adjustments: Adjustments; before: boolean; x: number; y: number; width: number; height: number }
export interface DetailRegion {
  image: string; x: number; y: number; width: number; height: number;
  output_width: number; output_height: number; source_width: number; source_height: number;
  representation: 'edited' | 'before';
}
export const defaults = (kind?: ImageRecord['kind']): Adjustments => ({
  frame: identityFrame(), lens: identityLens(), detail: identityDetail(), local_masks: identityLocalMasks(),
  white_balance_red: 1, white_balance_blue: 1, highlights: 0, shadows: 0,
  tone_mapping: kind === 'hdr' ? 'reinhard' : 'none', hdr_white_point: 4,
  exposure: 0, contrast: 0, temperature: 0, tint: 0, saturation: 0,
  black_point: 0, white_point: 1, gamma: 1, curve: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});
