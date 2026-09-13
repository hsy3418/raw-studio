import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { Preview } from './types';
import './PhotoViewer.css';

type Position = { x: number; y: number };
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

/** Zoom is relative to the fitted preview, not full-resolution RAW inspection. */
export function PhotoViewer({ preview, alt }: { preview: Preview; alt: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: Position; pan: Position } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Position>({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fit = size.width && size.height ? Math.min(size.width / preview.width, size.height / preview.height) : 1;
  const width = preview.width * fit * zoom, height = preview.height * fit * zoom;
  const limitX = Math.max(0, (width - size.width) / 2), limitY = Math.max(0, (height - size.height) / 2);
  const position = { x: clamp(pan.x, limitX), y: clamp(pan.y, limitY) };
  function changeZoom(value: number) {
    drag.current = null;
    setZoom(Math.max(1, Math.min(4, value)));
    setPan({ x: 0, y: 0 });
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    setPan({ x: clamp(active.pan.x + event.clientX - active.start.x, limitX), y: clamp(active.pan.y + event.clientY - active.start.y, limitY) });
  }
  function stop(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return <>
    <div ref={viewport} className={`photo-viewport ${zoom > 1 ? 'zoomed' : ''}`} data-testid="photo-viewport"
      onPointerDown={(event) => {
        if (zoom === 1 || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, pan: position };
      }} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={() => { drag.current = null; }}>
      <img data-testid="photo-preview" className="photo" src={preview.image} alt={alt} draggable={false}
        style={{ width, height, marginLeft: -width / 2 + position.x, marginTop: -height / 2 + position.y }} />
    </div>
    <div className="zoom-toolbar" aria-label="Preview view controls">
      <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => changeZoom(zoom - 0.5)}>−</button>
      <output aria-label="Preview zoom" title="Magnification relative to fit. Uses the reduced-resolution preview.">{zoom === 1 ? 'Fit' : `${Math.round(zoom * 100)}% of fit`}</output>
      <button aria-label="Zoom in" disabled={zoom >= 4} onClick={() => changeZoom(zoom + 0.5)}>+</button>
      <button aria-label="Fit image" onClick={() => changeZoom(1)}>Fit</button>
      <span>{zoom > 1 ? 'Drag to pan · preview' : 'Preview zoom'}</span>
    </div>
  </>;
}
