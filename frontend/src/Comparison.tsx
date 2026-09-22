import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from 'react';
import { api } from './api';
import { isComparisonEscape } from './comparison-keyboard';
import { ComparisonController, comparisonRequestKey, type ComparisonRequest, type PaneIndex } from './comparison-controller';
import { panCenter, planDetailRegion } from './detail-geometry';
import { comparisonPlan, outputToAnchor } from './comparison-geometry';
import type { ComparisonItem, ComparisonProps } from './comparison-types';
import { defaults, type Point } from './types';
import './Comparison.css';

type PaneView = { item: ComparisonItem; before: boolean; mode: 'fit' | 'detail'; zoom: number; anchor: Point };
type ViewChange = Partial<Pick<PaneView, 'mode' | 'zoom' | 'anchor'>>;

/** Keep the physical fetch slot alive even when an entry snapshot changes. */
export function Comparison(props: ComparisonProps) {
  const [controller] = useState(() => new ComparisonController(api));
  useLayoutEffect(() => () => controller.cancel(), [controller]);
  return <ComparisonSession key={JSON.stringify(props.items)} {...props} controller={controller} />;
}

function ComparisonSession({ items, disabled, controller, onClose, onEdit, error }: ComparisonProps & { controller: ComparisonController }) {
  const [views, setViews] = useState<[PaneView, PaneView]>(() => items.map(item => ({ item: structuredClone(item), before: false, mode: 'fit', zoom: 1, anchor: { x: .5, y: .5 } })) as [PaneView, PaneView]);
  const [linked, setLinked] = useState(true);
  const active = useRef(0);
  const visibleAnchors = useRef<[Point | null, Point | null]>([null, null]);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const blocked = disabled || editing;
  const alive = useRef(true);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useLayoutEffect(() => { if (blocked) controller.cancel(); }, [blocked, controller]);
  function close() { controller.cancel(); onClose(); }
  async function edit(pane: PaneIndex) {
    if (blocked) return;
    controller.cancel(); setEditing(true); setEditError(null);
    try {
      const opened = await onEdit(views[pane].item.image.id);
      if (alive.current && !opened) setEditError('Could not open photograph in Develop. Your comparison edits are unchanged.');
    } catch (reason) {
      if (alive.current) setEditError(reason instanceof Error ? reason.message : 'Could not open photograph in Develop.');
    } finally { if (alive.current) setEditing(false); }
  }
  useEffect(() => {
    const keyboard = (event: globalThis.KeyboardEvent) => {
      if (editing || !isComparisonEscape(event)) return;
      event.preventDefault(); close();
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [controller, onClose, editing]);
  useLayoutEffect(() => () => controller.cancel(), [controller]);
  function change(index: number, patch: ViewChange) {
    active.current = index;
    setViews(current => current.map((v, i) => linked || i === index ? { ...v, ...patch } : v) as [PaneView, PaneView]);
  }
  return <section className="comparison" aria-label="Photo comparison">
    <header className="comparison-header">
    <button onClick={close} disabled={editing}>Back to Library</button>
    <button disabled={blocked} onClick={() => { controller.cancel(); active.current = 1 - active.current; setViews(([left, right]) => [right, left]); }}>Swap sides</button>
    <label><input type="checkbox" disabled={blocked} checked={linked} onChange={event => {
      if (event.target.checked) { const { zoom, mode } = views[active.current];
        const anchor = visibleAnchors.current[active.current] ?? views[active.current].anchor;
        setViews(current => current.map(v => ({ ...v, anchor, zoom, mode })) as [PaneView, PaneView]); }
      setLinked(event.target.checked);
    }} />Link pan and zoom</label>
    <button disabled={blocked} onClick={() => { void edit(0); }}>Edit left</button>
    <button disabled={blocked} onClick={() => { void edit(1); }}>Edit right</button>
    </header>
    {(error || editError) && <p role="alert">{error || editError}</p>}
    {disabled && <p role="status">Comparison paused while another operation is active.</p>}
    <p>Linked positions may clamp to different crops</p>
    <div className="comparison-panes">{views.map((view, index) => <ComparisonPane key={view.item.image.id}
      view={view} pane={index as PaneIndex} controller={controller} disabled={blocked} onVisibleAnchor={anchor => { visibleAnchors.current[index] = anchor; }} onActive={() => { active.current = index; }} onChange={patch => change(index, patch)}
      onBefore={() => { active.current = index; setViews(current => current.map((v, i) => i === index ? { ...v, before: !v.before } : v) as [PaneView, PaneView]); }} />)}</div>
  </section>;
}

function ComparisonPane({ view, pane, controller, disabled, onBefore, onChange, onActive, onVisibleAnchor }: {
  view: PaneView; pane: PaneIndex; controller: ComparisonController; disabled: boolean; onBefore: () => void; onChange: (patch: ViewChange) => void; onActive: () => void; onVisibleAnchor: (anchor: Point) => void;
}) {
  const { item, before, mode, zoom, anchor } = view; const { image } = item;
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const element = viewport.current;
    const id = drag.current?.id;
    drag.current = null;
    if (id !== undefined && element?.hasPointerCapture?.(id)) element.releasePointerCapture(id);
  }, [disabled, pane, before, mode]);
  const [decodedKey, setDecodedKey] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => setSize(current => {
      const width = element.clientWidth, height = element.clientHeight;
      return current.width === width && current.height === height ? current : { width, height };
    });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)[pane];
  const plan = comparisonPlan(image, item.adjustments, before, anchor, zoom, size);
  // Passive clamping is observational only. The parent reads this ref solely
  // for the explicit Re-link gesture; it never updates another pane on render.
  useLayoutEffect(() => { onVisibleAnchor(mode === 'detail' ? outputToAnchor(plan.center, image.width, image.height, plan.frame) : anchor); });
  const identity = { id: image.id, generation: JSON.stringify([image.created_at, image.source, image.width, image.height, item.adjustments]),
    before, adjustments: before ? defaults(image.kind) : item.adjustments };
  const request: ComparisonRequest = mode === 'fit' ? { ...identity, kind: 'preview' } : {
    ...identity, kind: 'detail', x: plan.x, y: plan.y, width: plan.width, height: plan.height,
    outputWidth: plan.outputWidth, outputHeight: plan.outputHeight, sourceWidth: image.width, sourceHeight: image.height,
    viewportWidth: size.width, viewportHeight: size.height, zoom,
  };
  const requestKey = comparisonRequestKey(request);
  useLayoutEffect(() => { setDecodedKey(null); }, [requestKey, disabled, pane]);
  useLayoutEffect(() => { if (!disabled && (mode === 'fit' || size.width > 0 && size.height > 0)) controller.request(pane, request); }, [controller, pane, disabled, requestKey]);
  function move(dx: number, dy: number) {
    if (disabled || mode !== 'detail') return;
    const center = planDetailRegion({ outputWidth: plan.outputWidth, outputHeight: plan.outputHeight,
      viewportWidth: size.width, viewportHeight: size.height, zoom, center: panCenter(plan.center, dx, dy, zoom) }).center;
    // Only a USER gesture publishes an anchor; passive planning never does.
    onChange({ anchor: outputToAnchor(center, image.width, image.height, plan.frame) });
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || disabled || mode !== 'detail') return;
    const delta: Record<string, [number, number]> = { ArrowLeft: [64, 0], ArrowRight: [-64, 0], ArrowUp: [0, 64], ArrowDown: [0, -64] };
    if (delta[event.key]) { event.preventDefault(); move(...delta[event.key]); }
  }
  function pointerStart(event: PointerEvent<HTMLDivElement>) {
    if (disabled || mode !== 'detail' || event.button !== 0 || !event.isPrimary || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.target as Element).closest('button,input,select,textarea,[contenteditable]')) return;
    event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); onActive();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current; if (!start || start.id !== event.pointerId) return;
    const dx = Math.trunc((event.clientX - start.x) / zoom) * zoom;
    const dy = Math.trunc((event.clientY - start.y) / zoom) * zoom;
    if (dx || dy) move(dx, dy);
    drag.current = { id: start.id, x: start.x + dx, y: start.y + dy };
  }
  function pointerStop(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  const matching = !disabled && state.requestKey === requestKey;
  const preview = matching && mode === 'fit' ? state.preview : null;
  const region = matching && mode === 'detail' ? state.region : null;
  return <section className="comparison-pane" onFocusCapture={onActive} aria-label={pane === 0 ? 'Left photograph' : 'Right photograph'}>
    <header><strong>{image.filename}</strong><span>{!image.kind || image.kind === 'original' ? 'Original' : `Derived · ${image.kind.toUpperCase()}`}</span>
      <span>{before ? 'Before' : item.editState === 'unsaved' ? 'Current edits (unsaved)' : 'Saved edits'}</span></header>
    <div className="comparison-controls">
      <button aria-pressed={before} disabled={disabled} onClick={onBefore}>Before</button>
      <button aria-pressed={mode === 'fit'} disabled={disabled} onClick={() => onChange({ mode: 'fit' })}>Fit</button>
      <button aria-pressed={mode === 'detail' && zoom === 1} disabled={disabled} onClick={() => onChange({ mode: 'detail', zoom: 1 })}>100%</button>
      <button aria-label="Zoom out" disabled={disabled || mode === 'fit' || zoom <= 1} onClick={() => onChange({ zoom: zoom - 1 })}>−</button>
      <output aria-label="Detail zoom">{mode === 'fit' ? 'Fit' : `${zoom * 100}%`}</output>
      <button aria-label="Zoom in" disabled={disabled || mode === 'detail' && zoom >= 4} onClick={() => onChange({ mode: 'detail', zoom: mode === 'fit' ? 1 : zoom + 1 })}>+</button>
    </div>
    <div className="comparison-viewport" data-mode={mode} data-testid="comparison-viewport" ref={viewport} tabIndex={0} role="group" onKeyDown={keyboard} onPointerDown={pointerStart} onPointerMove={pointerMove} onPointerUp={pointerStop} onPointerCancel={pointerStop} onLostPointerCapture={() => { drag.current = null; }} aria-label={mode === 'detail' ? 'Full-resolution detail' : 'Reduced preview'}>
      {preview && <img className="comparison-preview" data-testid="comparison-preview" key={requestKey} src={preview.image} onError={() => controller.rejectImage(pane, requestKey, 'Preview could not be decoded. Please retry.')} alt={`${before ? 'Before' : 'Edited'} reduced preview of ${image.filename}`} draggable={false} />}
      {region && <img className="comparison-detail" data-testid="comparison-detail" key={requestKey} src={region.image} draggable={false}
        onError={() => { setDecodedKey(null); controller.rejectImage(pane, requestKey, 'Detail could not be decoded. Please retry.'); }}
        onLoad={event => {
          if (event.currentTarget.naturalWidth !== region.width || event.currentTarget.naturalHeight !== region.height) {
            setDecodedKey(null); controller.rejectImage(pane, requestKey, 'Invalid full-resolution detail dimensions. Please retry.');
          } else setDecodedKey(requestKey);
        }}
        alt={`${before ? 'Before' : 'Edited'} full-resolution detail of ${image.filename}`} data-x={region.x} data-y={region.y}
        data-output-width={region.output_width} data-output-height={region.output_height}
        style={{ visibility: decodedKey === requestKey ? 'visible' : 'hidden', width: region.width * zoom, height: region.height * zoom, marginLeft: plan.offsetX, marginTop: plan.offsetY, imageRendering: zoom > 1 ? 'pixelated' : 'auto' }} />}
      {!disabled && state.loading && <p role="status">{mode === 'fit' ? 'Loading preview…' : 'Loading full-resolution detail…'}</p>}
      {matching && state.error && <div className="comparison-error" role="alert"><span>{state.error}</span>
        <button disabled={disabled} onClick={() => controller.retry(pane)}>{mode === 'fit' ? 'Retry preview' : 'Retry detail'}</button></div>}
    </div>
    <p>{mode === 'fit' ? 'Fit · Reduced preview' : `1 output px = ${zoom} CSS px`}</p>
  </section>;
}
