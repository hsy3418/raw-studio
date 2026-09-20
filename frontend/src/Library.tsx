import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { IMAGE_KINDS, MAX_QUERY_LENGTH, type LibraryView } from './library-state';
import type { ImageRecord } from './types';
import './Library.css';

export const PAGE_SIZE = 48;
export function thumbnailURL(image: ImageRecord) {
  // Canonical saved values, not the live edit session or a clock-based cache buster.
  const values = Object.entries(image.adjustments).sort(([a], [b]) => a.localeCompare(b));
  return `/api/images/${encodeURIComponent(image.id)}/thumbnail?v=${encodeURIComponent(JSON.stringify(values))}`;
}
function LibraryCard({ image, selected, onSelect, onOpen, onKeyDown }: {
  image: ImageRecord; selected: boolean; onSelect: () => void; onOpen: () => void; onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const cacheLabel = useId();
  const linked = image.source?.kind === 'linked';
  const source = thumbnailURL(image);
  useEffect(() => { setFailed(false); setAttempt(0); }, [source]);
  return <div className="library-card-wrap">
    <button className="library-card" title={image.filename} aria-describedby={linked ? cacheLabel : undefined} aria-pressed={selected} onClick={onSelect} onDoubleClick={onOpen} onKeyDown={onKeyDown}>
      <span className="library-thumbnail">{failed ? <span>Thumbnail unavailable</span> : <img src={source + (attempt ? `&retry=${attempt}` : '')} loading="lazy" decoding="async" alt="" onError={() => setFailed(true)} />}</span>
      <span className="image-kind">{image.kind && image.kind !== 'original' ? image.kind.toUpperCase() : image.is_raw ? 'RAW' : 'IMAGE'}</span>
      <span className="library-filename">{image.filename}</span>
      {linked && <span id={cacheLabel} aria-hidden="true" className="thumbnail-source-note">Cached derivative · source checked on open</span>}
    </button>
    {failed && <button className="thumbnail-retry" aria-label={`Retry thumbnail for ${image.filename}`} onClick={() => { setAttempt(value => value + 1); setFailed(false); }}>Retry thumbnail</button>}
  </div>;
}
export function Library({ images, totalCount, selectedId, onSelect, onOpen, busy, view, onViewChange, onImport, onDropFiles }: {
  onImport?: () => void; onDropFiles?: (files: FileList) => void;
  view: LibraryView; onViewChange: (patch: Partial<LibraryView>) => void;
  totalCount: number; images: ImageRecord[]; selectedId: string | null; onSelect: (id: string) => void; onOpen: (id: string) => void; busy: boolean;
}) {
  const { page, size } = view;
  const [dragging, setDragging] = useState(false);
  useEffect(() => { if (busy) setDragging(false); }, [busy]);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (grid.current) grid.current.scrollTop = view.scroll; }, [page, size, images.length, view.scroll, view.query]);
  const changeQuery = (patch: Partial<LibraryView>) => onViewChange({ ...patch, page: 0, scroll: 0 });
  const setPage = (page: number) => onViewChange({ page, scroll: 0 });
  const setSize = (size: LibraryView['size']) => onViewChange({ size, scroll: 0 });
  const pages = Math.max(1, Math.ceil(images.length / PAGE_SIZE));
  const visible = images.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  function keyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Enter') { event.preventDefault(); onOpen(visible[index].id); return; }
    const cards = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('.library-card') ?? []);
    const columns = Math.max(1, cards.filter(card => card.getBoundingClientRect().top === cards[0]?.getBoundingClientRect().top).length);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, ArrowDown: index + columns, ArrowUp: index - columns, Home: 0, End: visible.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = Math.max(0, Math.min(next, visible.length - 1));
    onSelect(visible[target].id); cards[target]?.focus();
  }
  return <section className={`photo-library ${dragging ? 'dragging' : ''}`} aria-label="Photo library"
    onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={event => { event.preventDefault(); setDragging(false); if (!busy && event.dataTransfer.files.length) onDropFiles?.(event.dataTransfer.files); }}>
    {dragging && <div className="drop-overlay">Drop photographs to import</div>}
    <div className="library-toolbar"><h2>Library <span>{totalCount} photographs</span></h2>
      <label>Thumbnail size <select aria-label="Thumbnail size" value={size} onChange={event => setSize(event.target.value as LibraryView['size'])}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
      <button disabled={!images.some(image => image.id === selectedId) || busy} onClick={() => selectedId && onOpen(selectedId)}>Open in Develop</button>
    </div>
    <p className="library-query-hint" id="library-export-help">To export, open a photograph in Develop.</p>
    <div className="library-query-controls">
      <label className="library-search">Search filenames <input type="search" maxLength={MAX_QUERY_LENGTH} value={view.query} onChange={event => changeQuery({ query: event.target.value.slice(0, MAX_QUERY_LENGTH) })} /></label>
      <label>Sort by <select value={view.sort} onChange={event => changeQuery({ sort: event.target.value as LibraryView['sort'] })}><option value="import">Import date</option><option value="capture">Capture date</option><option value="filename">Filename</option></select></label>
      <label>Sort direction <select value={view.direction} onChange={event => changeQuery({ direction: event.target.value as LibraryView['direction'] })}><option value="desc">Descending</option><option value="asc">Ascending</option></select></label>
      <fieldset className="library-filters" aria-describedby="library-filter-help"><legend>Type filters</legend>
        {IMAGE_KINDS.map(kind => <label key={kind}><input type="checkbox" checked={view.kinds.includes(kind)} onChange={event => changeQuery({ kinds: event.target.checked ? [...view.kinds, kind] : view.kinds.filter(value => value !== kind) })} />{{ original: 'Originals', hdr: 'HDR', focus: 'Focus', noise: 'Noise' }[kind]}</label>)}
      </fieldset>
      <label className="library-edited"><input type="checkbox" checked={view.editedOnly} onChange={event => changeQuery({ editedOnly: event.target.checked })} />Edited only</label>
      <p className="library-query-hint" id="library-filter-help">Selected types match any; none selected shows all. Search and Edited only narrow these results. Only saved edits count.</p>
      {view.sort === 'capture' && <p className="library-query-hint">Missing capture dates use import date. Unknown camera timezone uses local time and cannot establish cross-timezone chronology.</p>}
      <button onClick={() => changeQuery({ query: '', kinds: [], editedOnly: false })}>Clear search and filters</button>
    </div>
    {totalCount === 0 && !busy && <div className="library-empty"><p>No photographs yet. The local service keeps working copies; your original files stay untouched.</p><button className="primary" disabled={!onImport} onClick={onImport}>Open photos</button><p>Or drop photographs into this library.</p></div>}
    {totalCount > 0 && images.length === 0 && <p className="library-empty">No photographs match your search and filters.</p>}
    <div ref={grid} className="library-grid" data-size={size} onScroll={event => onViewChange({ scroll: event.currentTarget.scrollTop })}>{visible.map((image, index) => <LibraryCard key={image.id} image={image} selected={image.id === selectedId} onSelect={() => onSelect(image.id)} onOpen={() => onOpen(image.id)} onKeyDown={event => keyboard(event, index)} />)}</div>
    <div className="library-pagination"><button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous page</button><span role="status" aria-live="polite">Page {page + 1} of {pages} · {images.length} of {totalCount} photographs</span><button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next page</button></div>
  </section>;
}
