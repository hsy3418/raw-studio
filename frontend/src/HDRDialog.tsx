import { useState } from 'react';
import { mergeAdmissionBlocked, useMergeSeed, type MergeSeedProps } from './merge-seed';
import './HDRDialog.css';
import { Dialog } from './Dialog';
import { validateHDR } from './hdr';
import type { EditorState } from './editor';
import type { HDRRequest } from './types';

export function HDRDialog({ state, onMerge, onCancel, onClose, ...seed }: MergeSeedProps & {
  state: EditorState; onMerge: (request: HDRRequest) => void; onCancel: () => void; onClose: () => void;
}) {
  // Job status has no source/options payload: a reopened job is display-only.
  const [progressOnly] = useState(() => state.hdrBusy || state.hdrJob?.status === 'queued' || state.hdrJob?.status === 'running' || (!!state.hdrJob && seed.initialIds === undefined));
  const { originals, ids, setIds, reference, setReference } = useMergeSeed(state.images, progressOnly ? {} : seed);
  const [evs, setEVs] = useState<Record<string, string>>({});
  const [align, setAlign] = useState(true);
  const [deghost, setDeghost] = useState<HDRRequest['deghost']>('off');
  // Keep unavailable IDs in the request so validation rejects it; only omit
  // missing records from rendering, never silently manufacture a smaller job.
  const selected = [...new Set(ids)].flatMap(id => originals.find(image => image.id === id) ?? []);
  const completeMetadata = selected.length === ids.length && selected.length >= 2 && selected.every((image) => typeof image.exposure_ev === 'number' && Number.isFinite(image.exposure_ev));
  const evValue = (id: string) => Object.hasOwn(evs, id) ? evs[id] : (completeMetadata ? String(originals.find((image) => image.id === id)?.exposure_ev ?? '') : '');
  const evValues = ids.map(evValue);
  const request: HDRRequest = { image_ids: ids, exposure_evs: evValues.map((value) => value.trim() === '' ? NaN : Number(value)), reference_id: reference, align, deghost };
  const validation = validateHDR(request, originals) ?? (selected.some(image => image.width !== selected[0]?.width || image.height !== selected[0]?.height) ? 'HDR frames must have matching oriented dimensions.' : null);
  const { hdrJob: job, hdrBusy: busy, hdrError: error, hdrCancelling: cancelling } = state;
  function toggle(id: string) {
    const next = ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
    setIds(next);
    if (!next.includes(reference)) setReference(next[0] ?? '');
  }
  return <Dialog title="HDR merge" locked={busy} onClose={onClose}>
    {!progressOnly && <>
    <p className="dialog-description">Merge 2–7 bracketed originals into a scene-linear HDR master. Source edits are ignored; originals stay untouched.</p>
    <p className="panel-note" id="hdr-exposure-help">Enter relative capture exposure in stops: a shorter exposure is lower (for example −2, 0, +2). Use the actual bracket spacing, not these example values. Keep ISO, aperture and white balance fixed.</p>
    <p className="panel-note">{completeMetadata ? 'Complete capture metadata is available. EV values are prefilled; you can override them.' : 'Capture metadata is missing or incomplete for this selection. Enter every EV manually.'}</p>
    <fieldset className="hdr-frames" disabled={busy} aria-describedby="hdr-exposure-help">
      <legend>Bracket frames</legend>
      {originals.map((image) => <div className="hdr-frame" key={image.id}>
        <label className="hdr-frame-name"><input type="checkbox" checked={ids.includes(image.id)} disabled={!ids.includes(image.id) && ids.length >= 7} onChange={() => toggle(image.id)} /><span>{image.filename}</span></label>
        {ids.includes(image.id) && <label className="hdr-ev">Exposure EV<input type="number" aria-label={`Exposure EV for ${image.filename}`} min={-30} max={30} step="any" required value={evValue(image.id)} onChange={(event) => setEVs({ ...evs, [image.id]: event.target.value })} /></label>}
      </div>)}
      {!originals.length && <p>Import photographs first, then return here.</p>}
    </fieldset>
    <fieldset className="hdr-options" disabled={busy}>
      <legend>Merge options</legend>
      <div className="dialog-field"><label htmlFor="hdr-reference">Reference frame</label><select id="hdr-reference" value={reference} onChange={(event) => setReference(event.target.value)}><option value="" disabled>Choose a frame</option>{selected.map((image) => <option key={image.id} value={image.id}>{image.filename}</option>)}</select></div>
      <label className="hdr-align"><input type="checkbox" checked={align} onChange={(event) => setAlign(event.target.checked)} />Align frames</label>
      <div className="dialog-field"><label htmlFor="hdr-deghost">Deghost</label><select id="hdr-deghost" value={deghost} onChange={(event) => setDeghost(event.target.value as HDRRequest['deghost'])}><option value="off">Off</option><option value="reference">Reference frame</option></select></div>
      <p className="panel-note">Alignment corrects translation only, not rotation or perspective, and crops to shared overlap. Reference deghosting is a motion-suppression heuristic, not guaranteed motion reconstruction.</p>
    </fieldset>
    {!busy && validation && <p className="panel-note" id="hdr-validation">{validation}</p>}
    </>}
    {(busy || job) && <div className="hdr-status">
      <p role="status" aria-live="polite">{job?.status === 'succeeded' && !busy ? 'HDR merge complete. Result selected for editing.' : job?.status === 'cancelled' ? 'HDR merge cancelled. Originals are unchanged.' : job?.status === 'failed' ? 'HDR merge failed. Originals are unchanged.' : cancelling ? 'Cancelling HDR merge…' : job ? `${job.status} · ${job.stage}` : 'Preparing HDR merge…'}</p>
      {busy && <progress aria-label="HDR merge progress" max={1} value={job?.progress ?? 0} />}
      {busy && <p className="panel-note">Cancellation may wait for the current native decode or alignment operation. A page refresh can resume a known job in this server process; a server restart loses job status.</p>}
    </div>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      {busy && <button onClick={onClose}>Hide progress</button>}
      {busy ? <button disabled={!job || cancelling || job.status === 'succeeded'} onClick={onCancel}>Cancel HDR merge</button> : <><button onClick={onClose}>Close</button>{!progressOnly && <button className="primary" disabled={!!validation || mergeAdmissionBlocked(state)} aria-describedby={validation ? 'hdr-validation' : undefined} onClick={() => { if (!validation && !mergeAdmissionBlocked(state)) onMerge(request); }}>Merge HDR</button>}</>}
    </div>
  </Dialog>;
}
