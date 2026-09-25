import type { Adjustments } from './types';

export interface ExportSettings {
  format: 'jpeg' | 'png'; quality: number;
  resize: { mode: 'original' } | { mode: 'long_edge'; long_edge: number } | { mode: 'fit_box'; width: number; height: number };
  profile: 'srgb'; metadata: 'strip'; naming: 'source-edited';
}
export interface ExportTarget {
  image_id: string; expected_record_token?: string; expected_generation: string | null; filename: string; width: number; height: number;
  current_adjustments: Adjustments; saved_adjustments: Adjustments; current_unsaved: boolean;
}
export interface ExportRequest {
  client_request_id: string;
  items: { image_id: string; expected_record_token?: string; expected_generation: string | null; adjustments: Adjustments; edit_source: 'current' | 'saved' }[];
  settings: ExportSettings;
}
export interface ExportItem {
  id: string; image_id: string; filename: string; output_name: string; width: number | null; height: number | null;
  edit_source: 'current' | 'saved'; status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped';
  error: string | null; bytes: number | null; download_url: string | null;
}
export interface ExportRequestCancellation {
  request_id: string; cancelled: true; job: ExportJob | null;
}
export interface ExportJob {
  id: string; client_request_id: string; status: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
  stage: string; current_item_id: string | null; cancel_requested: boolean; created_at: string; expires_at: string | null;
  settings: ExportSettings; counts: { total: number; completed: number; succeeded: number; failed: number; cancelled: number; skipped: number };
  items: ExportItem[];
  archive: { status: 'not_needed' | 'pending' | 'running' | 'ready' | 'failed' | 'cancelled'; url: string | null; bytes: number | null; error: string | null };
}
