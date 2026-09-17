import { NumberInput } from './NumberInput';
import { identityDetail, type Detail } from './types';
import './Controls.css';

const controls = [
  { key: 'luminance', label: 'Luminance noise reduction' },
  { key: 'color', label: 'Color noise reduction' },
  { key: 'sharpening', label: 'Sharpening' },
] as const;

export function DetailControls({ detail, disabled, onChange }: {
  detail?: Detail; disabled: boolean; onChange: (detail: Detail) => void;
}) {
  const values = detail ?? identityDetail();
  return <fieldset className="adjustment-controls" disabled={disabled} aria-label="Single-frame detail adjustments">
    <details className="control-section control-disclosure">
      <summary>Noise &amp; sharpening</summary>
      {controls.map(({ key, label }) => <div className="slider-control" key={key}>
        <div className="control-label"><label htmlFor={`detail-${key}`}>{label}</label><div className="numeric-value">
          <NumberInput label={`${label} value`} value={values[key]} min={0} max={100} step={1} onChange={value => onChange({ ...values, [key]: value })} />
        </div></div>
        <input id={`detail-${key}`} type="range" min={0} max={100} step={1} value={values[key]} onChange={event => onChange({ ...values, [key]: Number(event.target.value) })} />
      </div>)}
      <button onClick={() => onChange(identityDetail())}>Reset detail</button>
      <p className="panel-note">Single-photo processing, not multi-frame stacking. High amounts can lose texture or create sharpening halos.</p>
      <p className="panel-note">Fit uses a reduced source and is approximate. Use 100% to judge noise and sharpness.</p>
    </details>
  </fieldset>;
}
