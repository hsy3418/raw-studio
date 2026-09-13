import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Point } from './types';
import './CurveEditor.css';
import { NumberInput } from './NumberInput';

export function CurveEditor({ points, disabled, onChange }: { points: Point[]; disabled: boolean; onChange: (points: Point[]) => void }) {
  const [draft, setDraft] = useState<Point[] | null>(null);
  const drag = useRef<{ pointerId: number; index: number; points: Point[]; original: Point[]; svg: SVGSVGElement; clientX: number; clientY: number } | null>(null);
  const visiblePoints = !disabled && drag.current?.original === points ? draft ?? points : points;
  useEffect(() => {
    setDraft(null);
    return () => {
      const current = drag.current;
      drag.current = null;
      if (current?.svg.hasPointerCapture(current.pointerId)) current.svg.releasePointerCapture(current.pointerId);
    };
  }, [points, disabled]);
  function position(event: PointerEvent<SVGSVGElement>): Point | null {
    try {
      // Invert the SVG transform, not its bounding box: preserveAspectRatio
      // can letterbox a non-square graph, especially in the mobile layout.
      const matrix = event.currentTarget.getScreenCTM();
      if (!matrix) return null;
      const point = event.currentTarget.createSVGPoint();
      point.x = event.clientX; point.y = event.clientY;
      const local = point.matrixTransform(matrix.inverse());
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return null;
      return { x: local.x / 256, y: 1 - local.y / 256 };
    } catch { return null; } // Detached/hidden SVGs may not have an invertible transform.
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    if (disabled || event.button !== 0 || !event.isPrimary || drag.current) return;
    const point = position(event);
    if (!point) return;
    const target = event.target as Element;
    let index = Number(target.getAttribute('data-point-index') ?? -1);
    let next = points;
    if (index < 0) {
      if (points.length >= 16 || point.x <= 0 || point.x >= 1 || point.y < 0 || point.y > 1 || points.some(p => Math.abs(p.x - point.x) < 0.00001)) return;
      index = points.findIndex(p => p.x > point.x);
      if (index < 1) return;
      next = [...points.slice(0, index), point, ...points.slice(index)];
    }
    event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { return; }
    drag.current = { pointerId: event.pointerId, index, points: next, original: points, svg: event.currentTarget, clientX: event.clientX, clientY: event.clientY };
    setDraft(next);
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || disabled || current.original !== points) return;
    if (current.clientX === event.clientX && current.clientY === event.clientY) return;
    current.clientX = event.clientX; current.clientY = event.clientY;
    const point = position(event);
    if (!point) return;
    const index = current.index, last = current.points.length - 1;
    if (index === 0) point.x = 0;
    else if (index === last) point.x = 1;
    else {
      const lower = current.points[index - 1].x + 0.00001, upper = current.points[index + 1].x - 0.00001;
      // Restored curves can have neighbors closer than the drag margin.
      point.x = lower > upper ? current.points[index].x : Math.max(lower, Math.min(upper, point.x));
    }
    point.y = Math.max(0, Math.min(1, point.y));
    current.points = current.points.map((p, i) => i === index ? point : p);
    setDraft(current.points);
  }
  function finish(event: PointerEvent<SVGSVGElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (commit) move(event);
    drag.current = null;
    setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (commit && !disabled && current.original === points && JSON.stringify(current.points) !== JSON.stringify(points)) onChange(current.points);
  }
  function update(index: number, axis: 'x' | 'y', value: number) { onChange(points.map((point, i) => i === index ? { ...point, [axis]: value } : point)); }
  function add() {
    let index = 0;
    for (let i = 1; i < points.length - 1; i++) if (points[i + 1].x - points[i].x > points[index + 1].x - points[index].x) index = i;
    const a = points[index], b = points[index + 1];
    onChange([...points.slice(0, index + 1), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ...points.slice(index + 1)]);
  }
  return <section data-testid="curve-editor" className="control-section curve-panel">
    <div className="section-heading"><h3>Master tone curve</h3><span>RGB</span></div>
    <svg className="curve-graph" viewBox="-8 -8 272 272" role="img" aria-label="Master tone curve graph" aria-disabled={disabled}
      onPointerDown={start} onPointerMove={move} onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)} onLostPointerCapture={(event) => finish(event, false)}>
      <title>Piecewise-linear master curve in display-referred sRGB</title>
      {[0, 64, 128, 192, 256].map((n) => <g key={n} className="graph-grid"><line x1={n} x2={n} y1="0" y2="256" /><line x1="0" x2="256" y1={n} y2={n} /></g>)}
      <line x1="0" y1="256" x2="256" y2="0" className="curve-identity" />
      <polyline points={visiblePoints.map((point) => `${point.x * 256},${256 - point.y * 256}`).join(' ')} className="curve-line" />
      {visiblePoints.map((point, index) => <circle key={index} data-point-index={index} cx={point.x * 256} cy={256 - point.y * 256} r="4" className="curve-point" />)}
    </svg>
    <div className="curve-axis"><span>Shadows</span><span>Highlights</span></div>
    <fieldset disabled={disabled} className="curve-fields" aria-label="Tone curve points">
      <div className="curve-row curve-column-headings" aria-hidden="true"><span>#</span><span>Input</span><span>Output</span><span /></div>
      {points.map((point, index) => <div className="curve-row" key={index}>
        <span className="point-index">{String(index + 1).padStart(2, '0')}</span>
        <NumberInput label={`Point ${index + 1} input`} value={point.x} min={index ? points[index - 1].x + 0.00001 : 0} max={index < points.length - 1 ? points[index + 1].x - 0.00001 : 1} disabled={index === 0 || index === points.length - 1} onChange={(value) => update(index, 'x', value)} />
        <NumberInput label={`Point ${index + 1} output`} value={point.y} min={0} max={1} onChange={(value) => update(index, 'y', value)} />
        {index > 0 && index < points.length - 1 ? <button className="point-remove" aria-label={`Remove point ${index + 1}`} onClick={() => onChange(points.filter((_, i) => index !== i))}>×</button> : <span className="point-anchor" aria-label="Endpoint">·</span>}
      </div>)}
      <button className="add-point" disabled={points.length >= 16} onClick={add}>Add point</button>
    </fieldset>
    <p className="panel-note">Input → output, 0–1. Linear segments between points.<br />Master curve only; no individual color channels.</p>
  </section>;
}
