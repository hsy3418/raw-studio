import type { Adjustments, ImageRecord } from './types';

/** Caller-owned, deep-copied entry snapshot; comparison never saves or edits it. */
export type ComparisonItem = { image: ImageRecord; adjustments: Adjustments; editState: 'saved' | 'unsaved' };
export interface ComparisonProps {
  items: readonly [ComparisonItem, ComparisonItem];
  onClose: () => void;
  onEdit: (id: string) => Promise<boolean>;
  disabled: boolean;
  error?: string | null;
}
