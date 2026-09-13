import type { ImageRecord } from './types';
import './NoiseProvenance.css';

export function NoiseProvenance({ image, images }: { image: ImageRecord; images: ImageRecord[] }) {
  const provenance = image.noise;
  if (!provenance) return null;
  const name = (id: string) => images.find(source => source.id === id)?.filename ?? id;
  return <details className="noise-provenance">
    <summary>Noise stack provenance</summary>
    <section aria-label="Noise stack provenance">
      <p>Sources: {provenance.image_ids?.map(name).join(', ') ?? 'Not recorded'}</p>
      <p>Reference: {provenance.reference_id ? name(provenance.reference_id) : 'Not recorded'}</p>
      <p>Alignment: {typeof provenance.align === 'boolean' ? provenance.align ? 'On' : 'Off' : 'Not recorded'}</p>
      <p>Algorithm: {provenance.algorithm ?? 'Not recorded'}</p>
      <pre aria-label="Full noise provenance">{JSON.stringify(provenance, null, 2)}</pre>
    </section>
  </details>;
}
