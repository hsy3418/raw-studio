import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ExportProgress } from './ExportProgress';
import type { ExportItem, ExportJob } from './export-types';
import { defaultExportSettings } from './export-settings';
import './test/dialog';

const JOB = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const item = (patch: Partial<ExportItem> = {}): ExportItem => ({ id: ITEM, image_id: 'photo-a', filename: 'Landscape.CR2', output_name: 'Landscape-edited.jpg', width: 6000, height: 4000, edit_source: 'current', status: 'running', error: null, bytes: null, download_url: null, ...patch });
const job = (patch: Partial<ExportJob> = {}): ExportJob => ({ id: JOB, client_request_id: 'request', status: 'running', stage: 'Decoding', current_item_id: ITEM, cancel_requested: false, created_at: '2026-09-22T07:00:00Z', expires_at: null, settings: defaultExportSettings(), counts: { total: 1, completed: 0, succeeded: 0, failed: 0, cancelled: 0, skipped: 0 }, items: [item()], archive: { status: 'not_needed', url: null, bytes: null, error: null }, ...patch });
const props = (value: ExportJob | null = job()) => ({ job: value, busy: false, error: null, cancelling: false, onCancel: vi.fn(), onRetryStatus: vi.fn(), onRetryArchive: vi.fn(), onDiscard: vi.fn(), onClose: vi.fn() });

it('offers one explicit native image link with authoritative name, expiry, and no browser-save claim', async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  const url = `/api/export/jobs/${JOB}/files/${ITEM}`;
  const value = job({ status: 'succeeded', stage: 'Finished', current_item_id: null, expires_at: '2026-09-22T08:00:00Z', counts: { total: 1, completed: 1, succeeded: 1, failed: 0, cancelled: 0, skipped: 0 }, items: [item({ status: 'succeeded', download_url: url, bytes: 123 })] });
  render(<ExportProgress {...props(value)} />);
  const link = screen.getByRole('link', { name: 'Download image' });
  expect(link).toHaveAttribute('href', url);
  expect(link).toHaveAttribute('download', 'Landscape-edited.jpg');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(click).not.toHaveBeenCalled();
  expect(screen.getByText('1 prepared · 0 failed · 0 cancelled · 0 skipped')).toBeVisible();
  expect(screen.getByText(/Your browser chooses/)).toHaveTextContent(/cannot inspect or overwrite/);
  expect(screen.getByText(/Temporary local-service results/)).toHaveTextContent(/2026-09-22T08:00:00Z/);
  expect(screen.queryByRole('button', { name: 'Cancel export' })).not.toBeInTheDocument();
  link.addEventListener('click', event => event.preventDefault());
  await userEvent.setup().click(link);
  expect(screen.getByText(/A download click does not confirm/)).toBeVisible();
  expect(screen.queryByText(/saved to|download complete/i)).not.toBeInTheDocument();
});

it.each(['partial', 'cancelled'] as const)('keeps %s honest with exact ZIP and successful individual links only', status => {
  const url = `/api/export/jobs/${JOB}/files/${ITEM}`;
  const value = job({ status, current_item_id: null, counts: { total: 4, completed: 4, succeeded: 1, failed: 1, cancelled: 1, skipped: 1 }, items: [item({ status: 'succeeded', download_url: url }), item({ id: 'b', filename: 'bad.CR2', status: 'failed', error: 'Source changed' }), item({ id: 'c', filename: 'cancel.CR2', status: 'cancelled' }), item({ id: 'd', filename: 'skip.CR2', status: 'skipped' })], archive: { status: 'ready', url: `/api/export/jobs/${JOB}/archive`, bytes: 1234, error: null } });
  render(<ExportProgress {...props(value)} />);
  expect(screen.getByText(status === 'partial' ? 'Export partially prepared' : 'Export cancelled')).toBeVisible();
  expect(screen.getByText('1 prepared · 1 failed · 1 cancelled · 1 skipped')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Download ZIP' })).toHaveAttribute('href', `/api/export/jobs/${JOB}/archive`);
  expect(screen.getByRole('link', { name: 'Download Landscape-edited.jpg' })).toHaveAttribute('href', url);
  expect(screen.getByRole('link', { name: 'Download Landscape-edited.jpg' })).toHaveAttribute('download', 'Landscape-edited.jpg');
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.queryByRole('link', { name: 'Download image' })).not.toBeInTheDocument();
  expect(screen.getByText('Source changed')).toBeVisible();
  expect(screen.getByText(/ZIP contains only successfully prepared/)).toBeVisible();
  expect(screen.queryByText('Export prepared')).not.toBeInTheDocument();
});

it('keeps unknown/loading/retry status distinct from failure and retains the last reported job', () => {
  const p = props(null); const ui = render(<ExportProgress {...p} busy />);
  expect(screen.getByText('Loading export status…')).toBeVisible();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancel export' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Discard prepared files' })).not.toBeInTheDocument();
  ui.rerender(<ExportProgress {...p} busy error="Service unreachable" />);
  expect(screen.getByRole('alert')).toHaveTextContent(/Status unavailable.*Service unreachable/);
  expect(screen.getByText(/may still be running/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Retry status' }));
  expect(p.onRetryStatus).toHaveBeenCalledOnce();
  expect(screen.queryByText('Export failed')).not.toBeInTheDocument();
  ui.rerender(<ExportProgress {...p} job={job()} error="Service unreachable" />);
  expect(screen.getByText('Last reported: Export running')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Cancel export' })).toBeEnabled();
  expect(screen.queryAllByRole('link')).toHaveLength(0);
});

it.each(['Export was not accepted: retained result quota', 'Prepared files discarded.', 'Export is no longer available.', 'Export cancelled before admission.'])('shows a terminal no-job state without fictional work or ineffective retry: %s', error => {
  render(<ExportProgress {...props(null)} error={error} />);
  expect(screen.getByText(error)).toBeVisible();
  expect(screen.queryByText(/may still be running|Status unavailable|Loading export/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry status' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Cancel export' })).not.toBeInTheDocument();
});
it.each([
  'https://outside.test/file.jpg', '//outside.test/file.jpg', 'javascript:alert(1)', 'data:image/png;base64,AA',
  'blob:http://localhost/fake', '/api/export/jobs/other/files/other', `/api/export/jobs/${JOB}/files/${ITEM}?redirect=elsewhere`,
  `/api/export/jobs/${JOB}/files/${ITEM}#fragment`, `/api/export/jobs/${JOB}/files/../archive`,
  ` /api/export/jobs/${JOB}/files/${ITEM}`, `/api/export/jobs/${JOB}/files/${ITEM}\n`,
])('never exposes an unsafe or mismatched backend attachment URL: %s', download_url => {
  render(<ExportProgress {...props(job({ status: 'succeeded', items: [item({ status: 'succeeded', download_url })] }))} />);
  expect(screen.queryAllByRole('link')).toHaveLength(0);
  expect(screen.getByText(/Download link unavailable/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Retry status' })).toBeEnabled();
});

it('accepts the exact same-origin absolute attachment URL without rewriting it', () => {
  const download_url = `${window.location.origin}/api/export/jobs/${JOB}/files/${ITEM}`;
  render(<ExportProgress {...props(job({ status: 'succeeded', items: [item({ status: 'succeeded', download_url })] }))} />);
  expect(screen.getByRole('link', { name: 'Download image' })).toHaveAttribute('href', download_url);
});

it.each(['failed', 'cancelled'] as const)('retries only %s ZIP work, preserves files, and fences repeated unsafe actions', archiveStatus => {
  const value = job({ status: 'partial', counts: { total: 2, completed: 2, succeeded: 1, failed: 1, cancelled: 0, skipped: 0 }, items: [item({ status: 'succeeded', download_url: `/api/export/jobs/${JOB}/files/${ITEM}` }), item({ id: 'b', status: 'failed' })], archive: { status: archiveStatus, url: null, bytes: null, error: 'ZIP quota exceeded' } });
  const p = props(value); const ui = render(<ExportProgress {...p} />);
  expect(screen.getByText('ZIP quota exceeded')).toBeVisible();
  expect(screen.getByText(/Retry ZIP rebuilds only the archive/)).toBeVisible();
  const retry = screen.getByRole('button', { name: 'Retry ZIP' });
  fireEvent.click(retry); fireEvent.click(retry);
  expect(p.onRetryArchive).toHaveBeenCalledOnce(); expect(p.onCancel).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Download Landscape-edited.jpg' })).toBeVisible();
  ui.rerender(<ExportProgress {...p} busy job={{ ...value, archive: { ...value.archive, status: 'running' } }} />);
  expect(screen.queryByRole('button', { name: 'Retry ZIP' })).not.toBeInTheDocument();
  expect(screen.getByText('ZIP: Preparing')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Hide progress' })).toBeEnabled();
  ui.unmount();
  const active = props(); render(<ExportProgress {...active} />);
  const cancel = screen.getByRole('button', { name: 'Cancel export' });
  fireEvent.click(cancel); fireEvent.click(cancel);
  expect(active.onCancel).toHaveBeenCalledOnce();
  expect(cancel).toBeDisabled();
});

it.each([
  ['running', 'failed', 1], ['failed', 'failed', 0], ['succeeded', 'ready', 1], ['succeeded', 'pending', 1], ['succeeded', 'running', 1], ['succeeded', 'not_needed', 1],
] as const)('does not offer Retry ZIP for %s / %s / %s successes', (status, archiveStatus, succeeded) => {
  render(<ExportProgress {...props(job({ status, counts: { total: 2, completed: 2, succeeded, failed: 2 - succeeded, cancelled: 0, skipped: 0 }, archive: { status: archiveStatus, url: null, bytes: null, error: null } }))} />);
  expect(screen.queryByRole('button', { name: 'Retry ZIP' })).not.toBeInTheDocument();
});

it('requires a named, keyboard-safe discard confirmation and never discards active work', async () => {
  const p = props(job({ status: 'succeeded', current_item_id: null, counts: { total: 1, completed: 1, succeeded: 1, failed: 0, cancelled: 0, skipped: 0 }, items: [item({ status: 'succeeded' })] }));
  const ui = render(<ExportProgress {...p} />); const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Discard prepared files' }));
  const confirmation = screen.getByRole('dialog', { name: 'Discard prepared files?' });
  expect(within(confirmation).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(within(confirmation).getByText('Landscape-edited.jpg')).toBeVisible();
  expect(within(confirmation).getByText(/Original photographs and edits are unchanged/)).toBeVisible();
  expect(p.onDiscard).not.toHaveBeenCalled();
  fireEvent(confirmation, new Event('cancel', { cancelable: true }));
  expect(screen.getByRole('dialog', { name: 'Export progress' })).toBeVisible();
  expect(p.onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Discard prepared files' }));
  const discard = within(screen.getByRole('dialog', { name: 'Discard prepared files?' })).getByRole('button', { name: 'Discard prepared files' });
  fireEvent.click(discard); fireEvent.click(discard);
  expect(p.onDiscard).toHaveBeenCalledOnce();
  ui.rerender(<ExportProgress {...p} job={job()} />);
  expect(screen.queryByRole('button', { name: 'Discard prepared files' })).not.toBeInTheDocument();
});

it('names the current photograph in a 200-item list without inventing completion and allows cancellation recovery', () => {
  const items = Array.from({ length: 200 }, (_, index) => item({ id: `item-${index}`, filename: `photo-${index}.CR2`, status: index === 199 ? 'running' : 'pending' }));
  const value = job({ items, current_item_id: 'item-199', counts: { total: 200, completed: 0, succeeded: 0, failed: 0, cancelled: 0, skipped: 0 } });
  const p = props(value); const ui = render(<ExportProgress {...p} />);
  expect(screen.getByText('Current photograph: photo-199.CR2')).toBeVisible();
  expect(within(screen.getByRole('list', { name: 'Export outcomes' })).getAllByRole('listitem')).toHaveLength(200);
  expect(screen.getByText('0 / 200 processed')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel export' }));
  ui.rerender(<ExportProgress {...p} busy cancelling />);
  ui.rerender(<ExportProgress {...p} error="Cancellation could not be confirmed" />);
  expect(screen.getByRole('button', { name: 'Cancel export' })).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Cancellation could not be confirmed');
  expect(screen.queryByText('Export failed')).not.toBeInTheDocument();
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(p.onClose).toHaveBeenCalledOnce(); expect(p.onCancel).toHaveBeenCalledOnce();
});

it.each(['pending', 'running', 'failed', 'cancelled', 'skipped'] as const)('never turns a %s photo into success just because it carries a URL', status => {
  render(<ExportProgress {...props(job({ items: [item({ status, download_url: `/api/export/jobs/${JOB}/files/${ITEM}` })] }))} />);
  expect(screen.queryAllByRole('link')).toHaveLength(0);
  expect(screen.queryByText('Prepared')).not.toBeInTheDocument();
});

it('rejects a cross-origin ZIP without hiding usable same-job image attachments', () => {
  const value = job({ status: 'partial', items: [item({ status: 'succeeded', download_url: `/api/export/jobs/${JOB}/files/${ITEM}` }), item({ id: 'b', status: 'failed' })], archive: { status: 'ready', url: 'https://outside.test/archive', bytes: 3, error: null } });
  render(<ExportProgress {...props(value)} />);
  expect(screen.queryByRole('link', { name: 'Download ZIP' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Download Landscape-edited.jpg' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Retry status' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Retry ZIP' })).not.toBeInTheDocument();
});

it('shows real stage and completed-item counts while Hide and cancellation stay outside the scroller', () => {
  const p = props(); const ui = render(<ExportProgress {...p} />);
  expect(screen.getByRole('dialog', { name: 'Export progress' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Hide progress' })).toHaveFocus();
  expect(screen.getByText('Decoding')).toBeVisible();
  expect(screen.getByText('0 / 1 processed')).toBeVisible();
  expect(screen.getByRole('progressbar', { name: 'Photographs processed' })).toHaveAttribute('value', '0');
  const list = screen.getByRole('list', { name: 'Export outcomes' });
  expect(within(list).getByText('Landscape.CR2')).toBeVisible();
  expect(within(list).getByText('Processing')).toBeVisible();
  expect(screen.queryAllByRole('link')).toHaveLength(0);
  const cancel = screen.getByRole('button', { name: 'Cancel export' });
  expect(cancel.closest('.export-body')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hide progress' }));
  expect(p.onClose).toHaveBeenCalledOnce(); expect(p.onCancel).not.toHaveBeenCalled();
  fireEvent.click(cancel); expect(p.onCancel).toHaveBeenCalledOnce();
  ui.rerender(<ExportProgress {...p} job={job({ cancel_requested: true })} cancelling />);
  expect(screen.getByText(/Cancellation requested/)).toHaveTextContent(/native.*may.*finish/i);
  expect(screen.getByRole('button', { name: 'Cancel export' })).toBeDisabled();
  expect(screen.queryByText('Export cancelled')).not.toBeInTheDocument();
});
