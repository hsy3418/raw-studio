import { useEffect, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import { trashApi } from './trash-api';
import { pendingRemovals, finishRemoval, type PendingRemoval } from './trash-tracking';
import type { RemovedEntry, RemovedListing, RemovalStatus } from './trash-types';
import type { ImageRecord } from './types';
import './RecentlyRemoved.css';
const message = (error: unknown) => error instanceof Error ? error.message : 'Outcome unknown. Check status before trying again.';
export function RecentlyRemoved({ busy, refreshCatalog, onShow, resultsVisible = true, onResults }: {
  resultsVisible?: boolean; onResults?: () => void;
  busy: boolean; refreshCatalog: () => Promise<ImageRecord[]>; onShow: (images: ImageRecord[]) => void;
}) {
  const [listing, setListing] = useState<RemovedListing>({ items: [], total: 0, managed_bytes: 0, receipt_count: 0, receipt_limit: 0, accounting_complete: false });
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState<PendingRemoval[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trackingWarning, setTrackingWarning] = useState<string | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const [restored, setRestored] = useState<ImageRecord[]>([]);
  const [existing, setExisting] = useState<ImageRecord[]>([]);
  const [confirmation, setConfirmation] = useState<{ kind: 'restore' | 'purge'; targets: RemovedEntry[] } | null>(null);
  const alive = useRef(true), epoch = useRef(0), reserved = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const resultPanel = useRef<HTMLElement>(null);
  useEffect(() => { if (resultsVisible && results.length && !running) resultPanel.current?.focus({ preventScroll: true }); }, [results, running, resultsVisible]);
  const disabled = busy || running || loading;
  function readTracking() {
    try { const tracked = pendingRemovals(); setPending(tracked); setTrackingWarning(null); return tracked; }
    catch (failure) {
      setTrackingWarning(`Session tracking unavailable or invalid: ${message(failure)} New removals are blocked. Existing removed photos can still be listed and restored. Do not resend uncertain removals; ask the operator to recover tracking before clearing storage.`);
      return [];
    }
  }
  async function load(page: number) {
    const token = ++epoch.current;
    setLoading(true);
    try {
      readTracking();
      const value = await trashApi.list(page, 48);
      if (!alive.current || token !== epoch.current) return;
      if (page && page >= value.total) { setOffset(Math.max(0, Math.floor((value.total - 1) / 48) * 48)); return; }
      setListing(value); setSelected(ids => ids.filter(id => value.items.some(item => item.removal_id === id)));
    } catch (failure) { if (alive.current && token === epoch.current) setError(message(failure)); }
    finally { if (alive.current && token === epoch.current) setLoading(false); }
  }
  useEffect(() => { alive.current = true; heading.current?.focus({ preventScroll: true }); return () => { alive.current = false; ++epoch.current; }; }, []);
  useEffect(() => { void load(offset); }, [offset]);
  function confirm(kind: 'restore' | 'purge') {
    if (disabled || reserved.current) return;
    const targets = listing.items.filter(item => selected.includes(item.removal_id));
    if (targets.length) setConfirmation({ kind, targets: structuredClone(targets) });
  }
  async function operate() {
    if (!confirmation || disabled || reserved.current) return;
    reserved.current = true; setRunning(true); setError(null);
    const report: string[] = [], restoredIds: string[] = [], conflictIds: string[] = [];
    setRestored([]); setExisting([]);
    try {
      for (const entry of confirmation.targets) {
        if (!alive.current) return;
        const filename = entry.image?.filename ?? entry.image_id;
        try {
          if (confirmation.kind === 'restore') {
            const status = await trashApi.restore(entry.removal_id);
            if (status.removal_id !== entry.removal_id || status.image_id !== entry.image_id || status.state !== 'restored') throw new Error(status.error ?? `Restore ${status.state}; check status.`);
            restoredIds.push(entry.image_id); report.push(`${filename}: restored`);
          } else { await trashApi.purge(entry.removal_id); report.push(`${filename}: permanently deleted`); }
        } catch (failure) {
          report.push(`${filename}: ${message(failure)}`);
          if (failure && typeof failure === 'object' && 'code' in failure && failure.code === 'destination_exists') conflictIds.push(entry.image_id);
          // Read only: a lost response must never trigger a second mutation.
          try {
            const status = await trashApi.status(entry.removal_id);
            if (status.removal_id === entry.removal_id && status.image_id === entry.image_id) {
              report.push(`${filename}: ${status.state}${status.error ? ` · ${status.error}` : ''}`);
              if (confirmation.kind === 'restore' && status.state === 'restored') restoredIds.push(entry.image_id);
            }
          } catch (lookup) { report.push(`${filename}: status unknown · ${message(lookup)}. No request was resent.`); }
        }
      }
      if (!alive.current) return;
      if (restoredIds.length || conflictIds.length) {
        try {
          const images = await refreshCatalog();
          if (!alive.current) return;
          setRestored(images.filter(image => restoredIds.includes(image.id)));
          setExisting(images.filter(image => conflictIds.includes(image.id)));
        } catch (failure) { report.push(`Catalog refresh failed: ${message(failure)}. Refresh before revealing restored photos.`); }
      }
      if (!alive.current) return;
      setResults(report); onResults?.(); setConfirmation(null); setSelected([]); await load(offset);
    } finally { reserved.current = false; if (alive.current) setRunning(false); }
  }
  async function reconcile() {
    if (disabled || reserved.current) return;
    reserved.current = true; setRunning(true); setError(null);
    const report: string[] = [], restoredIds: string[] = [];
    setRestored([]); setExisting([]);
    try {
      const tracked = readTracking();
      const targets = [...new Map([...tracked.map(item => [item.removal_id, { removal_id: item.removal_id, image_id: item.image_id, filename: item.filename }] as const), ...listing.items.filter(item => item.state !== 'removed').map(item => [item.removal_id, { removal_id: item.removal_id, image_id: item.image_id, filename: item.image?.filename ?? item.image_id }] as const)]).values()];
      let changed = false;
      for (const item of targets) {
        if (!alive.current) return;
        try {
          let status: RemovalStatus = await trashApi.status(item.removal_id);
          const validate = () => { if (status.removal_id !== item.removal_id || status.image_id !== item.image_id) throw new Error('Status identity mismatch'); };
          validate();
          changed = true;
          if (status.state === 'recovery_required') {
            if (status.entry?.image === null || listing.items.some(entry => entry.removal_id === item.removal_id && entry.image === null)) {
              report.push(`${item.filename}: recovery_required · Unknown ownership or corrupt metadata requires operator storage repair. Repeated checks cannot repair this entry; do not move or delete its files.`);
              continue;
            }
            status = await trashApi.reconcile(item.removal_id);
            validate();
          }
          report.push(`${item.filename}: ${status.state}${status.error ? ` · ${status.error}` : ''}`);
          if (status.state === 'restored') restoredIds.push(item.image_id);
          if (['removed', 'restored', 'deleted', 'failed'].includes(status.state) && tracked.some(value => value.removal_id === item.removal_id)) {
            try { finishRemoval(item.removal_id); }
            catch (failure) { report.push(`${item.filename}: ${status.state} confirmed, but tracking cleanup failed. ${message(failure)}`); }
          }
        } catch (failure) { report.push(`${item.filename}: outcome unknown · ${message(failure)}. No original request was resent. Restart the local service and check status; if it remains unavailable or unsafe, ask the operator to inspect ownership and storage. Preserve all files and pending tracking.`); }
      }
      if (changed) {
        try {
          const images = await refreshCatalog();
          if (!alive.current) return;
          setRestored(images.filter(image => restoredIds.includes(image.id)));
        } catch (failure) { report.push(`Catalog refresh failed: ${message(failure)}. Refresh before revealing restored photos.`); }
      }
      if (!alive.current) return;
      setResults(report); onResults?.(); await load(offset);
    } catch (failure) { if (alive.current) setError(message(failure)); }
    finally { reserved.current = false; if (alive.current) setRunning(false); }
  }
  return <section className="recently-removed" aria-label="Recently removed">
    <div className="removed-heading"><h2 ref={heading} tabIndex={-1}>Recently removed</h2><span>{listing.total} photographs · {listing.accounting_complete ? `${listing.managed_bytes.toLocaleString()} retained bytes` : 'retained bytes unknown · accounting incomplete'}</span></div>
    <p className="removed-help">Photos and saved edits stay here until you restore or permanently delete them. External originals are untouched; linked metadata can be restored offline. No automatic expiry. Not a backup.</p>
    <p className="removed-help">{listing.receipt_count.toLocaleString()} of {listing.receipt_limit.toLocaleString()} removal receipts used · lifetime history budget. Restoring or permanently deleting photographs does not free receipt slots; receipts prevent delayed requests from affecting restored photos.</p>
    {listing.receipt_count >= listing.receipt_limit && listing.receipt_limit > 0 && <p role="alert">Removal history is full. New moves are blocked. Ask the operator for a supported storage migration; do not delete receipt files. Restarting does not free the lifetime budget.</p>}
    {listing.recovery_overflow && <p role="alert">Recovery overflow blocks new moves. Restart the local service to retry safe recovery, then ask the operator to inspect storage if it remains blocked. Do not delete unknown files.</p>}
    <div className="removed-actions"><button disabled={disabled || !selected.length || listing.items.some(item => selected.includes(item.removal_id) && item.state !== 'removed')} onClick={() => confirm('restore')}>Restore selected</button><button disabled={disabled || !selected.length || listing.items.some(item => selected.includes(item.removal_id) && ['pending', 'recovery_required'].includes(item.state))} onClick={() => confirm('purge')}>Delete permanently</button><button disabled={disabled} onClick={() => void reconcile()}>Check removal status</button><button disabled={disabled} onClick={() => void load(offset)}>Refresh removed photos</button></div>
    {listing.items.some(entry => entry.state === 'recovery_required') && <p className="removed-help">Check removal status retries safe bookkeeping only, never the original move, restore or deletion. For transient I/O, restart the local service if reconciliation still fails. Unknown ownership or corrupt metadata requires operator storage repair; repeated checks cannot fix it. Preserve all files.</p>}
    {error && <p role="alert">{error}</p>}
    {trackingWarning && <p role="alert">{trackingWarning}</p>}
    {!!pending.length && <details open><summary>Pending removal outcomes</summary><ul>{pending.map(item => <li key={item.removal_id}>{item.filename}: pending or unknown · Check removal status. Removal will not be resent.</li>)}</ul></details>}
    {!!results.length && !resultsVisible && <button onClick={onResults}>Recovery results</button>}
    {!!results.length && resultsVisible && <section ref={resultPanel} tabIndex={-1} className="removed-results" aria-label="Recovery results"><div><span role="status">Recovery results</span><button onClick={() => { setResults([]); heading.current?.focus({ preventScroll: true }); }}>Hide recovery results</button></div>{restored.length > 0 && <button disabled={busy || running} onClick={() => onShow(restored)}>Show restored photos</button>}{existing.length > 0 && <button disabled={busy || running} onClick={() => onShow(existing)}>Show existing</button>}<details open={results.some(item => !/:( restored| permanently deleted)$/.test(item))}><summary>Photograph outcomes</summary><ul>{results.map((result, n) => <li key={n}>{result}</li>)}</ul></details></section>}
    {loading && <p role="status">Loading removed photographs…</p>}
    <ul className="removed-list">{listing.items.map(entry => <li key={entry.removal_id} data-removal-id={entry.removal_id}><label><input type="checkbox" aria-label={`Select ${entry.image?.filename ?? entry.image_id}`} checked={selected.includes(entry.removal_id)} disabled={disabled} onChange={event => setSelected(ids => event.target.checked ? [...ids, entry.removal_id] : ids.filter(id => id !== entry.removal_id))} /><strong>{entry.image?.filename ?? entry.image_id}</strong></label><time dateTime={entry.removed_at}>{entry.removed_at}</time><span>{entry.managed_bytes === null ? 'unknown bytes' : `${entry.managed_bytes.toLocaleString()} bytes`} · {entry.state}</span>{entry.image?.source && <span>Linked metadata only · original stays on disk</span>}{entry.error && <p>{entry.error}</p>}</li>)}</ul>
    {!loading && !listing.items.length && <p>No removed photographs.</p>}
    <nav aria-label="Removed photograph pages"><button aria-label="Previous removed page" disabled={disabled || offset === 0} onClick={() => { setSelected([]); setOffset(Math.max(0, offset - 48)); }}>Previous</button><span>Page {Math.floor(offset / 48) + 1} of {Math.max(1, Math.ceil(listing.total / 48))}</span><button aria-label="Next removed page" disabled={disabled || offset + 48 >= listing.total} onClick={() => { setSelected([]); setOffset(offset + 48); }}>Next</button></nav>
    {confirmation && <Dialog title={confirmation.kind === 'restore' ? 'Restore photographs?' : 'Delete permanently?'} locked={running} onClose={() => setConfirmation(null)}><ul className="library-removal-targets">{confirmation.targets.map(item => <li key={item.removal_id}>{item.image?.filename ?? item.image_id}</li>)}</ul><p>{confirmation.kind === 'restore' ? 'Restore retained photographs and edits to Catalog. Existing records will never be overwritten.' : 'Permanently delete these app-managed photographs, caches and edits. This cannot be undone. External original files stay untouched.'}</p><div className="dialog-actions"><button data-initial-focus disabled={running} onClick={() => setConfirmation(null)}>Cancel</button><button disabled={disabled} onClick={() => void operate()}>{confirmation.kind === 'restore' ? 'Restore' : 'Delete permanently'}</button></div></Dialog>}
  </section>;
}
