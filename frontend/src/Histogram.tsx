import type { Preview } from './types';

export function Histogram({ preview, before, busy }: { preview: Preview | null; before: boolean; busy: boolean }) {
  const max = preview ? Math.max(1, ...preview.histogram.red, ...preview.histogram.green, ...preview.histogram.blue, ...preview.histogram.luminance) : 1;
  return <section className="histogram-panel" aria-label="Preview histogram">
    <div className="section-heading"><h3>Histogram</h3><span className="rgb-legend"><i>R</i><i>G</i><i>B</i></span></div>
    <svg data-testid="histogram" className="histogram" viewBox="0 0 255 100" role="img" aria-label={preview ? `${before ? 'Before' : 'Edited'} preview RGB histogram${busy ? ', updating' : ''}` : 'Histogram available after import'} preserveAspectRatio="none">
      <title>Display-referred sRGB histogram, not raw sensor data</title>
      {[25, 50, 75].map((y) => <line key={y} x1="0" x2="255" y1={y} y2={y} className="graph-grid" />)}
      {preview && (['luminance', 'red', 'green', 'blue'] as const).map((channel) => <path key={channel} className={`hist-${channel}`} d={`M 0 100 ${preview.histogram[channel].map((value, x) => `L ${x} ${100 - value / max * 96}`).join(' ')} L 255 100 Z`} />)}
    </svg>
    <div className="clipping"><span>Shadows <strong>{preview ? `${(preview.clipping.shadows * 100).toFixed(1)}%` : '—'}</strong></span><span>Highlights <strong>{preview ? `${(preview.clipping.highlights * 100).toFixed(1)}%` : '—'}</strong></span></div>
    <p className="panel-note">Clipped preview pixels · display sRGB</p>
  </section>;
}
