import { NumberInput } from './NumberInput';
import './Controls.css';
import { defaults, type Adjustments, type Scalar, type ImageRecord } from './types';

const groups: { title: string; note?: string; controls: { key: Scalar; label: string; min: number; max: number; step: number; unit?: string }[] }[] = [
  { title: 'Light', controls: [
    { key: 'exposure', label: 'Exposure', min: -4, max: 4, step: 0.05, unit: 'EV' },
    { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1 },
    { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1 },
    { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1 },
  ] },
  { title: 'Color', note: 'Relative warmth & tint · not Kelvin white balance', controls: [
    { key: 'temperature', label: 'Warmth', min: -100, max: 100, step: 1 },
    { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1 },
    { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1 },
  ] },
  { title: 'Levels', controls: [
    { key: 'black_point', label: 'Black point', min: 0, max: 0.49, step: 0.005 },
    { key: 'white_point', label: 'White point', min: 0.51, max: 1, step: 0.005 },
    { key: 'gamma', label: 'Gamma', min: 0.2, max: 3, step: 0.01 },
  ] },
];
export function Controls({ adjustments, disabled, onChange, kind, onPickWhiteBalance }: { onPickWhiteBalance?: () => void; kind?: ImageRecord['kind']; adjustments: Adjustments | null; disabled: boolean; onChange: (patch: Partial<Adjustments>) => void }) {
  const values = adjustments ?? defaults();
  return <fieldset className="adjustment-controls" disabled={disabled} aria-label="Image adjustments">
    {kind === 'hdr' && <section className="control-section hdr-tone-map">
      <h3>HDR tone mapping</h3>
      <div className="dialog-field"><label htmlFor="tone-mapping">Tone mapping</label><select id="tone-mapping" value={values.tone_mapping} onChange={(event) => onChange({ tone_mapping: event.target.value as Adjustments['tone_mapping'] })}><option value="reinhard">Reinhard</option><option value="none">None</option></select></div>
      <div className="control-label"><span>HDR white point</span><NumberInput label="HDR white point" value={values.hdr_white_point} min={1} max={64} step={0.1} disabled={values.tone_mapping === 'none'} onChange={(value) => onChange({ hdr_white_point: value })} /></div>
      <p className="panel-note">Exposure is applied before tone mapping. White point controls highlight compression; the radiance master stays unchanged.</p>
    </section>}
    {groups.map((group) => <details className="control-section control-disclosure" key={group.title} open={group.title === 'Light'}>
      <summary>{group.title}</summary>
      {group.title === 'Color' && <div className="color-white-balance">
        <h3>White balance</h3>
        <div className="white-balance-actions"><button disabled={!onPickWhiteBalance} onClick={onPickWhiteBalance}>Pick white balance</button><button onClick={() => onChange({ white_balance_red: 1, white_balance_blue: 1 })}>Reset white balance</button></div>
        <output className="white-balance-correction" aria-label="White balance correction">Red {values.white_balance_red.toFixed(3)} · Green 1.000 · Blue {values.white_balance_blue.toFixed(3)}</output>
        <p className="panel-note">Decoded-linear-sRGB correction, not calibrated Kelvin. Reset restores the as-decoded base (camera/as-shot white balance for RAW where available; decoder fallback otherwise), without changing creative Warmth/Tint or other edits.</p>
      </div>}
      {group.controls.map(({ key, label, min, max, step, unit }) => <div className={`slider-control control-${key}`} key={key}>
        <div className="control-label"><label htmlFor={`slider-${key}`}>{label}</label><div className="numeric-value"><NumberInput label={`${label} value`} value={values[key]} min={min} max={max} step={step} onChange={(value) => onChange({ [key]: value })} />{unit && <span>{unit}</span>}</div></div>
        <input id={`slider-${key}`} type="range" min={min} max={max} step={step} value={values[key]} onChange={(event) => onChange({ [key]: Number(event.target.value) })} />
      </div>)}
      {group.note && <p className="panel-note">{group.note}</p>}
    </details>)}
  </fieldset>;
}
