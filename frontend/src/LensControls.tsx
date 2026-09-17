import { useEffect, useState } from 'react';
import { api } from './api';
import { identityLens, type Lens, type LensProfiles } from './types';
import './LensControls.css';

const operations = [['distortion', 'Distortion'], ['vignetting', 'Vignetting'], ['tca', 'Color fringing (TCA)']] as const;

export interface LensControlsProps {
  imageId: string; lens?: Lens; disabled: boolean; onChange: (lens: Lens) => void;
}
export function LensControls({ imageId, lens = identityLens(), disabled, onChange }: LensControlsProps) {
  const [open, setOpen] = useState(false);
  const [lookup, setLookup] = useState<{ id: string; data: LensProfiles } | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [cleared, setCleared] = useState<{ id: string; profile: string; labels: string[] } | null>(null);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setError(''); setLookup(null);
    void api.lensProfiles(imageId, abort.signal).then(data => {
      if (!abort.signal.aborted) setLookup({ id: imageId, data });
    }).catch(error => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : 'Lens profiles unavailable.');
    });
    return () => abort.abort();
  }, [imageId, open, retry]);
  const data = lookup?.id === imageId ? lookup.data : null;
  const selected = data?.profiles.find(profile => profile.id === lens.profile);
  const suggestion = data?.profiles.find(profile => profile.id === data.matched_profile);
  function selectProfile(id: string) {
    setCleared(null);
    if (!id) { onChange(identityLens()); return; }
    const profile = data?.profiles.find(profile => profile.id === id);
    if (!profile) return;
    const next = { ...lens, profile: id };
    const labels: string[] = [];
    for (const [key, label] of operations) {
      next[key] = lens[key] && profile[key];
      if (lens[key] && !profile[key]) labels.push(label);
    }
    if (labels.length) setCleared({ id: imageId, profile: id, labels });
    onChange(next);
  }
  return <details className="adjustment-disclosure lens-controls" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Lens corrections</summary>
    <div className="lens-fields">
      {!data && !error && <p role="status">Loading lens profiles…</p>}
      {error && <p role="alert">{error} <button disabled={disabled} onClick={() => setRetry(value => value + 1)}>Retry lens profiles</button></p>}
      {data && <>
        <p className="panel-note">Camera: {data.camera ?? 'Unknown'}<br />Lens: {data.lens ?? 'Unknown'}<br />Focal length: {data.focal_length == null ? 'Unknown' : `${data.focal_length} mm`} · Aperture: {data.aperture == null ? 'Unknown' : `f/${data.aperture}`}</p>
        {data.reason && <p role="status">{data.reason}</p>}
        {suggestion && <p className="panel-note">Detected suggestion: {suggestion.label}. Select a profile to use it; corrections remain off until enabled.</p>}
      </>}
      <label>Lens profile<select aria-label="Lens profile" value={lens.profile ?? ''} disabled={disabled || !data || data.status !== 'ready'} onChange={event => selectProfile(event.target.value)}>
        <option value="">Off / no profile</option>
        {lens.profile && !selected && <option value={lens.profile}>{lens.profile} (unavailable)</option>}
        {data?.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
      </select></label>
      {data && lens.profile && !selected && <p className="panel-note">The saved profile is unavailable. Its ID and edits are preserved; use Reset lens to turn corrections off, or select an available profile.</p>}
      {cleared?.id === imageId && cleared.profile === lens.profile && <p role="status">Turned off {cleared.labels.join(' and ')}: calibration unavailable for the selected profile.</p>}
      {operations.map(([key, label]) => <div key={key}>
        <label className="lens-operation"><input type="checkbox" checked={lens[key]} disabled={disabled || !selected?.[key] || data?.status !== 'ready'} onChange={event => onChange({ ...lens, [key]: event.target.checked })} />{label}</label>
        {!selected?.[key] && <p className="panel-note">{selected ? `${label} calibration unavailable for this capture.` : 'Select an available profile to enable this correction.'}</p>}
      </div>)}
      <button disabled={disabled} onClick={() => onChange(identityLens())}>Reset lens</button>
      <p className="panel-note">Corrections precede Frame. Canvas dimensions stay unchanged; edges are extended without automatic zoom or crop. Use Frame to trim edges. Color fringing corrects calibrated lateral channel displacement, not arbitrary purple fringes.</p>
    </div>
  </details>;
}
