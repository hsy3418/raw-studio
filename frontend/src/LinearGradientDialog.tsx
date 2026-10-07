import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api';
import './LinearGradientDialog.css';
import { Dialog } from './Dialog';
import { LinearGradientCanvas } from './LinearGradientCanvas';
import { BrushMaskCanvas, type BrushDraftUsage } from './BrushMaskCanvas';
import { createLinearMask, createRadialMask, brushUsage, MAX_LOCAL_MASKS, moveLinearMask, validateLocalMasks } from './local-masks';
import { identityFrame, identityLocalMasks, recordToken, type Adjustments, type ImageRecord, type LocalMask, type LocalMasks, type BrushStroke } from './types';
export interface LinearGradientDialogProps {
  image: ImageRecord; adjustments: Adjustments; disabled: boolean; canUndo: boolean; canRedo: boolean;
  onChange: (masks: LocalMasks) => void; onUndo: () => void; onRedo: () => void; onClose: () => void;
}
/** Text/numbers are local drafts; Enter and blur form a single commit. */
function StagedField({ label, value, numeric = false, min, max, resetKey, describedBy, onCommit }: {
  label: string; value: string | number; numeric?: boolean; min?: number; max?: number; resetKey: string; describedBy?: string; onCommit: (value: string) => string;
}) {
  // Display precision is not persistence precision: untouched blur never commits.
  const display = (value: string | number) => numeric && Number.isFinite(Number(value)) ? String(Number(Number(value).toFixed(3))) : String(value);
  const [draft, setDraft] = useState(display(value));
  const dirty = useRef(false);
  function reset() { setDraft(display(value)); dirty.current = false; }
  useEffect(reset, [value, resetKey]);
  function commit() { if (!dirty.current) return; dirty.current = false; setDraft(display(onCommit(draft))); }
  return <input className={numeric ? 'number-input' : undefined} type={numeric ? 'number' : 'text'} aria-label={label} aria-describedby={describedBy} value={draft} min={min} max={max} step={numeric ? 'any' : undefined}
    onChange={event => { dirty.current = true; setDraft(event.target.value); }} onBlur={event => { if (event.currentTarget.matches(':disabled')) reset(); else commit(); }}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); if (!event.currentTarget.matches(':disabled')) commit(); }
      if (event.key === 'Escape' && dirty.current) { event.preventDefault(); event.stopPropagation(); reset(); }
    }} />;
}

export function LinearGradientDialog({ image, adjustments, disabled: editorDisabled, canUndo, canRedo, onChange, onUndo, onRedo, onClose }: LinearGradientDialogProps) {
  const helpId = useId();
  const [closed, setClosed] = useState(false);
  const closedRef = useRef(false);
  const cancelPreview = useRef(() => {});
  const schedulePreview = useRef((_request: string) => {});
  const disabled = editorDisabled || closed;
  function close() {
    if (closedRef.current) return;
    closedRef.current = true; cancelPreview.current(); setClosed(true); onClose();
  }
  const masks = adjustments.local_masks ?? identityLocalMasks();
  const [selected, setSelected] = useState(masks.items[0]?.id ?? '');
  const [historyEpoch, setHistoryEpoch] = useState(0);
  function history(action: () => void) { if (!disabled && !closedRef.current) { setHistoryEpoch(value => value + 1); action(); } }
  const [overlay, setOverlay] = useState(true);
  const [brushTool, setBrushTool] = useState<Omit<BrushStroke, 'points'>>({ operation: 'add', radius: .025, feather: .5 });
  const usage = brushUsage(masks.items);
  const [draftUsage, setDraftUsage] = useState<BrushDraftUsage | null>(null);
  const [validationError, setValidationError] = useState('');
  const mask = masks.items.find(item => item.id === selected) ?? masks.items[0] ?? null;
  function change(next: LocalMasks): LocalMasks | null {
    if (disabled || closedRef.current) return null;
    try {
      const valid = validateLocalMasks(next); setValidationError('');
      if (JSON.stringify(valid) !== JSON.stringify(masks)) onChange(valid);
      return valid;
    } catch (error) { setValidationError(error instanceof Error ? error.message : 'Invalid local adjustment.'); return null; }
  }
  function update(next: LocalMask) { return change({ version: 1, items: masks.items.map(item => item.id === next.id ? next : item) }); }
  function add(kind: LocalMask['kind']) {
    if (disabled || masks.items.length >= MAX_LOCAL_MASKS) return;
    let n = 1; while (masks.items.some(item => item.name === `Brush mask ${n}`)) n++;
    const next: LocalMask = kind === 'brush' ? { id: crypto.randomUUID(), name: `Brush mask ${n}`, kind, enabled: true, inverted: false, exposure: 1, strokes: [] } : kind === 'radial' ? createRadialMask(masks.items) : createLinearMask(masks.items);
    if (change({ version: 1, items: [...masks.items, next] })) setSelected(next.id);
  }
  const identity = JSON.stringify([image.id, recordToken(image), image.width, image.height]);
  const request = JSON.stringify({ ...adjustments, frame: identityFrame() });
  const revision = JSON.stringify(adjustments);
  const resetKey = `${identity}:${revision}:${disabled}:${historyEpoch}`;
  function numeric(endpoint: 'start' | 'end', axis: 'x' | 'y', value: string): string {
    if (!mask || mask.kind === 'brush') return '';
    const next = update({ ...mask, [endpoint]: { ...mask[endpoint], [axis]: value.trim() ? Number(value) / 100 : NaN } });
    const item = next?.items.find(item => item.id === mask.id);
    return String((item && item.kind !== 'brush' ? item : mask)[endpoint][axis] * 100);
  }
  function translate(axis: 'x' | 'y', value: string): string {
    if (!mask || mask.kind === 'brush') return '';
    const center = (mask.start[axis] + mask.end[axis]) / 2;
    const number = value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(number) || number < 0 || number > 100) { setValidationError('Use a center from 0 to 100%.'); return String(center * 100); }
    const moved = moveLinearMask(mask, 'translate', { x: 0, y: 0, [axis]: number / 100 - center });
    const next = update(moved)?.items.find(item => item.id === mask.id) ?? mask;
    return next.kind === 'brush' ? '' : String((next.start[axis] + next.end[axis]) / 2 * 100);
  }
  const [preview, setPreview] = useState<{ identity: string; request: string; image: string; attempt: number; generation: number } | null>(null);
  const lifecycle = useRef(0);
  const previewSequence = useRef(0);
  const [decode, setDecode] = useState<{ attempt: number; ready: boolean } | null>(null);
  // Same-photo replacement decoding is not a gesture cancellation boundary.
  const [placementReady, setPlacementReady] = useState<number | null>(null);
  const [previewError, setPreviewError] = useState<{ identity: string; request: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const controlsRef = useRef<HTMLFieldSetElement>(null);
  function retryPreview() {
    if (disabled || closedRef.current) return;
    // Only repair focus that would disappear with the transient error region.
    const errorRegion = errorMessageRef.current?.closest('.linear-gradient-preview-error');
    if (errorRegion?.contains(errorRegion.ownerDocument.activeElement)) {
      controlsRef.current?.querySelector<HTMLElement>('select:not(:disabled), button:not(:disabled)')?.focus();
    }
    setRetry(value => value + 1);
  }
  const latest = useRef({ request, preview });
  latest.current = { request, preview };
  useLayoutEffect(() => {
    // A lifecycle survives ordinary edits, never disable/re-enable, Retry or identity changes.
    const generation = ++lifecycle.current;
    setPlacementReady(null);
    if (disabled) return;
    let disposed = false;
    let inFlight: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let requested = latest.current.request;
    let pending: string | null = requested;
    function drain() {
      if (disposed || closedRef.current || inFlight || timer !== null || pending === null) return;
      const request = pending; pending = null;
      const abort = new AbortController(); inFlight = abort; setPreviewError(null);
      const attempt = ++previewSequence.current;
      const current = () => lifecycle.current === generation && !abort.signal.aborted && latest.current.request === request;
      void api.preview(image.id, JSON.parse(request), abort.signal).then(result => {
        if (current()) setPreview({ identity, request, image: result.image, attempt, generation });
      }).catch(error => {
        if (current()) {
          setPlacementReady(null);
          setPreviewError({ identity, request, message: error instanceof Error ? error.message : 'Mask preview unavailable.' });
        }
      }).finally(() => {
        // An ordinary edit must wait for the real promise, not abort heavy backend work.
        inFlight = null; drain();
      });
    }
    schedulePreview.current = next => {
      if (disposed || next === requested) return;
      requested = next; pending = next;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; drain(); }, 250);
    };
    const cancel = () => {
      // Also fence the still-mounted image's callbacks before another API response exists.
      if (lifecycle.current === generation) lifecycle.current++;
      disposed = true; pending = null;
      if (timer !== null) clearTimeout(timer);
      timer = null; inFlight?.abort();
    };
    cancelPreview.current = cancel;
    drain(); // Opening, identity changes, re-enabling and explicit Retry are immediate.
    return cancel;
  }, [image.id, identity, disabled, retry]);
  useEffect(() => { schedulePreview.current(request); }, [request]);
  const shownPreview = preview?.identity === identity ? preview : null;
  const decodeFailed = shownPreview && decode?.attempt === shownPreview.attempt && !decode.ready;
  const canPlace = shownPreview?.generation === lifecycle.current && placementReady === lifecycle.current;
  const error = previewError?.identity === identity && previewError.request === request ? previewError.message : decodeFailed ? 'Could not display the mask preview.' : '';
  function decoded(ready: boolean) {
    if (!shownPreview || shownPreview.generation !== lifecycle.current || latest.current.preview?.attempt !== shownPreview.attempt) return;
    setDecode({ attempt: shownPreview.attempt, ready });
    setPlacementReady(ready ? shownPreview.generation : null);
  }
  const updating = !disabled && !error && shownPreview?.request !== request;
  const errorMessageRef = useRef<HTMLParagraphElement>(null);
  const [errorOverflows, setErrorOverflows] = useState(false);
  useLayoutEffect(() => {
    const message = errorMessageRef.current;
    if (!error || !message) { setErrorOverflows(false); return; }
    const measure = () => setErrorOverflows(message.scrollHeight > message.clientHeight);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(message);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [error, disabled, closed]);
  return <Dialog title="Local adjustments" locked={false} onClose={close}>
    <div className="local-mask-shell">
      <div className="local-mask-scroll">
        <div className="linear-gradient-tool">
      <div className="linear-gradient-preview-panel">
        <div className="linear-gradient-preview-stage" style={{ aspectRatio: `${image.width} / ${image.height}` }}>
        {shownPreview && (mask?.kind === 'brush' ? <BrushMaskCanvas describedBy={`${helpId}-brush-keys`} mask={mask} tool={brushTool} remainingPoints={64 - usage.points} remainingStrokes={32 - usage.strokes} onDraftUsage={setDraftUsage} onReject={setValidationError} width={image.width} height={image.height} src={shownPreview.image} filename={image.filename} identity={identity} revision={resetKey} disabled={disabled || !!error || !canPlace} overlay={overlay} onChange={update} previewAttempt={shownPreview.attempt} onPreviewLoad={() => decoded(true)} onPreviewError={() => decoded(false)} /> : <LinearGradientCanvas mask={mask} width={image.width} height={image.height} src={shownPreview.image} filename={image.filename} identity={identity} revision={resetKey} disabled={disabled || !!error || !canPlace} overlay={overlay} onChange={update} previewAttempt={shownPreview.attempt} onPreviewLoad={() => decoded(true)} onPreviewError={() => decoded(false)} />)}
        </div>
      </div>
      <fieldset ref={controlsRef} disabled={disabled} className="linear-gradient-controls">
        <legend>{mask?.kind === 'brush' ? <span className="brush-budget" data-testid="brush-budget">
          Geometry points left: {64 - usage.points - (draftUsage?.points ?? 0)}/64<br />
          Strokes left: {32 - usage.strokes - (draftUsage?.strokes ?? 0)}/32 · {draftUsage?.rejected || validationError.startsWith('Stroke not added') ? 'Stroke rejected' : draftUsage ? 'includes draft' : 'across photo'}
        </span> : 'Local adjustments'}</legend>
        <label>Local adjustment<select aria-label="Local adjustment" value={mask?.id ?? ''} disabled={!masks.items.length} onChange={event => { setSelected(event.target.value); setValidationError(''); }}>
          {!masks.items.length && <option value="">No local adjustments</option>}
          {masks.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <div className="linear-gradient-add-actions">
          <button disabled={masks.items.length >= MAX_LOCAL_MASKS} onClick={() => add('linear')}>Add linear mask</button>
          <button disabled={masks.items.length >= MAX_LOCAL_MASKS} onClick={() => add('radial')}>Add radial mask</button>
          <button disabled={masks.items.length >= MAX_LOCAL_MASKS} onClick={() => add('brush')}>Add brush mask</button>
        </div>
        <div className="linear-gradient-feedback">
          {validationError && <p role="alert" className="brush-validation">{validationError}</p>}
          {updating && <p role="status">{shownPreview ? 'Updating mask preview…' : 'Rendering mask preview…'}</p>}
          {disabled && !closed && <p role="status">Local editing unavailable while the editor is busy or showing Before.</p>}
          {error && <div className="linear-gradient-preview-error">
            <div className="linear-gradient-preview-error-actions">
              <strong className="linear-gradient-preview-error-label" role="alert">{shownPreview && !decodeFailed && shownPreview.request !== request ? 'Mask preview update failed.' : 'Mask preview unavailable.'}</strong>
              <button disabled={disabled} onClick={retryPreview}>Retry mask preview</button>
            </div>
            {/* Reserve the cue's line so measuring overflow cannot change the message height. */}
            <p className="linear-gradient-preview-error-hint" id={`${helpId}-error-scroll`} style={{ visibility: errorOverflows ? 'visible' : 'hidden' }}>Scroll for details</p>
            <p ref={errorMessageRef} className="linear-gradient-preview-error-message" tabIndex={0} aria-describedby={errorOverflows ? `${helpId}-error-scroll` : undefined}>{error}</p>
          </div>}
        </div>
        {mask && <div key={mask.id} className="linear-gradient-fields">
          <label>Mask name<StagedField resetKey={resetKey} label="Mask name" value={mask.name} onCommit={name => update({ ...mask, name })?.items.find(item => item.id === mask.id)?.name ?? mask.name} /></label>
          <label>Mask exposure (EV)<StagedField resetKey={resetKey} label="Mask exposure (EV)" value={mask.exposure} numeric min={-4} max={4} onCommit={value => String(update({ ...mask, exposure: value.trim() ? Number(value) : NaN })?.items.find(item => item.id === mask.id)?.exposure ?? mask.exposure)} /></label>
          <label className="gradient-checkbox"><input type="checkbox" aria-label="Mask enabled" checked={mask.enabled} onChange={event => update({ ...mask, enabled: event.target.checked })} />Mask enabled</label>
          <label className="gradient-checkbox"><input type="checkbox" aria-label="Invert mask" aria-describedby={`${helpId}-invert`} checked={mask.inverted} onChange={event => update({ ...mask, inverted: event.target.checked })} />Invert mask</label>
          <p className="panel-note" id={`${helpId}-invert`}>{mask.kind === 'brush' ? 'Inverts the painted coverage after erasing. An empty brush stays empty.' : mask.kind === 'radial' ? 'Applies the effect outside the ellipse instead of inside.' : 'Swaps the full-effect and zero-effect ends.'}</p>
          {mask.kind === 'radial' && <><label>Feather (%)<StagedField describedBy={`${helpId}-feather`} resetKey={resetKey} label="Radial mask feather (%)" value={mask.feather * 100} numeric min={0} max={100} onCommit={value => {
            const next = update({ ...mask, feather: value.trim() ? Number(value) / 100 : NaN })?.items.find(item => item.id === mask.id);
            return String((next?.kind === 'radial' ? next.feather : mask.feather) * 100);
          }} /></label><p className="panel-note" id={`${helpId}-feather`}>Softens the edge inward: 0% is hard; 100% fades from the center.</p></>}
          {mask.kind === 'brush' && <>
            <label>Brush operation<select aria-label="Brush operation" value={brushTool.operation} onChange={event => setBrushTool({ ...brushTool, operation: event.target.value as 'add' | 'erase' })}><option value="add">Paint</option><option value="erase">Erase</option></select></label>
            <label>Brush size (%)<StagedField resetKey={resetKey} label="Brush size (%)" numeric min={.2} max={20} value={brushTool.radius * 200} onCommit={value => {
              const size = value.trim() ? Number(value) : NaN;
              if (!Number.isFinite(size) || size < .2 || size > 20) { setValidationError('Use a brush size from 0.2 to 20%.'); return String(brushTool.radius * 200); }
              setValidationError(''); setBrushTool({ ...brushTool, radius: size / 200 }); return String(size);
            }} /></label>
            <label>Brush feather (%)<input type="number" aria-label="Brush feather (%)" min={0} max={100} value={brushTool.feather * 100} onChange={event => { const feather = Number(event.target.value); if (feather >= 0 && feather <= 100) setBrushTool({ ...brushTool, feather: feather / 100 }); }} /></label>
            <p className="panel-note" id={`${helpId}-brush-keys`}>Size and feather apply to the next stroke. Focus the photo: arrows move the ring, Shift refines, Space stamps. Escape cancels a stroke.</p>
            <p className="panel-note">New strokes construct geometry within 2% of brush radius plus coordinate rounding of the received path. Long or complex strokes can exceed the limit and are rejected whole. Use Undo or Delete mask to free capacity, or a gradient for broad coverage.</p>
          </>}
          {mask.kind !== 'brush' && <div className="gradient-coordinate-fields">
            {(['start', 'end'] as const).flatMap(endpoint => (['x', 'y'] as const).map(axis => <label key={`${endpoint}-${axis}`}>{mask.kind === 'radial' ? endpoint === 'start' ? 'top-left' : 'bottom-right' : endpoint} {axis.toUpperCase()} (%)
              <StagedField resetKey={resetKey} label={`${mask.kind === 'radial' ? 'Radial mask' : 'Linear mask'} ${endpoint} ${axis.toUpperCase()} (%)`} value={mask[endpoint][axis] * 100} numeric min={0} max={100} onCommit={value => numeric(endpoint, axis, value)} />
            </label>))}
            {(['x', 'y'] as const).map(axis => <label key={`center-${axis}`}>center {axis.toUpperCase()} (%)
              <StagedField resetKey={resetKey} label={`${mask.kind === 'radial' ? 'Radial mask' : 'Linear mask'} center ${axis.toUpperCase()} (%)`} value={(mask.start[axis] + mask.end[axis]) / 2 * 100} numeric min={0} max={100} onCommit={value => translate(axis, value)} />
            </label>)}
          </div>}
          <button onClick={() => change({ version: 1, items: masks.items.filter(item => item.id !== mask.id) })}>Delete mask</button>
        </div>}
        <label className="gradient-checkbox"><input type="checkbox" aria-label="Show mask overlay" checked={overlay} onChange={event => { setOverlay(event.target.checked); setValidationError(error => error.startsWith('Overlay unavailable.') ? '' : error); }} />Show mask overlay</label>
        <button disabled={!masks.items.length} onClick={() => change(identityLocalMasks())}>Reset masks</button>

      </fieldset>
      <p className="panel-note">Whole upright, lens-corrected photograph. Crop and rotation remain applied in Develop and export.</p>
      <details className="local-mask-help"><summary>Mask placement help</summary>
      <p className="panel-note">{mask?.kind === 'brush' ? 'Paint short strokes on the photo. Every received sample is consumed, but only constructed geometry points spend capacity; the live count reserves the pending endpoint. Tiny loops may collapse; topology is not preserved. Focus the photo: arrows move the ring, Shift refines, Space stamps. Escape cancels a draft.' : <>{mask?.kind === 'radial' ? 'Drag the top-left or bottom-right corner to resize the ellipse, or its center to move it.' : 'Drag either endpoint or the middle handle.'} Focus a handle and use arrow keys (Shift for finer steps), or edit the coordinates; center coordinates move the whole mask. Escape cancels a draft.</>}</p>
      <p className="panel-note">The pink overlay shows the selected mask’s weight, not the final brightness. {mask?.kind === 'brush' ? 'Coverage includes soft edges and ordered erasure. Feather softens inward; 0% is hard. Overlay samples are a display aid, not the export mask.' : mask?.kind === 'radial' ? 'The ellipse interior has full effect, fading to zero at its edge. Feather controls the fade width; 0% is a hard edge. Invert affects the outside instead.' : 'Start is zero effect and end is full effect; Invert reverses them.'} Disabled and zero-EV masks have no overlay. Other masks remain applied in the preview.</p>
      </details>
        </div>
      </div>
      <div className="dialog-actions">
        <button disabled={disabled || !canUndo} onClick={() => history(onUndo)}>Undo</button>
        <button disabled={disabled || !canRedo} onClick={() => history(onRedo)}>Redo</button>
        <button className="primary" onClick={close}>Done</button>
      </div>
    </div>
  </Dialog>;
}
