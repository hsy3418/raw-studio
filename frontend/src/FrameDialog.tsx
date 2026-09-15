import { useEffect, useState } from 'react';
import { api } from './api';
import './FrameDialog.css';
import { CropCanvas } from './CropCanvas';
import { Dialog } from './Dialog';
import { NumberInput } from './NumberInput';
import { canFitAspect, editCrop, fitAspect, frameDimensions, normalizedAspect } from './frame';
import { identityFrame, type Adjustments, type Aspect, type Crop, type Frame, type ImageRecord } from './types';

export interface FrameDialogProps {
  image: ImageRecord; adjustments: Adjustments; disabled: boolean; canUndo: boolean; canRedo: boolean;
  onChange: (frame: Frame) => void; onUndo: () => void; onRedo: () => void; onClose: () => void;
}
export function FrameDialog({ image, adjustments, disabled, canUndo, canRedo, onChange, onUndo, onRedo, onClose }: FrameDialogProps) {
  const frame = adjustments.frame ?? identityFrame();
  const [guides, setGuides] = useState('thirds');
  // Crop/aspect changes never replace the manipulation surface or interrupt a drag.
  const request = JSON.stringify({ ...adjustments, frame: { ...frame, crop: identityFrame().crop, aspect: 'free' } });
  const previewKey = image.id + request;
  const [preview, setPreview] = useState<{ key: string; image: string } | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (disabled) return;
    const abort = new AbortController();
    setError('');
    void api.preview(image.id, JSON.parse(request), abort.signal).then(result => {
      if (!abort.signal.aborted) setPreview({ key: previewKey, image: result.image });
    }).catch(error => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : 'Frame preview unavailable.');
    });
    return () => abort.abort();
  }, [image.id, request, previewKey, disabled, retry]);
  const ready = preview?.key === previewKey && !disabled;
  const dimensions = frameDimensions(image.width, image.height, frame);
  function numeric(key: keyof Crop, value: number) {
    if (disabled) return;
    onChange(editCrop(frame, key, value / 100, image.width, image.height));
  }
  function transform(patch: Partial<Frame>) {
    if (!disabled) onChange(fitAspect({ ...frame, ...patch, crop: identityFrame().crop }, image.width, image.height));
  }
  return <Dialog title="Frame photograph" locked={false} onClose={onClose}>
    <div className="frame-tool">
      <div className="frame-preview">
        {ready ? <CropCanvas frame={frame} src={preview.image} filename={image.filename} ratio={dimensions.safeWidth / dimensions.safeHeight} constraint={normalizedAspect(frame, image.width, image.height)} guides={guides} onChange={onChange} /> : <p role="status">{disabled ? 'Frame editing unavailable while the editor is busy.' : 'Rendering frame preview…'}</p>}
        {error && <p role="alert">{error} <button disabled={disabled} onClick={() => setRetry(value => value + 1)}>Retry frame preview</button></p>}
      </div>
      <div className="frame-options">
        <label>Aspect ratio<select aria-label="Crop aspect ratio" aria-describedby="frame-aspect-help" disabled={disabled} value={frame.aspect} onChange={event => onChange(fitAspect({ ...frame, aspect: event.target.value as Aspect }, image.width, image.height))}>
          {(['free', 'original', '1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] as const).map(aspect => <option key={aspect} value={aspect} disabled={!canFitAspect({ ...frame, aspect }, image.width, image.height)}>{aspect === 'free' ? 'Free' : aspect === 'original' ? 'Original' : aspect}</option>)}
        </select></label>
        <label>Guides<select aria-label="Crop guides" disabled={disabled} value={guides} onChange={event => setGuides(event.target.value)}><option value="thirds">Rule of thirds</option><option value="grid">Grid</option><option value="none">None</option></select></label>
      </div>
      <fieldset disabled={disabled} className="frame-fields"><legend>Crop rectangle</legend>
        {([['x', 'left'], ['y', 'top'], ['width', 'width'], ['height', 'height']] as const).map(([key, name]) => <label key={key}>{name}
          <NumberInput label={`Crop ${name} (%)`} value={frame.crop[key] * 100} disabled={disabled} min={editCrop(frame, key, -1, image.width, image.height).crop[key] * 100} max={editCrop(frame, key, 2, image.width, image.height).crop[key] * 100} onChange={value => numeric(key, value)} />
        </label>)}
      </fieldset>
      <fieldset disabled={disabled} className="frame-transform"><legend>Orientation &amp; straighten</legend>
        <div className="frame-buttons"><button onClick={() => transform({ rotation: ((frame.rotation + 270) % 360) as Frame['rotation'] })}>Rotate counterclockwise</button><button onClick={() => transform({ rotation: ((frame.rotation + 90) % 360) as Frame['rotation'] })}>Rotate clockwise</button></div>
        <div className="frame-buttons"><button aria-pressed={frame.flip_horizontal} onClick={() => onChange({ ...frame, flip_horizontal: !frame.flip_horizontal })}>Flip horizontal</button><button aria-pressed={frame.flip_vertical} onClick={() => onChange({ ...frame, flip_vertical: !frame.flip_vertical })}>Flip vertical</button></div>
        <label>Straighten angle (°)<NumberInput label="Straighten angle" value={frame.straighten} min={-45} max={45} step={.1} onChange={straighten => transform({ straighten })} /></label>
      </fieldset>
      <p id="frame-aspect-help" className="panel-note">Unavailable aspect ratios cannot meet the 0.1% minimum crop width and height on this safe canvas. If a locked resize cannot fit at its fixed corner, the crop stays unchanged; move it or choose Free to resize.</p>
      <p className="panel-note">Changing rotation or straighten resets the crop to the safe canvas, then refits the selected aspect; it switches to Free if the lock no longer fits. Flips preserve the crop rectangle.</p>
      <p className="panel-note">Drag inside the rectangle to move; drag a corner to resize. Focus the rectangle or a corner and use arrow keys (Shift for finer steps). Preview is reduced resolution; export dimensions use full-resolution pixel edges.</p>
      <output aria-label="Framed dimensions">{dimensions.width.toLocaleString()} × {dimensions.height.toLocaleString()} px</output>
      <div className="dialog-actions">
        <button disabled={disabled || !canUndo} onClick={onUndo}>Undo</button>
        <button disabled={disabled || !canRedo} onClick={onRedo}>Redo</button>
        <button disabled={disabled} onClick={() => onChange(identityFrame())}>Reset frame</button>
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </div>
  </Dialog>;
}
