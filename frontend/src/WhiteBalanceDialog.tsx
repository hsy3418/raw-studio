import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Dialog } from './Dialog';
import { NumberInput } from './NumberInput';
import { defaults, identityFrame, identityLens, type Adjustments, type ImageRecord } from './types';
import './WhiteBalanceDialog.css';

export interface WhiteBalanceDialogProps {
  image: ImageRecord; adjustments: Adjustments; disabled: boolean;
  onChange: (patch: Pick<Adjustments, 'white_balance_red' | 'white_balance_blue'>) => void;
  onClose: () => void;
}
export function WhiteBalanceDialog({ image, adjustments, disabled, onChange, onClose }: WhiteBalanceDialogProps) {
  const request = JSON.stringify({ ...defaults(image.kind), frame: adjustments.frame ?? identityFrame(), lens: adjustments.lens ?? identityLens() });
  const key = image.id + request;
  const [preview, setPreview] = useState<{ key: string; src: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [x, setX] = useState(50);
  const [y, setY] = useState(50);
  const [sampling, setSampling] = useState(false);
  const [error, setError] = useState('');
  const sampleAbort = useRef<AbortController | null>(null);
  const previewAbort = useRef<AbortController | null>(null);
  const current = useRef({ key, disabled });
  current.current = { key, disabled };
  useEffect(() => {
    sampleAbort.current?.abort();
    sampleAbort.current = null;
    setSampling(false);
    return () => { sampleAbort.current?.abort(); };
  }, [key, disabled]);
  useEffect(() => {
    setLoaded(false);
    const abort = new AbortController(); previewAbort.current = abort;
    void api.preview(image.id, JSON.parse(request), abort.signal).then(result => {
      if (!abort.signal.aborted) setPreview({ key, src: result.image });
    }).catch(error => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : 'Base preview unavailable.');
    });
    return () => { abort.abort(); sampleAbort.current?.abort(); };
  }, [image.id, request, key]);
  const ready = preview?.key === key && loaded && !disabled && !sampling;
  function close() { previewAbort.current?.abort(); sampleAbort.current?.abort(); onClose(); }
  async function sample(sampleX: number, sampleY: number) {
    if (!ready || previewAbort.current?.signal.aborted || (sampleAbort.current && !sampleAbort.current.signal.aborted)) return;
    const abort = new AbortController(); sampleAbort.current = abort;
    setSampling(true); setError('');
    try {
      const result = await api.whiteBalance(image.id, { frame: JSON.parse(request).frame, lens: JSON.parse(request).lens, x: sampleX, y: sampleY }, abort.signal);
      if (abort.signal.aborted || current.current.key !== key || current.current.disabled) return;
      onChange({ white_balance_red: result.white_balance_red, white_balance_blue: result.white_balance_blue });
      close();
    } catch (error) {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : 'Could not sample this patch. Try another known neutral patch.');
    } finally {
      if (sampleAbort.current === abort) { sampleAbort.current = null; setSampling(false); }
    }
  }
  return <Dialog title="Pick white balance" locked={false} onClose={close}>
    <p className="dialog-description">Choose a known neutral, smooth gray patch. The preview locates the patch; a 9 × 9 pixel neighborhood is sampled from the decoded-linear-sRGB source, not these display pixels.</p>
    <div className="white-balance-preview-stage">
      {preview?.key === key && <img key={key} src={preview.src} data-testid="white-balance-preview" alt={`Framed base preview of ${image.filename}`} onLoad={() => setLoaded(true)} onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const sampleX = (event.clientX - rect.left) / rect.width;
        const sampleY = (event.clientY - rect.top) / rect.height;
        if (sampleX < 0 || sampleX >= 1 || sampleY < 0 || sampleY >= 1) return;
        void sample(sampleX, sampleY);
      }} />}
      {!loaded && <p role="status">Loading base preview…</p>}
    </div>
    <fieldset className="white-balance-coordinates" disabled={!ready}><legend>Neutral patch position</legend>
      <label>Sample X (%)<NumberInput label="Sample X (%)" value={x} min={0} max={99.99} step={.01} onChange={setX} /></label>
      <label>Sample Y (%)<NumberInput label="Sample Y (%)" value={y} min={0} max={99.99} step={.01} onChange={setY} /></label>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {sampling && <p role="status">Sampling neutral patch…</p>}
    <div className="dialog-actions"><button data-initial-focus onClick={close}>Cancel</button><button className="primary" disabled={!ready} onClick={() => void sample(x / 100, y / 100)}>Sample neutral patch</button></div>
  </Dialog>;
}
