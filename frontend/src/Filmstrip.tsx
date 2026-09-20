import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { thumbnailURL } from './Library';
import type { ImageRecord } from './types';
import './Filmstrip.css';

type FilmstripProps = {
  images: ImageRecord[]; selectedId: string | null; disabled: boolean; onSelect: (id: string) => void;
};
const PAGE_SIZE = 24;

function FilmCard({ image, selected, disabled, onSelect, onKeyDown }: {
  image: ImageRecord; selected: boolean; disabled: boolean; onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const cacheLabel = useId();
  const linked = image.source?.kind === 'linked';
  const source = thumbnailURL(image);
  const [thumbnail, setThumbnail] = useState({ source, failed: false, attempt: 0 });
  // Reset before committing a new src: never request a new revision with an old retry token.
  if (thumbnail.source !== source) setThumbnail({ source, failed: false, attempt: 0 });
  return <div className="film-card-wrap">
    <button type="button" className={`film-card${selected ? ' selected' : ''}`} title={image.filename} aria-describedby={linked ? cacheLabel : undefined} aria-label={image.filename} aria-pressed={selected} disabled={disabled} onClick={onSelect} onKeyDown={onKeyDown}>
      <span className="thumbnail">{thumbnail.failed ? <span className="file-placeholder">Thumbnail unavailable</span> : <img src={source + (thumbnail.attempt ? `&retry=${thumbnail.attempt}` : '')} loading="lazy" decoding="async" alt="" onError={() => setThumbnail(current => ({ ...current, failed: true }))} />}</span>
      <span className="image-kind">{image.kind && image.kind !== 'original' ? image.kind.toUpperCase() : image.is_raw ? 'RAW' : 'IMAGE'}</span>
      <span className="file-name">{image.filename}</span>
      {linked && <span id={cacheLabel} className="thumbnail-source-note">Cached derivative · source checked on open</span>}
    </button>
    {thumbnail.failed && <button type="button" className="filmstrip-retry" aria-label={`Retry thumbnail for ${image.filename}`} onClick={() => setThumbnail(current => ({ ...current, attempt: current.attempt + 1, failed: false }))}>Retry thumbnail</button>}
  </div>;
}

export function Filmstrip({ images, selectedId, disabled, onSelect }: FilmstripProps) {
  const selectedIndex = images.findIndex(image => image.id === selectedId);
  const selectedPage = Math.max(0, Math.floor(selectedIndex / PAGE_SIZE));
  const pages = Math.max(1, Math.ceil(images.length / PAGE_SIZE));
  const [navigation, setNavigation] = useState({ selectedId, selectedIndex, page: selectedPage });
  const page = navigation.selectedId !== selectedId || navigation.selectedIndex !== selectedIndex ? selectedPage : Math.min(navigation.page, pages - 1);
  // Adjust before committing DOM: never mount/request an obsolete page first.
  if (navigation.selectedId !== selectedId || navigation.selectedIndex !== selectedIndex || navigation.page !== page) setNavigation({ selectedId, selectedIndex, page });
  const setPage = (page: number) => setNavigation({ selectedId, selectedIndex, page });
  const visible = images.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const scroller = useRef<HTMLDivElement>(null);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  function keyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: images.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = images[Math.max(0, Math.min(next, images.length - 1))];
    setPendingFocus(target.id);
    onSelect(target.id);
  }
  useLayoutEffect(() => {
    if (!disabled && pendingFocus !== null && pendingFocus === selectedId) {
      scroller.current?.querySelector<HTMLButtonElement>('.film-card[aria-pressed="true"]')?.focus({ preventScroll: true });
      setPendingFocus(null);
    }
  }, [pendingFocus, selectedId, disabled, page]);
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const revealSelection = () => {
      const card = list.querySelector<HTMLButtonElement>('.film-card[aria-pressed="true"]');
      if (!card) return;
      const bounds = list.getBoundingClientRect();
      const item = card.getBoundingClientRect();
      const left = bounds.left + list.clientLeft;
      const right = left + list.clientWidth;
      // scrollIntoView can move the document and obscure the editor.
      if (item.left < left) list.scrollLeft += item.left - left;
      else if (item.right > right) list.scrollLeft += item.right - right;
    };
    revealSelection();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(revealSelection);
    observer.observe(list);
    return () => observer.disconnect();
  }, [selectedId, page, images.length]);
  return <div className="develop-filmstrip">
    <div ref={scroller} id="library-filmstrip" data-testid="image-list" className="filmstrip">
      {visible.map((image, index) => <FilmCard key={image.id} image={image} selected={image.id === selectedId} disabled={disabled} onSelect={() => onSelect(image.id)} onKeyDown={event => keyboard(event, page * PAGE_SIZE + index)} />)}
    </div>
    {pages > 1 && <div className="filmstrip-pagination">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous photos</button>
      <span role="status">{images.length ? page * PAGE_SIZE + 1 : 0}–{Math.min((page + 1) * PAGE_SIZE, images.length)} of {images.length} photographs</span>
      <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next photos</button>
    </div>}
  </div>;
}
