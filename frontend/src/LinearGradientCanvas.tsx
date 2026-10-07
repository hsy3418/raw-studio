import { useId, useRef, useState, useLayoutEffect, type KeyboardEvent, type PointerEvent } from 'react';
import type { GradientMask as LocalMask, Point } from './types';
import { gradientGeometry, moveLinearMask, type GradientHandle } from './local-masks';
export interface LinearGradientCanvasProps {
  mask: LocalMask | null; width: number; height: number; src: string; filename: string;
  identity: string; revision: string; disabled: boolean; overlay: boolean; onChange: (mask: LocalMask) => void; onPreviewError?: () => void; onPreviewLoad?: () => void; previewAttempt?: number;
}
export function LinearGradientCanvas({ mask, width, height, src, filename, disabled, overlay, onChange, identity, revision, onPreviewError, onPreviewLoad, previewAttempt = 0 }: LinearGradientCanvasProps) {
  const id = useId();
  const canvas = useRef<SVGSVGElement>(null);
  const [handleScale, setHandleScale] = useState(width / 640);
  useLayoutEffect(() => {
    const svg = canvas.current;
    if (!svg) return;
    const resize = () => {
      const transform = svg.getScreenCTM?.();
      const scale = transform ? Math.hypot(transform.a, transform.b) : 0;
      if (Number.isFinite(scale) && scale > 0) setHandleScale(1 / scale);
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize); observer.observe(svg);
    return () => observer.disconnect();
  }, [width, height]);
  const [draft, setDraft] = useState<LocalMask | null>(null);
  const drag = useRef<{ pointerId: number; original: LocalMask; handle: GradientHandle; origin: Point; inverse: DOMMatrix; svg: SVGSVGElement; identity: string; revision: string } | null>(null);
  function release() {
    const current = drag.current; drag.current = null;
    try { if (current?.svg.hasPointerCapture(current.pointerId)) current.svg.releasePointerCapture(current.pointerId); } catch { /* Capture can be lost on detach. */ }
  }
  function cancel() { release(); setDraft(null); }
  useLayoutEffect(() => { setDraft(null); return release; }, [mask, disabled, identity, revision, width, height]);
  useLayoutEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); cancel(); }
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, []);
  const visible = !disabled && drag.current?.original === mask ? draft ?? mask : mask;
  const geometry = visible ? gradientGeometry(visible, width, height) : null;
  function position(event: PointerEvent<SVGSVGElement>, inverse: DOMMatrix): Point | null {
    try {
      const p = event.currentTarget.createSVGPoint(); p.x = event.clientX; p.y = event.clientY;
      const q = p.matrixTransform(inverse);
      return Number.isFinite(q.x) && Number.isFinite(q.y) ? { x: q.x / width, y: q.y / height } : null;
    } catch { return null; }
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    if (!mask || disabled || drag.current || event.button !== 0 || !event.isPrimary) return;
    if (!(event.target as Element).closest('[data-handle]')) return;
    try {
      const inverse = event.currentTarget.getScreenCTM()?.inverse();
      if (!inverse) return;
      const origin = position(event, inverse); if (!origin) return;
      // Hit circles overlap on fitted panoramas: paint order is not user intent.
      // The SVG preserves aspect ratio, so source-pixel distance matches screen distance.
      const center = { x: (mask.start.x + mask.end.x) / 2, y: (mask.start.y + mask.end.y) / 2 };
      let handle: GradientHandle = 'start'; let nearest = Infinity;
      for (const candidate of ['start', 'end', 'translate'] as const) {
        const point = candidate === 'translate' ? center : mask[candidate];
        const distance = ((origin.x - point.x) * width) ** 2 + ((origin.y - point.y) * height) ** 2;
        if (distance < nearest) { handle = candidate; nearest = distance; }
      }
      event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault();
      event.currentTarget.querySelector<SVGGElement>(`[data-handle="${handle}"]`)?.focus({ preventScroll: true });
      drag.current = { pointerId: event.pointerId, original: mask, handle, origin, inverse, svg: event.currentTarget, identity, revision };
    } catch { /* Detached SVG or unavailable capture: do not begin an unsafe drag. */ }
  }
  function next(event: PointerEvent<SVGSVGElement>): LocalMask | null {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || disabled || current.original !== mask || current.identity !== identity || current.revision !== revision) return null;
    const point = position(event, current.inverse); if (!point) return null;
    if (point.x === current.origin.x && point.y === current.origin.y) return current.original;
    return moveLinearMask(current.original, current.handle, current.handle === 'translate' ? { x: point.x - current.origin.x, y: point.y - current.origin.y } : point);
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    const current = drag.current; if (!current || current.pointerId !== event.pointerId) return;
    const result = next(event); cancel();
    if (result && JSON.stringify(result) !== JSON.stringify(mask)) onChange(result);
  }
  function keyboard(event: KeyboardEvent<SVGGElement>, handle: GradientHandle) {
    if (disabled || !mask || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); cancel();
    const step = event.shiftKey ? .001 : .01;
    const offset = { x: event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, y: event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0 };
    const point = handle === 'translate' ? offset : { x: mask[handle].x + offset.x, y: mask[handle].y + offset.y };
    const result = moveLinearMask(mask, handle, point);
    if (JSON.stringify(result) !== JSON.stringify(mask)) onChange(result);
  }
  const ellipse = visible?.kind === 'radial' && geometry ? {
    cx: (geometry.start.x + geometry.end.x) / 2, cy: (geometry.start.y + geometry.end.y) / 2,
    rx: (geometry.end.x - geometry.start.x) / 2, ry: (geometry.end.y - geometry.start.y) / 2,
    feather: visible.feather,
  } : null;
  return <svg ref={canvas} className="linear-gradient-canvas" viewBox={`0 0 ${width} ${height}`} role="region" aria-label={ellipse ? 'Radial mask canvas' : 'Linear mask canvas'} aria-disabled={disabled}
    onPointerDown={start} onPointerMove={event => { const result = next(event); if (result) setDraft(result); }} onPointerUp={finish}
    onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) cancel(); }} onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancel(); }}>
    <foreignObject width={width} height={height} pointerEvents="none">
      <img key={`${identity}:${src}:${previewAttempt}`} src={src} onLoad={onPreviewLoad} onError={onPreviewError} alt={`Whole upright preview of ${filename}`} data-testid="linear-gradient-preview" style={{ display: 'block', width: '100%', height: '100%' }} />
    </foreignObject>
    {mask && geometry && <>
      <defs>
        <clipPath id={`${id}-clip`}><rect width={width} height={height} /></clipPath>
        {ellipse ? <radialGradient id={`${id}-weight`} gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform={`translate(${ellipse.cx} ${ellipse.cy}) scale(${ellipse.rx} ${ellipse.ry})`}>
          <stop offset={1 - ellipse.feather} stopColor="#ff4578" stopOpacity={mask.inverted ? 0 : .45} />
          <stop offset="1" stopColor="#ff4578" stopOpacity={mask.inverted ? .45 : 0} />
        </radialGradient> : <linearGradient id={`${id}-weight`} gradientUnits="userSpaceOnUse" x1={geometry.start.x} y1={geometry.start.y} x2={geometry.end.x} y2={geometry.end.y}>
          <stop offset="0" stopColor="#ff4578" stopOpacity={mask.inverted ? .45 : 0} />
          <stop offset="1" stopColor="#ff4578" stopOpacity={mask.inverted ? 0 : .45} />
        </linearGradient>}
      </defs>
      <g clipPath={`url(#${id}-clip)`} pointerEvents="none">
        {overlay && mask.enabled && mask.exposure !== 0 && <rect data-testid="linear-gradient-overlay" width={width} height={height} fill={`url(#${id}-weight)`} />}
        {!ellipse && geometry.boundaries.map(([a, b], index) => <line key={index} data-boundary={(index === 0) !== mask.inverted ? 'zero' : 'full'} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="gradient-boundary" vectorEffect="non-scaling-stroke" />)}
        {ellipse ? <>
          <rect x={geometry.start.x} y={geometry.start.y} width={ellipse.rx * 2} height={ellipse.ry * 2} fill="none" className="gradient-boundary" vectorEffect="non-scaling-stroke" />
          {[1, 1 - ellipse.feather].map((radius, index) => <ellipse key={index} data-testid={`radial-boundary-${index}`} cx={ellipse.cx} cy={ellipse.cy} rx={ellipse.rx * radius} ry={ellipse.ry * radius} fill="none" className="gradient-axis" vectorEffect="non-scaling-stroke" />)}
        </> : <line data-testid="linear-gradient-axis" x1={geometry.start.x} y1={geometry.start.y} x2={geometry.end.x} y2={geometry.end.y} className="gradient-axis" vectorEffect="non-scaling-stroke" />}
      </g>
      {(['start', 'end', 'translate'] as const).map(handle => {
        const point = handle === 'translate' ? { x: (geometry.start.x + geometry.end.x) / 2, y: (geometry.start.y + geometry.end.y) / 2 } : geometry[handle];
        return <g key={handle} onKeyDown={event => keyboard(event, handle)} role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label={ellipse ? handle === 'translate' ? 'Move radial mask' : handle === 'start' ? 'Resize radial mask top-left' : 'Resize radial mask bottom-right' : handle === 'translate' ? 'Move linear mask' : `Move linear mask ${handle}`} data-handle={handle} data-testid={`linear-gradient-${handle}`} className="gradient-handle">
          <circle cx={point.x} cy={point.y} r={Math.max(Math.max(width, height) * .012, 22 * handleScale)} fill="transparent" stroke="transparent" strokeWidth="0" vectorEffect="non-scaling-stroke" />
          <circle cx={point.x} cy={point.y} r={Math.max(Math.max(width, height) * .008, 8 * handleScale)} className="gradient-handle-dot" vectorEffect="non-scaling-stroke" pointerEvents="none" />
        </g>;
      })}
    </>}
  </svg>;
}
