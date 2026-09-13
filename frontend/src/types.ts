export interface Point { x: number; y: number }
export interface Adjustments {
  exposure: number; contrast: number; temperature: number; tint: number;
  saturation: number; black_point: number; white_point: number; gamma: number;
  curve: Point[];
}
export type Scalar = Exclude<keyof Adjustments, 'curve'>;
export interface ImageRecord {
  id: string; filename: string; width: number; height: number; is_raw: boolean;
  created_at: string; adjustments: Adjustments;
}
export interface Preview {
  image: string; width: number; height: number;
  histogram: { red: number[]; green: number[]; blue: number[]; luminance: number[] };
  clipping: { shadows: number; highlights: number };
}
export interface Health { status: string; raw_supported: boolean; version: string }
export const defaults = (): Adjustments => ({
  exposure: 0, contrast: 0, temperature: 0, tint: 0, saturation: 0,
  black_point: 0, white_point: 1, gamma: 1, curve: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});
