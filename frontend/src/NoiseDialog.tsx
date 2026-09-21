import { useState } from 'react';
import { mergeAdmissionBlocked, useMergeSeed, type MergeSeedProps } from './merge-seed';
import './HDRDialog.css';
import { Dialog } from './Dialog';
import { validateNoise } from './noise';
import type { EditorState } from './editor';
import type { NoiseRequest } from './types';

export function NoiseDialog({ state, onStack, onCancel, onClose, ...seed }: MergeSeedProps & {
  state: EditorState; onStack: (request: NoiseRequest) => void; onCancel: () => void; onClose: () => void;
}) {
  // Job status has no source/options payload: a reopened job is display-only.
  const [progressOnly] = useState(() => state.noiseBusy || state.noiseJob?.status === 'queued' || state.noiseJob?.status === 'running' || (!!state.noiseJob && seed.initialIds === undefined));
  const { originals, ids, setIds, reference, setReference } = useMergeSeed(state.images, progressOnly ? {} : seed);
  const [align, setAlign] = useState(true);
  const selected = originals.filter(image => ids.includes(image.id));
  const request: NoiseRequest = { image_ids: ids, reference_id: reference, align };
  const validation = validateNoise(request, originals);
  const { noiseJob: job, noiseBusy: busy, noiseError: error, noiseCancelling: cancelling } = state;
  function toggle(id: string) {
    const next = ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id];
    setIds(next);
    if (!next.includes(reference)) setReference(next[0] ?? '');
  }
  return <Dialog title="Noise stack" locked={busy} onClose={onClose}>
    {!progressOnly && <>
    <p className="dialog-description">Reduce noise using 2–12 repeated originals of the same static scene. Source edits are ignored; originals stay untouched.</p>
    <p className="panel-note" id="noise-capture-help">Use the same exposure, focus, camera and white balance for every frame. Keep the camera steady; a tripod and a short burst help. Do not bracket exposure or change focus. This is neither HDR nor focus stacking.</p>
    <p className="panel-note">Choose the reference for moving details you want to keep. Motion protection prefers the reference; protected areas retain reference noise. Motion, registration, fine textures and low-signal content can still leave artifacts. This is not perfect deghosting.</p>
    <fieldset className="hdr-frames" disabled={busy} aria-describedby="noise-capture-help">
      <legend>Noise frames</legend>
      {originals.map(image => <div className="hdr-frame" key={image.id}>
        <label className="hdr-frame-name"><input type="checkbox" checked={ids.includes(image.id)} disabled={!ids.includes(image.id) && ids.length >= 12} onChange={() => toggle(image.id)} /><span>{image.filename}</span></label>
        <span className="panel-note">{image.width} × {image.height} px</span>
      </div>)}
      {!originals.length && <p>Import photographs first, then return here.</p>}
    </fieldset>
    <p className="panel-note">{ids.length} of 12 frames selected</p>
    <fieldset className="hdr-options" disabled={busy}>
      <legend>Stack options</legend>
      <div className="dialog-field"><label htmlFor="noise-reference">Reference frame</label><select id="noise-reference" value={reference} onChange={event => setReference(event.target.value)}><option value="" disabled>Choose a frame</option>{selected.map(image => <option key={image.id} value={image.id}>{image.filename}</option>)}</select></div>
      <label className="hdr-align"><input type="checkbox" checked={align} onChange={event => setAlign(event.target.checked)} />Align frames</label>
      <p className="panel-note">Alignment handles bounded translation and modest scale changes, cropping to shared overlap. Rotation and perspective are not supported. Turn it off only for already registered images.</p>
    </fieldset>
    {!busy && validation && <p className="panel-note" id="noise-validation">{validation}</p>}
    </>}
    {(busy || job) && <div className="hdr-status">
      <p role="status" aria-live="polite">{job?.status === 'succeeded' && !busy ? 'Noise stack complete. Result selected for editing.' : job?.status === 'cancelled' ? 'Noise stack cancelled. Originals are unchanged.' : job?.status === 'failed' ? 'Noise stack failed. Originals are unchanged.' : cancelling ? 'Cancelling noise stack…' : job ? `${job.status} · ${job.stage}` : 'Preparing noise stack…'}</p>
      {busy && <progress aria-label="Noise stack progress" max={1} value={job?.progress ?? 0} />}
      {busy && <p className="panel-note">Cancellation may wait for the current decode, alignment or tile operation. A page refresh can resume a known job in this server process; a server restart loses job status.</p>}
    </div>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      {busy && <button onClick={onClose}>Hide progress</button>}
      {busy ? <button disabled={!job || cancelling || job.status === 'succeeded'} onClick={onCancel}>Cancel noise stack</button> : <><button onClick={onClose}>Close</button>{!progressOnly && <button className="primary" disabled={!!validation || mergeAdmissionBlocked(state)} aria-describedby={validation ? 'noise-validation' : undefined} onClick={() => { if (!validation && !mergeAdmissionBlocked(state)) onStack(request); }}>Stack noise</button>}</>}
    </div>
  </Dialog>;
}
