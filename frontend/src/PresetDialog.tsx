import { useEffect, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import type { EditTransfer, PresetRecord } from './edit-transfer';
import { parsePresetFile, presetApi } from './preset-api';
import { CategorySelection, defaultCategories, selectCategories } from './EditTransferDialog';
import './EditReuse.css';

export interface PresetDialogProps { sourceTransfer: EditTransfer | null; sourceLabel: string; canApply: boolean; onApply: (transfer: EditTransfer, label: string) => void; onClose: () => void }
export function PresetDialog({ sourceTransfer, sourceLabel, canApply, onApply, onClose }: PresetDialogProps) {
  const [records, setRecords] = useState<PresetRecord[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [diagnostics, setDiagnostics] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<PresetRecord | null>(null);
  const [categories, setCategories] = useState(() => defaultCategories(sourceTransfer));
  const generation = useRef(0);
  const pending = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const source = useRef(sourceTransfer);
  useEffect(() => { if (source.current !== sourceTransfer) { source.current = sourceTransfer; setCategories(defaultCategories(sourceTransfer)); } }, [sourceTransfer]);
  const selected = records.find(record => record.id === selectedId);
  const validName = name.trim().length > 0 && name.trim().length <= 80 && !/[\u0000-\u001f\u007f]/.test(name);
  const available = categories.filter(category => sourceTransfer?.categories[category] !== undefined);
  const close = () => { if (pending.current) return; ++generation.current; controller.current?.abort(); onClose(); };

  async function load(preferred = '') {
    if (pending.current) return;
    controller.current?.abort(); const request = new AbortController(); controller.current = request;
    const token = ++generation.current; setLoading(true);
    try {
      const data = await presetApi.list(request.signal);
      if (token !== generation.current) return;
      const chosen = data.presets.find(record => record.id === preferred) ?? data.presets[0];
      setRecords(data.presets); setSelectedId(chosen?.id ?? ''); setName(chosen?.name ?? ''); setError('');
      setDiagnostics(data.errors.map(item => `${item.id}: ${item.message}`).join('; '));
    } catch (error) { if (token === generation.current) setError(error instanceof Error ? error.message : 'Could not load presets.'); }
    finally { if (token === generation.current) setLoading(false); }
  }
  useEffect(() => {
    void load();
    return () => { ++generation.current; controller.current?.abort(); };
  }, []);

  async function mutate<T>(operation: (signal: AbortSignal) => Promise<T>, accept: (result: T) => void) {
    if (pending.current || loading) return;
    pending.current = true; setBusy(true); setError('');
    const token = ++generation.current; const request = new AbortController(); controller.current = request;
    try { const result = await operation(request.signal); if (token === generation.current) accept(result); }
    catch (error) { if (token === generation.current) setError(`${error instanceof Error ? error.message : 'Preset request failed.'} Your selection and unsaved name are retained. Reload presets before retrying an uncertain change.`); }
    finally { if (token === generation.current) { pending.current = false; setBusy(false); } }
  }
  const store = (record: PresetRecord) => {
    setRecords(records => records.some(item => item.id === record.id) ? records.map(item => item.id === record.id ? record : item) : [...records, record]);
    setSelectedId(record.id); setName(record.name);
  };
  const save = () => { if (sourceTransfer && validName && available.length) void mutate(signal => presetApi.create({ format: 'raw-studio-preset', version: 1, name: name.trim(), transfer: selectCategories(sourceTransfer, available) }, signal), record => { store(record); setCategories(defaultCategories(sourceTransfer)); }); };
  return <>
    <Dialog title="Presets" locked={busy || !!deleting} onClose={close}><div className="preset-dialog"><div className="preset-dialog-body">
      <label>Preset<select value={selectedId} disabled={loading || busy} onChange={event => { setSelectedId(event.target.value); setName(records.find(record => record.id === event.target.value)?.name ?? ''); }}><option value="">Choose a preset</option>{records.map(record => <option key={record.id} value={record.id}>{record.name} — {record.id}</option>)}</select></label>
      <label>Preset name<input value={name} maxLength={80} disabled={busy || loading} onChange={event => setName(event.target.value)} /></label>
      <div className="reuse-actions">
        <button type="button" disabled={busy || loading || !selected || !validName || name.trim() === selected.name} onClick={() => { if (selected) void mutate(signal => presetApi.rename(selected.id, name.trim(), selected.revision, signal), store); }}>Rename preset</button>
        <button type="button" disabled={busy || loading || !selected} onClick={() => { setError(''); setDeleting(selected ?? null); }}>Delete preset</button>
        <button type="button" disabled={busy || loading} onClick={() => void load(selectedId)}>Reload presets</button>
        <button type="button" disabled={busy || loading || !selected} onClick={() => { if (selected) void mutate(signal => presetApi.export(selected.id, signal), preset => {
          const url = URL.createObjectURL(new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' }));
          const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'raw-studio-preset.json'; document.body.append(anchor);
          try { anchor.click(); } finally { anchor.remove(); const revoke = URL.revokeObjectURL.bind(URL); window.setTimeout(() => revoke(url), 1000); }
        }); }}>Export preset</button>
      </div>
      <section aria-label="Save source as preset"><p>Source: <strong>{sourceLabel}</strong></p>
        <CategorySelection transfer={sourceTransfer} selected={available} onChange={setCategories} disabled={busy || !sourceTransfer} />
        <button type="button" disabled={busy || loading || !sourceTransfer || !validName || !available.length} onClick={save}>Save preset</button>
      </section>
      <label>Import preset<input type="file" accept="application/json,.json" disabled={busy || loading} onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void mutate(async signal => { const preset = await parsePresetFile(file); if (signal.aborted) throw new Error('Import cancelled.'); return presetApi.create(preset, signal); }, record => { store(record); setCategories(defaultCategories(sourceTransfer)); });
      }} /></label>
      {diagnostics && <p role="alert">{diagnostics}</p>}
      {error && !deleting && <p role="alert">{error}</p>}
      {loading && <p role="status">Loading presets…</p>}
      {busy && !deleting && <p role="status">Working…</p>}
      </div>
      <div className="dialog-actions"><button type="button" data-initial-focus disabled={busy} onClick={close}>Cancel</button><button type="button" disabled={!selected || !canApply || loading || busy} onClick={() => { if (selected) onApply(structuredClone(selected.transfer), `Preset: ${selected.name}`); }}>Apply preset</button></div>
    </div></Dialog>
    {deleting && <Dialog title="Delete preset?" locked={busy} onClose={() => setDeleting(null)}><div className="preset-confirmation"><p>Delete “{deleting.name}” ({deleting.id})? This removes only the preset, not photo edits.</p>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" data-initial-focus disabled={busy} onClick={() => setDeleting(null)}>Cancel</button><button type="button" disabled={busy} onClick={() => void mutate(signal => presetApi.remove(deleting.id, deleting.revision, signal), () => { setRecords(records => records.filter(record => record.id !== deleting.id)); setSelectedId(''); setName(''); setDeleting(null); })}>Delete preset</button></div>
    </div></Dialog>}
  </>;
}
