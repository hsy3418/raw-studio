import type { RemoveRequest } from './trash-types';
export interface PendingRemoval extends RemoveRequest { image_id: string; filename: string }
const KEY = 'raw-studio.pending-removals';
const trackingError = () => new Error('Pending removal tracking is invalid or unavailable. New removals are blocked. Do not resend uncertain removals; inspect Recently removed and ask the operator to recover tracking before clearing storage.');
export function pendingRemovals(): PendingRemoval[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(value) || value.length > 1000 || value.some(item => !item || typeof item.image_id !== 'string' || typeof item.filename !== 'string' || typeof item.expected_record_token !== 'string' || typeof item.expected_generation !== 'string' || typeof item.removal_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.removal_id))) throw trackingError();
    return value;
  } catch { throw trackingError(); }
}
function writeTracking(pending: PendingRemoval[]) {
  try { sessionStorage.setItem(KEY, JSON.stringify(pending)); }
  catch { throw trackingError(); }
}
export function retainRemoval(item: PendingRemoval) {
  const pending = pendingRemovals();
  if (pending.length >= 1000) throw new Error('Pending removal tracking is full. Check existing removal status first; ask the operator if it cannot be resolved.');
  writeTracking([...pending, item]);
}
export function finishRemoval(id: string) {
  writeTracking(pendingRemovals().filter(item => item.removal_id !== id));
}
