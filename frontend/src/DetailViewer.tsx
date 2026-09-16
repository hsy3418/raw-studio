import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from 'react';
import { DetailController, type DetailKey, type DetailRect } from './detail-controller';
import { MAX_REGION, outputToSource, panCenter, planDetailRegion, remapCenter, sourceToOutput } from './detail-geometry';
import { frameDimensions } from './frame';
import { defaults, identityFrame, type Adjustments, type DetailRegion, type ImageRecord, type Point } from './types';

export const MIN_ZOOM = 1, MAX_ZOOM = 4, ZOOM_STEP = 1;
const KEY_STEP = 64;

export interface InspectionSource {
  image: ImageRecord;
  adjustments: Adjustments;
  before: boolean;
  disabled: boolean;
  fetchDetail: (id: string, body: import('./types').DetailRequest, signal?: AbortSignal) => Promise<DetailRegion>;
}

/** Effective framed OUTPUT dimensions; Before is the whole upright original. */
export function outputSize({ image, adjustments, before }: Pick<InspectionSource, 'image' | 'adjustments' | 'before'>) {
  const frame = before ? identityFrame() : adjustments.frame ?? identityFrame();
  const { width, height } = frameDimensions(image.width, image.height, frame);
  return { width, height, frame };
}

/**
 * Full-resolution inspection. 100% means one rendered full-resolution OUTPUT
 * pixel per CSS pixel — on a devicePixelRatio 2 display that is two device
 * pixels per CSS pixel, not one source pixel per physical panel pixel.
 */
export function DetailViewer({ source, zoom, onZoom, anchor, onAnchor, controller }: { controller: DetailController; source: InspectionSource; zoom: number; onZoom: (zoom: number) => void; anchor?: Point; onAnchor?: (anchor: Point) => void }) {
  const { image, adjustments, before } = source;
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Compare geometry by value: Before/legacy defaults create fresh frames.
  const frameKey = JSON.stringify(before ? identityFrame() : adjustments.frame ?? identityFrame());
  const output = useMemo(() => outputSize(source), [image.width, image.height, frameKey]);
  const [center, setCenter] = useState<Point>(() => anchor ? sourceToOutput(anchor, image.width, image.height, output.frame) : { x: output.width / 2, y: output.height / 2 });
  const [centerFrame, setCenterFrame] = useState(output.frame);
  // Remap before committing a frame change, never after painting its old centre.
  if (centerFrame !== output.frame) {
    setCenter(remapCenter(center, image.width, image.height, centerFrame, output.frame));
    setCenterFrame(output.frame);
  }
  const [dpr, setDpr] = useState(() => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));

  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => setSize({
      width: Math.min(MAX_REGION, element.clientWidth),
      height: Math.min(MAX_REGION, element.clientHeight),
    });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const update = () => setDpr(window.devicePixelRatio || 1);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => () => controller.cancel(), [controller]);

  const plan = size.width && size.height
    ? planDetailRegion({ outputWidth: output.width, outputHeight: output.height, viewportWidth: size.width, viewportHeight: size.height, zoom, center })
    : null;
  useLayoutEffect(() => {
    if (!plan) return;
    // Store what is actually visible after crop/resize/zoom clamping.
    if (center.x !== plan.center.x || center.y !== plan.center.y) setCenter(plan.center);
    onAnchor?.(outputToSource(plan.center, image.width, image.height, output.frame));
  }, [plan?.center.x, plan?.center.y, center.x, center.y, output.frame, image.width, image.height, onAnchor]);
  const key: DetailKey = { id: image.id, before, adjustments: before ? defaults(image.kind) : adjustments };
  const requestKey = `${key.id}|${key.before}|${JSON.stringify(key.adjustments)}`;
  const rect: DetailRect | null = plan && { x: plan.x, y: plan.y, width: plan.width, height: plan.height };
  const rectKey = rect && `${rect.x},${rect.y},${rect.width},${rect.height}`;
  useEffect(() => {
    if (!rect) return;
    controller.request(key, rect);
    // Identity strings keep a stable dependency without re-requesting per render.
  }, [controller, requestKey, rectKey]);

  const move = useCallback((dx: number, dy: number) => {
    setCenter(current => {
      const geometry = { outputWidth: output.width, outputHeight: output.height, viewportWidth: size.width, viewportHeight: size.height, zoom };
      const visible = planDetailRegion({ ...geometry, center: current }).center;
      return planDetailRegion({ ...geometry, center: panCenter(visible, dx, dy, zoom) }).center;
    });
  }, [zoom, output.width, output.height, size.width, size.height]);

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    // Consume only whole output pixels; retain fractional drag distance so
    // high-frequency one-CSS-pixel events still pan at 200–400%.
    const dx = Math.trunc((event.clientX - active.x) / zoom) * zoom;
    const dy = Math.trunc((event.clientY - active.y) / zoom) * zoom;
    if (dx || dy) move(dx, dy);
    drag.current = { id: event.pointerId, x: active.x + dx, y: active.y + dy };
  }
  function pointerStop(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const step = KEY_STEP;
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
    };
    const delta = deltas[event.key];
    if (!delta) return;
    event.preventDefault();
    move(delta[0], delta[1]);
  }

  const region = state.region;
  // Only a region matching the current representation may be shown as detail.
  const displayed = region && state.requestKey === `${requestKey}|${rectKey}` && region.representation === (before ? 'before' : 'edited') ? region : null;
  const scale = Math.max(1, zoom);
  return <>
    <div className="detail-viewport" data-testid="detail-viewport" ref={viewport} tabIndex={0}
      role="group" aria-label="Full-resolution detail"
      onKeyDown={keyboard}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button')) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }} onPointerMove={pointerMove} onPointerUp={pointerStop} onPointerCancel={pointerStop}
      onLostPointerCapture={() => { drag.current = null; }}>
      {displayed && <img className="detail-region" data-testid="detail-region" src={displayed.image} draggable={false}
        alt={`${displayed.representation === 'before' ? 'Before' : 'Edited'} full-resolution detail of ${image.filename}`}
        data-x={displayed.x} data-y={displayed.y}
        data-output-width={displayed.output_width} data-output-height={displayed.output_height}
        style={{
          width: displayed.width * scale, height: displayed.height * scale,
          marginLeft: plan ? plan.offsetX : 0, marginTop: plan ? plan.offsetY : 0,
          imageRendering: zoom > 1 ? 'pixelated' : 'auto',
        }} />}
      {state.loading && <p className="detail-status" role="status">Loading full-resolution detail…</p>}
      {state.retryable && <div className="detail-error" role="alert"><span>{state.error}</span>
        <button onClick={() => controller.retry()}>Retry detail</button></div>}
    </div>
    <div className="zoom-toolbar detail-toolbar" aria-label="Detail view controls">
      <button aria-label="Zoom out" disabled={zoom <= MIN_ZOOM} onClick={() => onZoom(zoom - ZOOM_STEP)}>−</button>
      <output aria-label="Detail zoom" title="100% draws one full-resolution output pixel per CSS pixel.">{Math.round(zoom * 100)}%</output>
      <button aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => onZoom(zoom + ZOOM_STEP)}>+</button>
      <span className="detail-semantics">1 output px = {zoom} CSS px · {dpr === 1 ? '1 device px per CSS px' : `${dpr} device px per CSS px`}</span>
    </div>
  </>;
}
