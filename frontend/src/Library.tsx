import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { LibraryView } from './library-state';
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
  const source = thumbnailURL(image);
  useEffect(() => { setFailed(false); setAttempt(0); }, [source]);
  return <div className="library-card-wrap">
    <button className="library-card" title={image.filename} aria-pressed={selected} onClick={onSelect} onDoubleClick={onOpen} onKeyDown={onKeyDown}>
      <span className="library-thumbnail">{failed ? <span>Thumbnail unavailable</span> : <img src={source + (attempt ? `&retry=${attempt}` : '')} loading="lazy" decoding="async" alt="" onError={() => setFailed(true)} />}</span>
      <span className="image-kind">{image.kind && image.kind !== 'original' ? image.kind.toUpperCase() : image.is_raw ? 'RAW' : 'IMAGE'}</span>
      <span className="library-filename">{image.filename}</span>
    </button>
    {failed && <button className="thumbnail-retry" aria-label={`Retry thumbnail for ${image.filename}`} onClick={() => { setAttempt(value => value + 1); setFailed(false); }}>Retry thumbnail</button>}
  </div>;
}
export function Library({ images, selectedId, onSelect, onOpen, busy, view, onViewChange }: {
  view: LibraryView; onViewChange: (patch: Partial<LibraryView>) => void;
  images: ImageRecord[]; selectedId: string | null; onSelect: (id: string) => void; onOpen: (id: string) => void; busy: boolean;
}) {
  const { page, size } = view;
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (grid.current) grid.current.scrollTop = view.scroll; }, [page, size, images.length]);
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
  return <section className="photo-library" aria-label="Photo library">
    <div className="library-toolbar"><h2>Library <span>{images.length} photographs</span></h2>
      <label>Thumbnail size <select aria-label="Thumbnail size" value={size} onChange={event => setSize(event.target.value as LibraryView['size'])}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
      <button disabled={!selectedId || busy} onClick={() => selectedId && onOpen(selectedId)}>Open in Develop</button>
    </div>
    <div ref={grid} className="library-grid" data-size={size} onScroll={event => onViewChange({ scroll: event.currentTarget.scrollTop })}>{visible.map((image, index) => <LibraryCard key={image.id} image={image} selected={image.id === selectedId} onSelect={() => onSelect(image.id)} onOpen={() => onOpen(image.id)} onKeyDown={event => keyboard(event, index)} />)}</div>
    <div className="library-pagination"><button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous page</button><span role="status" aria-live="polite">Page {page + 1} of {pages} · {images.length} photographs</span><button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next page</button></div>
  </section>;
}
