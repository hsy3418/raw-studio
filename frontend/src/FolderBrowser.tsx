import { useEffect, useId, useRef, useState } from 'react';
import { api, folderThumbnailURL } from './api';
import { Dialog } from './Dialog';
import './FolderBrowser.css';
import type { FolderView } from './folder-state';
import type { FolderEntry, FolderListing, FolderRoot } from './types';

const message = (error: unknown) => error instanceof Error ? error.message : 'Folder request failed. Please try again.';
function FolderCard({ rootId, entry, revision, selected, busy, onSelect, onOpen, onNavigate }: { rootId: string; entry: FolderEntry; revision: number; selected: boolean; busy: boolean; onSelect: () => void; onOpen: () => void; onNavigate: (path: string) => void }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setFailed(false); setAttempt(0); }, [revision]);
  const directory = entry.kind === 'directory';
  const cacheLabel = useId();
  return <div className="library-card-wrap"><button className="library-card" aria-describedby={directory ? undefined : cacheLabel} aria-label={directory ? `Open folder ${entry.name}` : entry.name} aria-pressed={directory ? undefined : selected} onClick={() => directory ? onNavigate(entry.relative_path) : onSelect()} onDoubleClick={() => { if (!directory && !busy) onOpen(); }} onKeyDown={event => { if (!directory && !busy && event.key === 'Enter') { event.preventDefault(); onOpen(); } }}>
    <span className="library-thumbnail">{directory ? <span aria-hidden="true">Folder</span> : failed ? <span>Thumbnail unavailable</span> : <img src={folderThumbnailURL(rootId, entry.relative_path) + (revision ? `&rescan=${revision}` : '') + (attempt ? `&retry=${attempt}` : '')} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}</span><span className="library-filename">{entry.name}</span>{!directory && <span id={cacheLabel} className="thumbnail-source-note">Cached derivative · source checked on open</span>}
  </button>{failed && <button className="thumbnail-retry" aria-label={`Retry thumbnail for ${entry.name}`} onClick={() => { setAttempt(value => value + 1); setFailed(false); }}>Retry thumbnail</button>}</div>;
}
export function FolderBrowser({ view, onViewChange, busy, onOpen }: { view: FolderView; onViewChange: (patch: Partial<FolderView>) => void; busy: boolean; onOpen: (folderId: string, path: string) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [roots, setRoots] = useState<FolderRoot[]>([]);
  const { rootId, directory, offset } = view;
  const [listing, setListing] = useState<FolderListing | null>(null);
  const setOffset = (offset: number) => onViewChange({ offset });
  const [revision, setRevision] = useState(0);
  const [rootsRevision, setRootsRevision] = useState(0);
  const rootsRequest = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [rootsLoading, setRootsLoading] = useState(true);
  const [rootsError, setRootsError] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState('');
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState('');
  const navigate = (directory: string, root = rootId) => { onViewChange({ rootId: root, directory, offset: 0 }); setListing(null); setSelected(null); setRevision(value => value + 1); };
  useEffect(() => {
    const controller = new AbortController();
    rootsRequest.current = controller;
    setRootsLoading(true); setRootsError('');
    void api.folders(controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setRoots(items);
      if (!items.some(item => item.id === rootId)) navigate('', items[0]?.id ?? '');
    }).catch(error => { if (!controller.signal.aborted) setRootsError(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setRootsLoading(false); });
    return () => controller.abort();
  }, [rootsRevision]);
  useEffect(() => {
    if (!rootId || rootsLoading) return;
    const controller = new AbortController();
    setLoading(true); setError('');
    void api.folderEntries(rootId, directory, offset, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const lastOffset = Math.max(0, Math.ceil(value.total / 48) - 1) * 48;
      if (offset > lastOffset) { setOffset(lastOffset); return; }
      setListing(value);
      setRoots(current => current.map(root => root.id === value.folder.id ? value.folder : root));
    }).catch(error => { if (!controller.signal.aborted) setError(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [rootId, directory, offset, revision, rootsLoading]);
  async function add() {
    setSaving(true); setAddError('');
    try {
      const root = await api.addFolder(path);
      // Registration supersedes any older discovery snapshot, including queued responses.
      rootsRequest.current?.abort();
      setRootsLoading(false); setRootsError('');
      setRoots(current => [...current.filter(item => item.id !== root.id), root]);
      navigate('', root.id); setAdding(false); setPath('');
    } catch (error) { setAddError(message(error)); }
    finally { setSaving(false); }
  }
  const offline = listing?.folder.status === 'offline' || (!listing && roots.find(root => root.id === rootId)?.status === 'offline');
  return <section className="photo-library folder-browser" aria-label="Disk folders">
    <div className="library-toolbar"><h2>Disk folders</h2><button disabled={busy || loading || !listing?.entries.some(entry => entry.kind === 'image' && entry.relative_path === selected)} onClick={() => { if (selected) onOpen(rootId, selected); }}>Open in Develop</button><button disabled={busy} onClick={() => { setAddError(''); setAdding(true); }}>Add folder</button></div>
    <p id="library-export-help">To export, open a photograph in Develop.</p>
    <nav aria-label="Registered folders">{roots.map(root => <button key={root.id} aria-pressed={root.id === rootId} title={root.path} onClick={() => navigate('', root.id)}>{root.name}{root.status === 'offline' ? ' · Offline' : ''}</button>)}</nav>
    {rootsLoading && <p role="status">Loading folders…</p>}
    {rootsError && <div role="alert">{rootsError}<button onClick={() => setRootsRevision(value => value + 1)}>Retry folders</button></div>}
    {rootId && <nav aria-label="Folder breadcrumb"><button disabled={!directory} onClick={() => navigate(directory.split('/').slice(0, -1).join('/'))}>Parent folder</button><button onClick={() => navigate('')}>{roots.find(root => root.id === rootId)?.name}</button>{directory.split('/').filter(Boolean).map((part, index, parts) => <button key={index} onClick={() => navigate(parts.slice(0, index + 1).join('/'))}>{part}</button>)}<button disabled={loading} onClick={() => setRevision(value => value + 1)}>Rescan folder</button></nav>}
    {loading && <p role="status">Loading folder…</p>}
    {offline && <p role="status">Folder disconnected or unavailable</p>}
    {(offline || error) && listing && <p>Cached listing and thumbnails · reconnect the original folder and rescan. Source-dependent editing and export may be unavailable.</p>}
    {(listing?.skipped_unsupported_names ?? 0) > 0 && <p>{listing!.skipped_unsupported_names} entries have unsupported filenames and were omitted.</p>}
    {listing?.truncated && <p>Listing truncated · only the first 5,000 directory entries were examined before filtering. Browse a subfolder to narrow the listing.</p>}
    {error && <div role="alert">{error}<button disabled={loading} onClick={() => setRevision(value => value + 1)}>Retry folder</button></div>}
    {!rootsLoading && !rootsError && roots.length === 0 && <p>No disk folders registered</p>}
    {!loading && !error && listing?.total === 0 && <p>No supported images or subfolders in this folder</p>}
    <div className="library-grid" data-size="medium">{listing?.entries.slice(0, 48).map(entry => <FolderCard key={`${rootId}/${entry.relative_path}`} rootId={rootId} entry={entry} revision={revision} selected={selected === entry.relative_path} busy={busy || loading} onSelect={() => setSelected(entry.relative_path)} onOpen={() => onOpen(rootId, entry.relative_path)} onNavigate={navigate} />)}</div>
    {listing && <div className="library-pagination"><button disabled={loading || offset === 0} onClick={() => { setListing(null); setOffset(offset - 48); }}>Previous page</button><span role="status">Page {offset / 48 + 1} of {Math.max(1, Math.ceil(listing.total / 48))} · {listing.total} entries</span><button disabled={loading || offset + 48 >= listing.total} onClick={() => { setListing(null); setOffset(offset + 48); }}>Next page</button></div>}
    {adding && <Dialog title="Add disk folder" locked={saving} onClose={() => setAdding(false)}>
      <form onSubmit={event => { event.preventDefault(); void add(); }}>
        <p className="dialog-description">Paste a local absolute folder path. In Finder, use Copy as Pathname. The local service reads this folder, not a cloud service. Originals stay on disk.</p>
        <p className="panel-note">Examples: /Users/name/Pictures or /Volumes/Drive/Photos</p>
        <div className="dialog-field"><label htmlFor="folder-path">Folder path</label><input id="folder-path" value={path} onChange={event => setPath(event.target.value)} disabled={saving} required maxLength={4096} /></div>
        {addError && <p role="alert">{addError}</p>}
        <div className="dialog-actions"><button type="button" data-initial-focus disabled={saving} onClick={() => setAdding(false)}>Cancel</button><button type="submit" disabled={saving || !path.trim()}>{saving ? 'Adding…' : 'Add folder'}</button></div>
      </form>
    </Dialog>}
  </section>;
}
