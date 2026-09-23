import { defaults } from '../types';
import type { ExportJob, ExportRequest, ExportSettings } from '../export-types';
import type { ImageRecord } from '../types';
import { exportNames, exportDimensions } from '../export-settings';
export function completedExport(request: ExportRequest, images: ImageRecord[]): ExportJob {
  const names = exportNames(request.items.map(item => images.find(image => image.id === item.image_id)!.filename), request.settings.format);
  const items = request.items.map((item, n) => {
    const image = images.find(image => image.id === item.image_id)!;
    const id = `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
    return { id, image_id: item.image_id, filename: image.filename, output_name: names[n], ...exportDimensions(image.width, image.height, item.adjustments.frame, request.settings.resize), edit_source: item.edit_source, status: 'succeeded' as const, error: null, bytes: 12, download_url: `/api/export/jobs/${jid}/files/${id}` };
  });
  return job({ client_request_id: request.client_request_id, status: 'succeeded', stage: 'completed', settings: request.settings, items, counts: { total: items.length, completed: items.length, succeeded: items.length, failed: 0, cancelled: 0, skipped: 0 } });
}
export const rid = '11111111-1111-4111-8111-111111111111';
export const jid = '22222222-2222-4222-8222-222222222222';
export const iid = '33333333-3333-4333-8333-333333333333';
export const imageId = '44444444-4444-4444-8444-444444444444';
export const settings: ExportSettings = { format: 'png', quality: 95, resize: { mode: 'original' }, profile: 'srgb', metadata: 'strip', naming: 'source-edited' };
export const request: ExportRequest = { client_request_id: rid, settings, items: [{ image_id: imageId, expected_generation: null, adjustments: defaults(), edit_source: 'current' }] };
export const job = (patch: Partial<ExportJob> = {}): ExportJob => ({ id: jid, client_request_id: rid, status: 'queued', stage: 'queued', current_item_id: null, cancel_requested: false, created_at: '2026-01-01T00:00:00Z', expires_at: null, settings, counts: { total: 1, completed: 0, succeeded: 0, failed: 0, cancelled: 0, skipped: 0 }, items: [{ id: iid, image_id: imageId, filename: 'photo.CR2', output_name: 'photo-edited.png', width: 100, height: 80, edit_source: 'current', status: 'pending', error: null, bytes: null, download_url: null }], archive: { status: 'not_needed', url: null, bytes: null, error: null }, ...patch });
