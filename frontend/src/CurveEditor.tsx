import type { Point } from './types';
import { NumberInput } from './NumberInput';

export function CurveEditor({ points, disabled, onChange }: { points: Point[]; disabled: boolean; onChange: (points: Point[]) => void }) {
  function update(index: number, axis: 'x' | 'y', value: number) { onChange(points.map((point, i) => i === index ? { ...point, [axis]: value } : point)); }
  function add() {
    let index = 0;
    for (let i = 1; i < points.length - 1; i++) if (points[i + 1].x - points[i].x > points[index + 1].x - points[index].x) index = i;
    const a = points[index], b = points[index + 1];
    onChange([...points.slice(0, index + 1), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ...points.slice(index + 1)]);
  }
  return <section data-testid="curve-editor" className="control-section curve-panel">
    <div className="section-heading"><h3>Master tone curve</h3><span>RGB</span></div>
    <svg className="curve-graph" viewBox="-8 -8 272 272" role="img" aria-label="Master tone curve graph">
      <title>Piecewise-linear master curve in display-referred sRGB</title>
      {[0, 64, 128, 192, 256].map((n) => <g key={n} className="graph-grid"><line x1={n} x2={n} y1="0" y2="256" /><line x1="0" x2="256" y1={n} y2={n} /></g>)}
      <line x1="0" y1="256" x2="256" y2="0" className="curve-identity" />
      <polyline points={points.map((point) => `${point.x * 256},${256 - point.y * 256}`).join(' ')} className="curve-line" />
      {points.map((point, index) => <circle key={index} cx={point.x * 256} cy={256 - point.y * 256} r="4" className="curve-point" />)}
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
