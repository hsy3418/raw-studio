import { useEffect, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import './Export.css';
import type { ExportSettings, ExportTarget } from './export-types';
import { defaultExportSettings, exportDimensions, exportNames, loadExportSettings, saveExportSettings, validExportSettings } from './export-settings';

export interface ExportDialogProps {
  targets: readonly ExportTarget[]; busy: boolean; error: string | null;
  onPrepare: (settings: ExportSettings, editSource: 'current' | 'saved') => void;
  onClose: () => void;
}

function NumberField({ label, value, max, disabled, onChange }: { label: string; value: number; max: number; disabled: boolean; onChange: (value: number) => void }) {
  const valid = Number.isInteger(value) && value >= 1 && value <= max;
  return <label>{label}<input type="number" min="1" max={max} step="1" disabled={disabled} aria-invalid={!valid} value={Number.isFinite(value) ? value : ''} onChange={event => onChange(event.target.value === '' ? NaN : Number(event.target.value))} /></label>;
}

export function ExportDialog({ targets, busy, error, onPrepare, onClose }: ExportDialogProps) {
  const [settings, setSettings] = useState(loadExportSettings);
  const [source, setSource] = useState<'current' | 'saved'>('current');
  const preset = settings.format === 'png' && settings.resize.mode === 'original' ? 'full-png'
    : settings.format === 'jpeg' && settings.quality === 95 && settings.resize.mode === 'original' ? 'full-jpeg'
    : settings.format === 'jpeg' && settings.quality === 85 && settings.resize.mode === 'long_edge' && settings.resize.long_edge === 2048 ? 'web-jpeg' : '';
  const submitted = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => { if (!busy) { submitted.current = false; setSubmitting(false); } }, [busy, error]);
  const disabled = busy || submitting;
  const valid = validExportSettings(settings);
  const dimensions = targets.map(target => {
    try { return exportDimensions(target.width, target.height, (source === 'current' ? target.current_adjustments : target.saved_adjustments).frame, settings.resize); }
    catch { return null; }
  });
  const canPrepare = valid && targets.length >= 1 && targets.length <= 200 && dimensions.every(Boolean) && !disabled;
  const prepare = () => {
    if (!canPrepare || submitted.current) return;
    submitted.current = true; setSubmitting(true);
    const snapshot = { ...settings, resize: { ...settings.resize } };
    saveExportSettings(snapshot); onPrepare(snapshot, source);
  };
  const change = (patch: Partial<ExportSettings>) => { setSettings(previous => ({ ...previous, ...patch })); };
  const names = exportNames(targets.map(target => target.filename), settings.format);
  return <Dialog title="Export photographs" locked={false} onClose={onClose}>
    <div className="export-dialog">
      <div className="export-actions"><button data-initial-focus onClick={onClose}>Cancel</button></div>
      <div className="export-body">
        <p>{targets.length} {targets.length === 1 ? 'photograph' : 'photographs'}</p>
        {(targets.length < 1 || targets.length > 200) && <p role="alert">Choose 1–200 photographs to export.</p>}
        <ul className="export-targets" aria-label="Export photographs" tabIndex={0}>{targets.map((target, index) => {
          const size = dimensions[index];
          return <li key={target.image_id}><strong>{target.filename}</strong><span>{names[index]}</span><span>{size ? `${size.width} × ${size.height} px` : 'Dimensions unavailable'}</span><span>{source === 'current' && target.current_unsaved ? 'Current unsaved edits' : 'Saved edits'}</span></li>;
        })}</ul>
        <div className="export-fields">
          <label>Output preset<select disabled={disabled} value={preset} onChange={event => {
            const value = event.target.value;
            if (value) setSettings({ ...defaultExportSettings(), format: value === 'full-png' ? 'png' : 'jpeg', quality: value === 'web-jpeg' ? 85 : 95, resize: value === 'web-jpeg' ? { mode: 'long_edge', long_edge: 2048 } : { mode: 'original' } });
          }}><option value="">Custom settings</option><option value="full-jpeg">Full-size JPEG</option><option value="web-jpeg">Web JPEG — 2048 px</option><option value="full-png">Full-size PNG</option></select></label>
          <label>File format<select disabled={disabled} value={settings.format} onChange={event => change({ format: event.target.value as ExportSettings['format'], quality: event.target.value === 'png' && (!Number.isInteger(settings.quality) || settings.quality < 1 || settings.quality > 100) ? defaultExportSettings().quality : settings.quality })}><option value="jpeg">JPEG</option><option value="png">PNG</option></select></label>
          <NumberField label="JPEG quality" max={100} disabled={disabled || settings.format === 'png'} value={settings.quality} onChange={quality => change({ quality })} />
          <label>Resize<select disabled={disabled} value={settings.resize.mode} onChange={event => change({ resize: event.target.value === 'original' ? { mode: 'original' } : event.target.value === 'long_edge' ? { mode: 'long_edge', long_edge: 2048 } : { mode: 'fit_box', width: 2048, height: 2048 } })}><option value="original">Original size (no resize)</option><option value="long_edge">Long edge</option><option value="fit_box">Fit within box</option></select></label>
          {settings.resize.mode === 'long_edge' && <NumberField label="Long edge" max={32768} disabled={disabled} value={settings.resize.long_edge} onChange={long_edge => change({ resize: { mode: 'long_edge', long_edge } })} />}
          {settings.resize.mode === 'fit_box' && <>
            <NumberField label="Maximum width" max={32768} disabled={disabled} value={settings.resize.width} onChange={width => change({ resize: { ...settings.resize as Extract<ExportSettings['resize'], { mode: 'fit_box' }>, width } })} />
            <NumberField label="Maximum height" max={32768} disabled={disabled} value={settings.resize.height} onChange={height => change({ resize: { ...settings.resize as Extract<ExportSettings['resize'], { mode: 'fit_box' }>, height } })} />
          </>}
          <label>Edits to export<select disabled={disabled} value={source} onChange={event => setSource(event.target.value as 'current' | 'saved')}><option value="current">Current edits when available</option><option value="saved">Saved edits only</option></select></label>
        </div>
        <p>8-bit sRGB · embedded profile · source EXIF and GPS stripped.</p>
        {!valid && <p role="alert">Enter whole numbers: JPEG quality 1–100; output edges 1–32768 pixels.</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="export-actions"><button disabled={!canPrepare} onClick={prepare}>Prepare export</button></div>
    </div>
  </Dialog>;
}
