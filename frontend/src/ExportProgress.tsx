import { useEffect, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import type { ExportJob } from './export-types';
import './Export.css';

export interface ExportProgressProps {
  job: ExportJob | null; busy: boolean; error: string | null; cancelling: boolean;
  onCancel: () => void; onRetryStatus: () => void; onRetryArchive: () => void;
  onDiscard: () => void; onClose: () => void;
}
const statuses = { queued: 'Export queued', running: 'Export running', succeeded: 'Export prepared', partial: 'Export partially prepared', failed: 'Export failed', cancelled: 'Export cancelled' };
const archiveStatuses = { not_needed: 'Not needed', pending: 'Waiting', running: 'Preparing', ready: 'Ready', failed: 'Failed', cancelled: 'Cancelled' };
const outcomes = { pending: 'Waiting', running: 'Processing', succeeded: 'Prepared', failed: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped' };

/** Accept only the exact resource for this job, never a redirect or arbitrary URL. */
const validDownloadUrl = (url: string | null, path: string) => url === path || url === `${window.location.origin}${path}`;
function DownloadLink({ url, path, filename, label }: { url: string | null; path: string; filename: string; label: string }) {
  if (!validDownloadUrl(url, path)) return <span>Download link unavailable. Retry status to refresh it.</span>;
  return <a href={url!} download={filename}>{label}</a>;
}

export function ExportProgress({ job, busy, error, cancelling, onCancel, onRetryStatus, onRetryArchive, onDiscard, onClose }: ExportProgressProps) {
  const basePath = job ? `/api/export/jobs/${encodeURIComponent(job.id)}` : '';
  const refreshLinks = !!job && (job.items.some(item => item.status === 'succeeded' && !validDownloadUrl(item.download_url, `${basePath}/files/${encodeURIComponent(item.id)}`)) || (job.archive.status === 'ready' && !validDownloadUrl(job.archive.url, `${basePath}/archive`)));
  const rendering = job?.status === 'queued' || job?.status === 'running';
  const archiveRunning = job?.archive.status === 'running' || job?.archive.status === 'pending';
  const active = rendering || archiveRunning;
  const [confirmJob, setConfirmJob] = useState<string | null>(null);
  const action = useRef<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => { if (!busy || !job && !cancelling) { action.current = null; setPending(null); } }, [busy, cancelling, error, job?.id, job?.cancel_requested, job?.archive.status]);
  // With no job, busy means the original request is still tracked, not a
  // control mutation. It must leave identifier cancellation/recovery reachable.
  const trackingRequest = !job && busy;
  const controlsBusy = !!job && busy;
  const disabled = controlsBusy || pending !== null;
  const run = (name: string, callback: () => void) => {
    if (controlsBusy || action.current) return;
    action.current = name; setPending(name); callback();
  };
  const retryArchive = !!job && !active && job.counts.total > 1 && job.counts.succeeded > 0 && (job.archive.status === 'failed' || job.archive.status === 'cancelled');
  const discardable = !!job && !active;
  if (job && discardable && confirmJob === job.id) return <Dialog key="discard" title="Discard prepared files?" locked={false} onClose={() => setConfirmJob(null)}>
    <div className="export-discard">
      <div className="export-actions"><button data-initial-focus onClick={() => setConfirmJob(null)}>Cancel</button></div>
      <div className="export-body">
        <p>Discard the temporary prepared files for this export of {job.counts.total} {job.counts.total === 1 ? 'photograph' : 'photographs'}?</p>
        <ul className="export-targets" aria-label="Files to discard" tabIndex={0}>{job.items.map(item => <li key={item.id}>{item.output_name}<span>{item.filename}</span></li>)}</ul>
        <p>Original photographs and edits are unchanged. Prepared image files and any ZIP will no longer be available to download. Active downloads may prevent discarding.</p>
      </div>
      <div className="export-actions"><button disabled={disabled} onClick={() => { run('discard', onDiscard); setConfirmJob(null); }}>Discard prepared files</button></div>
    </div>
  </Dialog>;
  return <Dialog key="progress" title="Export progress" locked={false} onClose={onClose}>
    <div className="export-progress">
      <div className="export-actions">
        <button data-initial-focus onClick={onClose}>Hide progress</button>
        {(active || trackingRequest) && <button disabled={disabled || cancelling || !!job?.cancel_requested} onClick={() => run('cancel', onCancel)}>Cancel export</button>}
        {discardable && <button disabled={disabled} onClick={() => setConfirmJob(job!.id)}>Discard prepared files</button>}
      </div>
      <div className="export-body">
        {trackingRequest && !error && <p role="status">Loading export status…</p>}
        {error && <p role="alert">{job || trackingRequest ? 'Status unavailable: ' : ''}{error}</p>}
        {!job && !busy && !error && <p role="status">No prepared export is available.</p>}
        {(trackingRequest || error && active) && <p>The export may still be running. Retry status or cancel the original request before starting another export; no new render is submitted here.</p>}
        {trackingRequest && cancelling && <p role="status">Cancellation requested. Waiting for the service to confirm that this request cannot start new work.</p>}
        {(trackingRequest || job && (error || refreshLinks)) && <button disabled={controlsBusy} onClick={onRetryStatus}>Retry status</button>}
        {job && <>
          <p>Download any prepared files you want to keep, then discard this export before preparing the next. Hiding progress keeps this result available.</p>
          {job.items.length > 1 && <p>ZIP: {archiveStatuses[job.archive.status]}</p>}
          {job.archive.error && <p role="alert">{job.archive.error}</p>}
          {retryArchive && <>
            <button disabled={disabled} onClick={() => run('archive', onRetryArchive)}>Retry ZIP</button>
            <p>Retry ZIP rebuilds only the archive from prepared files; photographs are not rendered again.</p>
          </>}
          <p role="status">{error ? `Last reported: ${statuses[job.status]}` : statuses[job.status]}</p>
          <p aria-live="polite">{job.stage}</p>
          {job.current_item_id && job.items.some(item => item.id === job.current_item_id) && <p>Current photograph: {job.items.find(item => item.id === job.current_item_id)!.filename}</p>}
          <p>{job.counts.completed} / {job.counts.total} processed</p>
          <p>{job.counts.succeeded} prepared · {job.counts.failed} failed · {job.counts.cancelled} cancelled · {job.counts.skipped} skipped</p>
          {job.items.length === 1 && job.items[0].status === 'succeeded' && <p><DownloadLink url={job.items[0].download_url} path={`${basePath}/files/${encodeURIComponent(job.items[0].id)}`} filename={job.items[0].output_name} label="Download image" /></p>}
          {job.items.length > 1 && <>
            {job.archive.status === 'ready' && <p><DownloadLink url={job.archive.url} path={`${basePath}/archive`} filename={`raw-studio-export-${job.id}.zip`} label="Download ZIP" /></p>}
            <p>ZIP contains only successfully prepared photographs and a manifest of all outcomes. Failed, cancelled and skipped photographs are not included as images.</p>
          </>}
          <p>Your browser chooses the download location and handles existing filenames. Raw Studio cannot inspect or overwrite destination files. Originals are never export destinations.</p>
          <p>A download click does not confirm that a file was saved by your browser.</p>
          <p>Temporary local-service results expire{job.expires_at ? ` at ${job.expires_at}` : ' after preparation'} and are lost if the service restarts.</p>
          <progress aria-label="Photographs processed" value={job.counts.completed} max={job.counts.total} />
          {(cancelling || pending === 'cancel' || job.cancel_requested) && active && <p role="status">Cancellation requested. A native operation may need to finish before export stops.</p>}
          <ul className="export-targets" aria-label="Export outcomes" tabIndex={0}>{job.items.map(item => <li key={item.id}>
            <strong>{item.filename}</strong><span>{item.output_name}</span><span>{item.width && item.height ? `${item.width} × ${item.height} px` : 'Dimensions unavailable'}</span>
            <span>{item.edit_source === 'current' ? 'Captured current edits' : 'Saved edits'}</span>
            {job.items.length > 1 && item.status === 'succeeded' && <DownloadLink url={item.download_url} path={`${basePath}/files/${encodeURIComponent(item.id)}`} filename={item.output_name} label={`Download ${item.output_name}`} />}
            <span>{outcomes[item.status]}</span>{item.error && <span>{item.error}</span>}
          </li>)}</ul>
        </>}
      </div>
    </div>
  </Dialog>;
}
