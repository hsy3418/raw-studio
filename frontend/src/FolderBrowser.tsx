import { useEffect, useId, useRef, useState } from 'react';
import { api, folderThumbnailURL } from './api';
import { FolderChooser } from './FolderChooser';
import './FolderBrowser.css';
import type { FolderView } from './folder-state';
import type { FolderEntry, FolderListing, FolderRoot } from './types';

const message = (error: unknown) => error instanceof Error ? error.message : 'Folder request failed. Please try again.';
function FolderCard({ rootId, entry, revision, cacheRevision, selected, busy, onSelect, onOpen, onNavigate }: { cacheRevision: number; rootId: string; entry: FolderEntry; revision: number; selected: boolean; busy: boolean; onSelect: (gesture: { toggle?: boolean; range?: boolean }) => void; onOpen: () => void; onNavigate: (path: string) => void }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [previewRevision, setPreviewRevision] = useState({ revision, cacheRevision });
  // Reset before committing a new URL, never in a passive effect that can erase
  // an error already delivered for that URL (including on the initial mount).
  if (previewRevision.revision !== revision || previewRevision.cacheRevision !== cacheRevision) {
    setPreviewRevision({ revision, cacheRevision }); setFailed(false); setAttempt(0);
  }
  const directory = entry.kind === 'directory';
  const cacheLabel = useId();
  return <div className="library-card-wrap"><button className="library-card" aria-describedby={directory ? undefined : cacheLabel} aria-label={directory ? `Open folder ${entry.name}` : entry.name} aria-pressed={directory ? undefined : selected} onClick={event => directory ? onNavigate(entry.relative_path) : onSelect({ toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })} onDoubleClick={() => { if (!directory && !busy) onOpen(); }} onKeyDown={event => { if (!directory && event.key === ' ') { event.preventDefault(); onSelect({ toggle: !event.shiftKey || event.ctrlKey || event.metaKey, range: event.shiftKey }); } if (!directory && !busy && event.key === 'Enter') { event.preventDefault(); onOpen(); } }}>
    <span className="library-thumbnail">{directory ? <span aria-hidden="true">Folder</span> : failed ? <span>Preview unavailable · add photo to generate one</span> : <img src={folderThumbnailURL(rootId, entry.relative_path) + (revision ? `&rescan=${revision}` : '') + (cacheRevision ? `&added=${cacheRevision}` : '') + (attempt ? `&retry=${attempt}` : '')} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}</span><span className="library-filename">{entry.name}</span>{!directory && <span id={cacheLabel} className="thumbnail-source-note">Browsing preview · source checked when added/opened</span>}
  </button>{failed && <button className="thumbnail-retry" aria-label={`Retry thumbnail for ${entry.name}`} onClick={() => { setAttempt(value => value + 1); setFailed(false); }}>Retry thumbnail</button>}</div>;
}
export function FolderBrowser({ view, onViewChange, busy, onOpen, onAdd, sourceRevisions }: { sourceRevisions: Readonly<Record<string, number>>; onAdd: (folderId: string, paths: string[]) => void; view: FolderView; onViewChange: (patch: Partial<FolderView>) => void; busy: boolean; onOpen: (folderId: string, path: string) => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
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

  const navigate = (directory: string, root = rootId) => { onViewChange({ rootId: root, directory, offset: 0 }); setListing(null); setSelected([]); anchor.current = null; setRevision(value => value + 1); };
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
  function registered(root: FolderRoot) {
    rootsRequest.current?.abort();
    setRootsLoading(false); setRootsError('');
    setRoots(current => [...current.filter(item => item.id !== root.id), root]);
    navigate('', root.id); setAdding(false);
  }
  const pagePaths = listing?.entries.filter(entry => entry.kind === 'image').map(entry => entry.relative_path) ?? [];
  const [selectionContext, setSelectionContext] = useState({ rootId, directory, offset });
  if (selectionContext.rootId !== rootId || selectionContext.directory !== directory || selectionContext.offset !== offset) {
    if (selectionContext.rootId !== rootId || selectionContext.directory !== directory) setSelected([]);
    anchor.current = null; setSelectionContext({ rootId, directory, offset });
  }
  function select(path: string, gesture: { toggle?: boolean; range?: boolean }) {
    if (loading || !pagePaths.includes(path)) return;
    const start = gesture.range && anchor.current && pagePaths.includes(anchor.current) ? anchor.current : path;
    const next = new Set(gesture.toggle ? selected : []);
    if (gesture.range) {
      const a = pagePaths.indexOf(start), b = pagePaths.indexOf(path);
      pagePaths.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(path => next.add(path));
    } else if (next.has(path)) next.delete(path); else next.add(path);
    anchor.current = start; setSelected([...next].slice(0, 200));
  }
  const offline = listing?.folder.status === 'offline' || (!listing && roots.find(root => root.id === rootId)?.status === 'offline');
  return <section className="photo-library folder-browser" aria-label="Disk folders">
    <div className="library-toolbar"><h2>Disk folders</h2><button disabled={busy || loading || !listing?.entries.some(entry => entry.kind === 'image' && selected.length === 1 && entry.relative_path === selected[0])} onClick={() => { if (selected.length === 1) onOpen(rootId, selected[0]); }}>Open in Develop</button><button disabled={busy} onClick={() => setAdding(true)}>Add folder</button></div>
    <div className="folder-selection"><button disabled={busy || !selected.length} onClick={() => onAdd(rootId, [...selected])}>Add selected</button><span aria-label="Selected folder photographs">{selected.length} selected</span><button disabled={loading || !pagePaths.length} onClick={() => { setSelected([...new Set([...selected, ...pagePaths])].slice(0, 200)); anchor.current = null; }}>Select page</button><button disabled={!selected.length} onClick={() => { setSelected([]); anchor.current = null; }}>Clear selection</button></div>
    <p>At most 200 photographs per addition. No subfolders are added recursively. Originals stay on disk.</p>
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
    <div className="library-grid" data-size="medium" onKeyDown={event => {
      if (loading || event.altKey || event.defaultPrevented) return;
      const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.library-card[aria-pressed]'));
      const index = cards.indexOf(event.target as HTMLButtonElement);
      if (index < 0) return;
      if (event.key === 'Escape') { event.preventDefault(); setSelected([]); anchor.current = null; return; }
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === 'a') { event.preventDefault(); setSelected([...new Set([...selected, ...pagePaths])].slice(0, 200)); anchor.current = null; return; }
      const columns = Math.max(1, cards.filter(card => card.getBoundingClientRect().top === cards[0]?.getBoundingClientRect().top).length);
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, ArrowDown: index + columns, ArrowUp: index - columns, Home: 0, End: cards.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = Math.max(0, Math.min(next, cards.length - 1));
      if (!modifier || event.shiftKey) select(pagePaths[target], { toggle: modifier, range: event.shiftKey });
      cards[target].focus();
    }}>{listing?.entries.slice(0, 48).map(entry => <FolderCard key={`${rootId}/${entry.relative_path}`} rootId={rootId} entry={entry} revision={revision} cacheRevision={sourceRevisions[JSON.stringify([rootId, entry.relative_path])] ?? 0} selected={selected.includes(entry.relative_path)} busy={busy || loading} onSelect={gesture => select(entry.relative_path, gesture)} onOpen={() => onOpen(rootId, entry.relative_path)} onNavigate={navigate} />)}</div>
    {listing && <div className="library-pagination"><button disabled={loading || offset === 0} onClick={() => { setListing(null); setOffset(offset - 48); }}>Previous page</button><span role="status">Page {offset / 48 + 1} of {Math.max(1, Math.ceil(listing.total / 48))} · {listing.total} entries</span><button disabled={loading || offset + 48 >= listing.total} onClick={() => { setListing(null); setOffset(offset + 48); }}>Next page</button></div>}
    {adding && <FolderChooser onRegistered={registered} onClose={() => setAdding(false)} />}
  </section>;
}
