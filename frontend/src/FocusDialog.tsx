import { useState } from 'react';
import { mergeAdmissionBlocked, useMergeSeed, type MergeSeedProps } from './merge-seed';
import './HDRDialog.css';
import { Dialog } from './Dialog';
import { validateFocus } from './focus';
import type { EditorState } from './editor';
import type { FocusRequest } from './types';

export function FocusDialog({ state, onStack, onCancel, onClose, ...seed }: MergeSeedProps & {
  state: EditorState; onStack: (request: FocusRequest) => void; onCancel: () => void; onClose: () => void;
}) {
  // Job status has no source/options payload: a reopened job is display-only.
  const [progressOnly] = useState(() => state.focusBusy || state.focusJob?.status === 'queued' || state.focusJob?.status === 'running' || (!!state.focusJob && seed.initialIds === undefined));
  const { originals, ids, setIds, reference, setReference } = useMergeSeed(state.images, progressOnly ? {} : seed);
  const [align, setAlign] = useState(true);
  const selected = originals.filter(image => ids.includes(image.id));
  const request: FocusRequest = { image_ids: ids, reference_id: reference, align };
  const validation = validateFocus(request, originals);
  const { focusJob: job, focusBusy: busy, focusError: error, focusCancelling: cancelling } = state;
  function toggle(id: string) {
    const next = ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id];
    setIds(next);
    if (!next.includes(reference)) setReference(next[0] ?? '');
  }
  return <Dialog title="Focus stack" locked={busy} onClose={onClose}>
    {!progressOnly && <>
    <p className="dialog-description">Combine sharp regions from 2–12 originals captured at different focus distances. Source edits are ignored; originals stay untouched.</p>
    <p className="panel-note" id="focus-capture-help">Use the same scene, exposure, camera, aperture and white balance. Keep the camera steady and change only focus, with overlapping sharp regions. Movement and occlusions can cause halos. This is not HDR or a depth map.</p>
    <fieldset className="hdr-frames" disabled={busy} aria-describedby="focus-capture-help">
      <legend>Focus frames</legend>
      {originals.map(image => <div className="hdr-frame" key={image.id}>
        <label className="hdr-frame-name"><input type="checkbox" checked={ids.includes(image.id)} disabled={!ids.includes(image.id) && ids.length >= 12} onChange={() => toggle(image.id)} /><span>{image.filename}</span></label>
        <span className="panel-note">{image.width} × {image.height} px</span>
      </div>)}
      {!originals.length && <p>Import photographs first, then return here.</p>}
    </fieldset>
    <p className="panel-note">{ids.length} of 12 frames selected</p>
    <fieldset className="hdr-options" disabled={busy}>
      <legend>Stack options</legend>
      <div className="dialog-field"><label htmlFor="focus-reference">Reference frame</label><select id="focus-reference" value={reference} onChange={event => setReference(event.target.value)}><option value="" disabled>Choose a frame</option>{selected.map(image => <option key={image.id} value={image.id}>{image.filename}</option>)}</select></div>
      <label className="hdr-align"><input type="checkbox" checked={align} onChange={event => setAlign(event.target.checked)} />Align frames</label>
      <p className="panel-note">Alignment handles bounded translation and modest focus breathing, cropping to shared overlap. It cannot guarantee handheld or moving-scene results. Turn it off only for already registered images.</p>
    </fieldset>
    {!busy && validation && <p className="panel-note" id="focus-validation">{validation}</p>}
    </>}
    {(busy || job) && <div className="hdr-status">
      <p role="status" aria-live="polite">{job?.status === 'succeeded' && !busy ? 'Focus stack complete. Result selected for editing.' : job?.status === 'cancelled' ? 'Focus stack cancelled. Originals are unchanged.' : job?.status === 'failed' ? 'Focus stack failed. Originals are unchanged.' : cancelling ? 'Cancelling focus stack…' : job ? `${job.status} · ${job.stage}` : 'Preparing focus stack…'}</p>
      {busy && <progress aria-label="Focus stack progress" max={1} value={job?.progress ?? 0} />}
      {busy && <p className="panel-note">Cancellation may wait for the current decode, alignment or tile operation. A page refresh can resume a known job in this server process; a server restart loses job status.</p>}
    </div>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      {busy && <button onClick={onClose}>Hide progress</button>}
      {busy ? <button disabled={!job || cancelling || job.status === 'succeeded'} onClick={onCancel}>Cancel focus stack</button> : <><button onClick={onClose}>Close</button>{!progressOnly && <button className="primary" disabled={!!validation || mergeAdmissionBlocked(state)} aria-describedby={validation ? 'focus-validation' : undefined} onClick={() => { if (!validation && !mergeAdmissionBlocked(state)) onStack(request); }}>Stack focus</button>}</>}
    </div>
  </Dialog>;
}
