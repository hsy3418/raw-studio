import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { Frame, Preview } from './types';
import { frameDimensions } from './frame';
import { DetailViewer, MAX_ZOOM, MIN_ZOOM, outputSize, type InspectionSource } from './DetailViewer';
import { DetailController } from './detail-controller';
import { outputToSource } from './detail-geometry';
import './PhotoViewer.css';

type Position = { x: number; y: number };
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

/** Zoom is relative to the fitted preview, not full-resolution RAW inspection. */
export function PhotoViewer({ preview, previewFrame, alt, inspection }: { preview: Preview; previewFrame?: Frame | null; alt: string; inspection?: InspectionSource }) {
  const inspectionRef = useRef(inspection);
  inspectionRef.current = inspection;
  const [controller] = useState(() => new DetailController((...args) => inspectionRef.current!.fetchDetail(...args)));
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: Position; pan: Position } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Position>({ x: 0, y: 0 });
  const [inspecting, setInspecting] = useState(false);
  const [detailZoom, setDetailZoom] = useState(MIN_ZOOM);
  const anchor = useRef<Position | undefined>(undefined);
  const [photoId, setPhotoId] = useState(inspection?.image.id);
  if (photoId !== inspection?.image.id) {
    setPhotoId(inspection?.image.id);
    setInspecting(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    anchor.current = undefined;
  }
  if (inspecting && inspection?.disabled) {
    setInspecting(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [inspecting]);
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
  if (inspection && inspecting) return <>
    <DetailViewer controller={controller} source={inspection} anchor={anchor.current} onAnchor={value => { anchor.current = value; }} zoom={detailZoom} onZoom={(value) => setDetailZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)))} />
    <div className="zoom-toolbar detail-mode-toolbar" aria-label="Preview view controls">
      <button aria-label="Fit image" onClick={() => { setInspecting(false); changeZoom(1); }}>Fit</button>
      <button aria-pressed={true} onClick={() => { setDetailZoom(MIN_ZOOM); }}>100%</button>
    </div>
  </>;
  return <>
    <div ref={viewport} className={`photo-viewport ${zoom > 1 ? 'zoomed' : ''}`} data-testid="photo-viewport"
      onPointerDown={(event) => {
        if (zoom === 1 || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, pan: position };
      }} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={() => { drag.current = null; }}>
      <img data-testid="photo-preview" className="photo" src={preview.image} alt={alt} draggable={false}
        onDoubleClick={event => {
          if (!inspection || inspection.disabled) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (!bounds.width || !bounds.height) return;
          // Hit-test the pixels on screen, not the requested (possibly pending) Frame/Before.
          const frame = previewFrame ?? outputSize(inspection).frame;
          const output = frameDimensions(inspection.image.width, inspection.image.height, frame);
          anchor.current = outputToSource({
            x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * output.width,
            y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * output.height,
          }, inspection.image.width, inspection.image.height, frame);
          setInspecting(true); setDetailZoom(MIN_ZOOM);
        }}
        style={{ width, height, marginLeft: -width / 2 + position.x, marginTop: -height / 2 + position.y }} />
    </div>
    <div className="zoom-toolbar" aria-label="Preview view controls">
      <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => changeZoom(zoom - 0.5)}>−</button>
      <output aria-label="Preview zoom" title="Magnification relative to fit. Uses the reduced-resolution preview.">{zoom === 1 ? 'Fit' : `${Math.round(zoom * 100)}% of fit`}</output>
      <button aria-label="Zoom in" disabled={zoom >= 4} onClick={() => changeZoom(zoom + 0.5)}>+</button>
      <button aria-label="Fit image" onClick={() => changeZoom(1)}>Fit</button>
      {inspection && <button aria-pressed={false} disabled={inspection.disabled} title="Inspect one full-resolution output pixel per CSS pixel" onClick={() => { setInspecting(true); setDetailZoom(MIN_ZOOM); }}>100%</button>}
      <span>{zoom > 1 ? 'Drag to pan · preview' : 'Preview zoom'}</span>
    </div>
  </>;
}
