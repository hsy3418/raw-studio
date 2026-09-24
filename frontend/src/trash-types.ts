import type { ImageRecord } from './types';
export interface RemovedEntry {
  removal_id: string; image_id: string; image: ImageRecord | null;
  removed_at: string; managed_bytes: number | null;
  state: 'removed' | 'pending' | 'recovery_required' | 'delete_failed'; error?: string;
}
export interface RemovalStatus {
  removal_id: string; image_id: string;
  state: 'pending' | 'removed' | 'restored' | 'deleted' | 'failed' | 'recovery_required' | 'delete_failed';
  entry?: RemovedEntry; error?: string;
}
export interface RemoveRequest { removal_id: string; expected_generation: string; expected_record_token: string }
export interface RemovedListing {
  items: RemovedEntry[]; total: number; managed_bytes: number;
  receipt_count: number; receipt_limit: number; accounting_complete: boolean; recovery_overflow?: boolean;
}
