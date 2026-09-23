import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { IMAGE_KINDS, MAX_QUERY_LENGTH, type LibraryView } from './library-state';
import type { LibrarySelection, SelectionGesture } from './library-selection';
import type { ImageRecord, ReviewPatch } from './types';
import './Library.css';

export const PAGE_SIZE = 48;
export function thumbnailURL(image: ImageRecord) {
  // Canonical saved values, not the live edit session or a clock-based cache buster.
  const values = Object.entries(image.adjustments).sort(([a], [b]) => a.localeCompare(b));
  return `/api/images/${encodeURIComponent(image.id)}/thumbnail?v=${encodeURIComponent(JSON.stringify(values))}`;
}
function LibraryCard({ image, selected, onSelect, onOpen, onKeyDown }: {
  image: ImageRecord; selected: boolean; onSelect: (event: MouseEvent<HTMLButtonElement>) => void; onOpen: () => void; onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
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
      <span className="review-badges">{image.review?.flag === 'picked' && <span className="review-badge">Picked</span>}
      {image.review?.flag === 'rejected' && <span className="review-badge">Rejected</span>}
      {!!image.review?.rating && <span className="review-badge">{image.review.rating} stars</span>}</span>
      {linked && <span id={cacheLabel} aria-hidden="true" className="thumbnail-source-note">Cached derivative · source checked on open</span>}
    </button>
    {failed && <button className="thumbnail-retry" aria-label={`Retry thumbnail for ${image.filename}`} onClick={() => { setAttempt(value => value + 1); setFailed(false); }}>Retry thumbnail</button>}
  </div>;
}
export function Library({ autoAdvance, onAutoAdvance, focusId, onFocusHandled, classificationBusy, onClassify, actions, images, totalCount, selection, onSelect, onClear, onSelectAll, onOpen, busy, view, onViewChange, onImport, onDropFiles, importDisabled = busy, onRemove, removalDisabled = true }:  {
  autoAdvance: boolean; onAutoAdvance: (enabled: boolean) => void;
  focusId: string | null; onFocusHandled: () => void;
  onClassify: (patch: ReviewPatch) => void; classificationBusy: boolean;
  importDisabled?: boolean; onRemove?: () => void; removalDisabled?: boolean;
  actions?: ReactNode; onImport?: () => void; onDropFiles?: (files: FileList) => void;
  view: LibraryView; onViewChange: (patch: Partial<LibraryView>) => void;
  totalCount: number; images: ImageRecord[]; selection: LibrarySelection; onSelect: (id: string, gesture?: SelectionGesture) => void; onClear: () => void; onSelectAll: () => void; onOpen: (id: string) => void; busy: boolean;
}) {
  const { page, size } = view;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const importHelpId = useId();
  const filtersActive = !!(view.query || view.kinds.length || view.editedOnly || view.flag !== 'all' || view.rating !== 'all');
  const selectedId = selection.primaryId;
  const classificationDisabled = busy || classificationBusy || !selection.ids.length || selection.ids.length > 200;
  const [dragging, setDragging] = useState(false);
  useEffect(() => { if (busy) setDragging(false); }, [busy]);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (grid.current) grid.current.scrollTop = view.scroll; }, [page, size, images.length, view.scroll, view.query]);
  const changeQuery = (patch: Partial<LibraryView>) => onViewChange({ ...patch, page: 0, scroll: 0 });
  const setPage = (page: number) => onViewChange({ page, scroll: 0 });
  const setSize = (size: LibraryView['size']) => onViewChange({ size, scroll: 0 });
  const pages = Math.max(1, Math.ceil(images.length / PAGE_SIZE));
  const visible = images.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  useLayoutEffect(() => { if (focusId) { setPendingFocus(focusId); onFocusHandled(); } }, [focusId, onFocusHandled]);
  useLayoutEffect(() => {
    if (!pendingFocus) return;
    const index = visible.findIndex(image => image.id === pendingFocus);
    const card = grid.current?.querySelectorAll<HTMLButtonElement>('.library-card')[index];
    if (!card) return;
    card.focus({ preventScroll: true });
    const bounds = grid.current!.getBoundingClientRect(), item = card.getBoundingClientRect();
    if (item.top < bounds.top) grid.current!.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) grid.current!.scrollTop += item.bottom - bounds.bottom;
    setPendingFocus(null);
  }, [pendingFocus, page, visible]);
  function keyboard(event: KeyboardEvent<HTMLButtonElement>, pageIndex: number) {
    const key = event.key.toLowerCase();
    if (key === 'delete' || key === 'backspace') {
      if (!onRemove || removalDisabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat || event.nativeEvent.isComposing
        || event.target !== event.currentTarget || document.activeElement !== event.currentTarget || document.querySelector('dialog[open], [role="dialog"]')) return;
      event.preventDefault(); onRemove(); return;
    }
    const review: ReviewPatch | undefined = key === 'p' ? { flag: 'picked' } : key === 'x' ? { flag: 'rejected' } : key === 'u' ? { flag: 'unflagged' } : /^[0-5]$/.test(key) ? { rating: Number(key) as ReviewPatch['rating'] } : undefined;
    if (review) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || event.nativeEvent.isComposing
        || event.target !== event.currentTarget || document.activeElement !== event.currentTarget
        || document.querySelector('dialog[open], [role="dialog"]') || classificationDisabled) return;
      event.preventDefault(); onClassify(review); return;
    }
    if (event.altKey) return;
    const index = page * PAGE_SIZE + pageIndex;
    const toggle = event.ctrlKey || event.metaKey;
    if (toggle && event.key.toLowerCase() === 'a') { event.preventDefault(); onSelectAll(); return; }
    if (event.key === 'Escape') { event.preventDefault(); onClear(); return; }
    if (event.key === 'Enter') { event.preventDefault(); onOpen(images[index].id); return; }
    if (event.key === ' ') { event.preventDefault(); onSelect(images[index].id, { toggle: true }); return; }
    const cards = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('.library-card') ?? []);
    const columns = Math.max(1, cards.filter(card => card.getBoundingClientRect().top === cards[0]?.getBoundingClientRect().top).length);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, ArrowDown: index + columns, ArrowUp: index - columns, Home: 0, End: images.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = Math.max(0, Math.min(next, images.length - 1));
    onSelect(images[target].id, { range: event.shiftKey, toggle: toggle && event.shiftKey, focusOnly: toggle && !event.shiftKey });
    setPendingFocus(images[target].id);
    if (Math.floor(target / PAGE_SIZE) !== page) setPage(Math.floor(target / PAGE_SIZE));
  }
  return <section className={`photo-library ${dragging ? 'dragging' : ''}`} aria-label="Photo library"
    onDragOver={event => { event.preventDefault(); if (!importDisabled) setDragging(true); }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={event => { event.preventDefault(); setDragging(false); if (!importDisabled && event.dataTransfer.files.length) onDropFiles?.(event.dataTransfer.files); }}>
    {dragging && <div className="drop-overlay">Drop photographs to import</div>}
    <div className="library-toolbar"><h2>Library <span>{totalCount} photographs</span></h2>
      <button className="primary" disabled={importDisabled || !onImport} aria-describedby={importDisabled ? importHelpId : undefined} onClick={onImport}>Add photos</button>
      {importDisabled && <span id={importHelpId} className="visually-hidden">Wait for the current operation or service connection before adding photographs.</span>}
      <label>Thumbnail size <select aria-label="Thumbnail size" value={size} onChange={event => setSize(event.target.value as LibraryView['size'])}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
      <button disabled={!images.some(image => image.id === selectedId) || busy} onClick={() => selectedId && onOpen(selectedId)}>Open in Develop</button>
    </div>
    <div className="library-selection">{actions}{onRemove && <button disabled={removalDisabled} title={selection.ids.length > 200 ? 'Select at most 200 photographs to remove at once.' : undefined} onClick={onRemove}>Remove selected</button>}<span aria-label="Selected photographs">{selection.ids.length} selected</span><button disabled={!images.length} onClick={onSelectAll}>Select all results</button><button disabled={!selection.ids.length && !selection.primaryId} onClick={onClear}>Clear selection</button><span className="visually-hidden">Selection can span result pages.</span></div>
    <div className="library-culling">
      {selection.ids.length > 200 && <p role="alert">Select at most 200 photographs to classify at once; no photographs have been changed.</p>}
      <button disabled={classificationDisabled} onClick={() => onClassify({ flag: 'picked' })}>Pick</button>
      <button disabled={classificationDisabled} onClick={() => onClassify({ flag: 'rejected' })}>Reject</button>
      <button disabled={classificationDisabled} onClick={() => onClassify({ flag: 'unflagged' })}>Clear flag</button>
      <select aria-label="Set rating" value="" disabled={classificationDisabled} onChange={event => { if (event.target.value !== '') onClassify({ rating: Number(event.target.value) as ReviewPatch['rating'] }); }}><option value="">Set rating (optional)</option>{[0, 1, 2, 3, 4, 5].map(rating => <option key={rating} value={rating}>{rating === 0 ? 'Clear stars' : `${rating} stars`}</option>)}</select>
      <span className="library-query-hint">Reject never deletes photographs</span>
      <label><input type="checkbox" checked={autoAdvance} onChange={event => onAutoAdvance(event.target.checked)} />Auto-advance</label>
      <details className="culling-help"><summary>Culling keyboard help</summary><p>P Pick · X Reject · U Clear flag · 0..5 stars · arrows navigate. Focus a Catalog photo card; shortcuts apply to the selected photographs.</p></details>
    </div>
    <p className="library-query-hint" id="library-export-help">Select photographs, then Export.</p>
    <div className="library-search-row">
      <label className="library-search">Search filenames <input type="search" maxLength={MAX_QUERY_LENGTH} value={view.query} onChange={event => changeQuery({ query: event.target.value.slice(0, MAX_QUERY_LENGTH) })} /></label>
      <button aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen(open => !open)}>Filters</button>
      {filtersActive && <><span className="library-filter-active">Filters active</span><button onClick={() => changeQuery({ query: '', kinds: [], editedOnly: false, flag: 'all', rating: 'all' })}>Clear search and filters</button></>}
    </div>
    <div className="library-query-controls" id={filtersId} hidden={!filtersOpen}>
      <label>Sort by <select value={view.sort} onChange={event => changeQuery({ sort: event.target.value as LibraryView['sort'] })}><option value="import">Import date</option><option value="capture">Capture date</option><option value="filename">Filename</option><option value="rating">Rating</option><option value="flag">Flag</option></select></label>
      <label>Sort direction <select value={view.direction} onChange={event => changeQuery({ direction: event.target.value as LibraryView['direction'] })}><option value="desc">Descending</option><option value="asc">Ascending</option></select></label>
      <label>Flag filter <select value={view.flag} onChange={event => changeQuery({ flag: event.target.value as LibraryView['flag'] })}>{['all', 'unflagged', 'picked', 'rejected'].map(flag => <option key={flag} value={flag}>{flag === 'all' ? 'All flags' : flag[0].toUpperCase() + flag.slice(1)}</option>)}</select></label>
      <label>Rating filter <select value={view.rating} onChange={event => changeQuery({ rating: event.target.value as LibraryView['rating'] })}><option value="all">All ratings</option><option value="unrated">Unrated</option>{[1, 2, 3, 4, 5].map(rating => <option key={rating} value={rating}>{rating}+ stars</option>)}</select></label>
      <fieldset className="library-filters" aria-describedby="library-filter-help"><legend>Type filters</legend>
        {IMAGE_KINDS.map(kind => <label key={kind}><input type="checkbox" checked={view.kinds.includes(kind)} onChange={event => changeQuery({ kinds: event.target.checked ? [...view.kinds, kind] : view.kinds.filter(value => value !== kind) })} />{{ original: 'Originals', hdr: 'HDR', focus: 'Focus', noise: 'Noise' }[kind]}</label>)}
      </fieldset>
      <label className="library-edited"><input type="checkbox" checked={view.editedOnly} onChange={event => changeQuery({ editedOnly: event.target.checked })} />Edited only</label>
      <p className="library-query-hint" id="library-filter-help">Selected types match any; none selected shows all. Search and Edited only narrow these results. Only saved edits count.</p>
      {view.sort === 'capture' && <p className="library-query-hint">Missing capture dates use import date. Unknown camera timezone uses local time and cannot establish cross-timezone chronology.</p>}
    </div>
    {totalCount === 0 && !busy && <div className="library-empty"><p>No photographs yet. The local service keeps working copies; your original files stay untouched.</p><button className="primary" disabled={importDisabled || !onImport} onClick={onImport}>Open photos</button><p>Or drop photographs into this library.</p></div>}
    {totalCount > 0 && images.length === 0 && <p className="library-empty">No photographs match your search and filters.</p>}
    <div ref={grid} className="library-grid" data-size={size} onScroll={event => onViewChange({ scroll: event.currentTarget.scrollTop })}>{visible.map((image, index) => <LibraryCard key={image.id} image={image} selected={selection.ids.includes(image.id)} onSelect={event => onSelect(image.id, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })} onOpen={() => onOpen(image.id)} onKeyDown={event => keyboard(event, index)} />)}</div>
    <div className="library-pagination"><button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous page</button><span role="status" aria-live="polite">Page {page + 1} of {pages} · {images.length} of {totalCount} photographs</span><button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next page</button></div>
  </section>;
}
