import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react';
import type { BrushMask, BrushStroke, Point } from './types';
import type { LinearGradientCanvasProps } from './LinearGradientCanvas';
import { BRUSH_CAPACITY_MESSAGE } from './local-masks';
import { BrushOverlay } from './BrushOverlay';
import { flushSync } from 'react-dom';
import { StrokeSimplifier, quantizeCoordinate } from './brush-geometry';

export interface BrushDraftUsage { points: number; strokes: number; rejected: boolean }

interface Props extends Omit<LinearGradientCanvasProps, 'mask' | 'onChange'> {
  describedBy?: string;
  mask: BrushMask; tool: Omit<BrushStroke, 'points'>; remainingPoints: number; remainingStrokes: number;
  onChange: (mask: BrushMask) => void; onReject: (message: string) => void;
  onDraftUsage?: (usage: BrushDraftUsage | null) => void;
}

export function BrushMaskCanvas({ describedBy, mask, width, height, src, filename, identity, revision, disabled, overlay, onChange, onReject, onDraftUsage, tool, remainingPoints, remainingStrokes, onPreviewError, onPreviewLoad, previewAttempt = 0 }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<BrushStroke | null>(null);
  const [cursor, setCursor] = useState<Point>({ x: .5, y: .5 });
  const gesture = useRef<{ id: number; node: SVGSVGElement; inverse: DOMMatrix; sampler: StrokeSimplifier; mask: BrushMask; tool: Omit<BrushStroke, 'points'>; reported: boolean } | null>(null);
  function release() {
    const g = gesture.current; gesture.current = null;
    try { if (g?.node.hasPointerCapture(g.id)) g.node.releasePointerCapture(g.id); } catch { /* detached capture */ }
  }
  function cancel() { release(); setDraft(null); onDraftUsage?.(null); }
  const current = useRef({ mask, disabled, identity, revision, width, height, tool, remainingPoints, remainingStrokes });
  useLayoutEffect(() => {
    current.current = { mask, disabled, identity, revision, width, height, tool, remainingPoints, remainingStrokes };
  });
  useLayoutEffect(() => { cancel(); }, [mask, disabled, identity, revision, width, height, tool]);
  useLayoutEffect(() => release, []);
  useLayoutEffect(() => {
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && gesture.current) { e.preventDefault(); e.stopPropagation(); cancel(); }
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, []);
  function append(event: PointerEvent<SVGSVGElement>) {
    const g = gesture.current; if (!g || g.id !== event.pointerId || disabled) return;
    let last: Point | null = null;
    const consume = (e: { clientX: number; clientY: number }) => {
      const p = g.node.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
      const q = p.matrixTransform(g.inverse);
      last = { x: q.x / g.sampler.width, y: q.y / g.sampler.height };
      g.sampler.push(last);
    };
    // Do not copy/queue coalesced batches. Complete the sequence before any
    // visual update, even after terminal rejection; event grouping is irrelevant.
    for (const e of event.nativeEvent.getCoalescedEvents?.() ?? []) consume(e);
    consume(event);
    if (g.sampler.rejected) {
      setDraft(null); onDraftUsage?.({ points: 0, strokes: 0, rejected: true });
      if (!g.reported) {
        g.reported = true;
        onReject(g.sampler.reason === 'outside source or nonfinite'
          ? 'Stroke not added: keep the entire stroke inside the photograph.' : BRUSH_CAPACITY_MESSAGE);
      }
      return;
    }
    if (last) setCursor(last);
    const points = g.sampler.snapshot();
    setDraft(previous => previous && previous.points.length === points.length && previous.points.every((p, i) => p.x === points[i].x && p.y === points[i].y) ? previous : { ...g.tool, points });
    onDraftUsage?.({ points: points.length, strokes: 1, rejected: false });
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    if (disabled || !mask.enabled || gesture.current || event.button !== 0 || !event.isPrimary) return;
    try {
      const node = event.currentTarget;
      event.preventDefault();
      // Blur may commit a staged tool field. Finish that transaction before
      // capturing a gesture, then read the committed tool rather than this
      // pointer handler's pre-blur render closure.
      flushSync(() => node.focus({ preventScroll: true }));
      const next = current.current;
      if (!node.isConnected || next.disabled || !next.mask.enabled || next.mask !== mask
          || next.identity !== identity || next.revision !== revision
          || next.width !== width || next.height !== height) return;
      const inverse = node.getScreenCTM()?.inverse(); if (!inverse) return;
      node.setPointerCapture(event.pointerId);
      const sampler = new StrokeSimplifier({ width: next.width, height: next.height, radius: next.tool.radius,
        operation: next.tool.operation, committedVertices: 64 - next.remainingPoints, committedStrokes: 32 - next.remainingStrokes });
      gesture.current = { id: event.pointerId, node, inverse, sampler, mask: next.mask, tool: { ...next.tool }, reported: false }; append(event);
    } catch { cancel(); }
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    append(event); const g = gesture.current; cancel();
    const result = g?.sampler.finish();
    if (g && result?.accepted) onChange({ ...g.mask, strokes: [...g.mask.strokes, { ...g.tool, points: result.points }] });
  }
  function keyboard(event: KeyboardEvent<SVGSVGElement>) {
    if (disabled || !mask.enabled) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault(); cancel(); const step = event.shiftKey ? .001 : .01;
      setCursor(p => ({ x: Math.max(0, Math.min(1, p.x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0))), y: Math.max(0, Math.min(1, p.y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0))) }));
    } else if (event.key === ' ') {
      event.preventDefault(); if (event.repeat) return; cancel();
      if (remainingPoints < 1 || remainingStrokes < 1) { onReject(BRUSH_CAPACITY_MESSAGE); return; }
      onChange({ ...mask, strokes: [...mask.strokes, { ...tool, points: [{ x: quantizeCoordinate(cursor.x), y: quantizeCoordinate(cursor.y) }] }] });
    }
  }
  const visible = useMemo(() => draft ? { ...mask, strokes: [...mask.strokes, draft] } : mask, [mask, draft]);
  return <svg ref={svg} className="linear-gradient-canvas brush-mask-canvas" viewBox={`0 0 ${width} ${height}`} role="region" aria-label="Brush mask canvas" aria-describedby={describedBy} aria-disabled={disabled || !mask.enabled} tabIndex={disabled ? -1 : 0}
    onKeyDown={keyboard} onPointerDown={start} onPointerMove={append} onPointerUp={finish} onPointerCancel={event => { if (gesture.current?.id === event.pointerId) cancel(); }} onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancel(); }}>
    <foreignObject width={width} height={height} pointerEvents="none"><img key={`${identity}:${src}:${previewAttempt}`} src={src} onLoad={onPreviewLoad} onError={onPreviewError} alt={`Whole upright preview of ${filename}`} data-testid="linear-gradient-preview" style={{ width: '100%', height: '100%', display: 'block' }} /></foreignObject>
    {overlay && !disabled && mask.enabled && mask.exposure !== 0 && <BrushOverlay key={`${identity}:${revision}`} mask={visible} width={width} height={height} onError={onReject} />}
    <circle data-testid="brush-cursor" cx={cursor.x * width} cy={cursor.y * height} r={tool.radius * Math.max(width, height)} fill="none" stroke="white" strokeWidth="2" vectorEffect="non-scaling-stroke" pointerEvents="none" />
  </svg>;
}
