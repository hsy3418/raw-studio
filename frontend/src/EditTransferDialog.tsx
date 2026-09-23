import { useId, useState } from 'react';
import { Dialog } from './Dialog';
import type { EditTransfer, TransferCategory } from './edit-transfer';
import './EditReuse.css';

const categoryLabels: readonly [TransferCategory, string][] = [
  ['exposure', 'Exposure'], ['light', 'Light'], ['white_balance', 'White balance'], ['color', 'Color'], ['levels', 'Levels'], ['curve', 'Curve'], ['detail', 'Detail'], ['lens', 'Lens'], ['frame', 'Frame'], ['hdr', 'HDR tone mapping'],
];
const safe: readonly TransferCategory[] = ['light', 'color', 'levels', 'curve', 'detail'];
export const defaultCategories = (transfer: EditTransfer | null): TransferCategory[] => safe.filter(category => transfer?.categories[category] !== undefined);
export function selectCategories(transfer: EditTransfer, selected: readonly TransferCategory[]): EditTransfer {
  return { format: transfer.format, version: transfer.version, categories: structuredClone(Object.fromEntries(selected.filter(category => transfer.categories[category] !== undefined).map(category => [category, transfer.categories[category]]))) };
}
export function CategorySelection({ transfer, selected, onChange, disabled }: { transfer: EditTransfer | null; selected: readonly TransferCategory[]; onChange: (categories: TransferCategory[]) => void; disabled: boolean }) {
  const help = useId();
  return <>
    <fieldset className="reuse-categories" disabled={disabled} aria-describedby={help}><legend>Categories</legend>
      {categoryLabels.map(([category, label]) => <label key={category}><input type="checkbox" disabled={!transfer || transfer.categories[category] === undefined} checked={selected.includes(category) && transfer?.categories[category] !== undefined} onChange={(event) => onChange(event.target.checked ? [...selected, category] : selected.filter(value => value !== category))} />{label}</label>)}
    </fieldset>
    <p id={help} className="panel-note">Unchecked categories are excluded. Exposure, White balance, Frame, Lens and HDR require individual opt-in. White balance is decoded-linear correction, not calibrated Kelvin. Frame copies composition without refitting; different dimensions may change framing. Lens must match each target; HDR requires an HDR target.</p>
  </>;
}
export interface EditTransferDialogProps {
  mode: 'copy' | 'paste'; sourceLabel: string; transfer: EditTransfer;
  targets: readonly { id: string; filename: string }[]; busy: boolean; error?: string | null;
  onConfirm: (transfer: EditTransfer) => void; onClose: () => void;
}
export function EditTransferDialog(props: EditTransferDialogProps) {
  // A fresh source/mode is a fresh opt-in decision, including when the parent reuses this component.
  return <TransferSelection key={`${props.mode}:${props.sourceLabel}`} {...props} />;
}
function TransferSelection({ mode, sourceLabel, transfer, targets, busy, error, onConfirm, onClose }: EditTransferDialogProps) {
  const [selected, setSelected] = useState(() => defaultCategories(transfer));
  const chosen = selected.filter(category => transfer.categories[category] !== undefined);
  return <Dialog title={mode === 'copy' ? 'Copy edits' : 'Paste edits'} locked={busy} onClose={onClose}>
    <div className="edit-transfer-dialog">
      <p>Source: <strong>{sourceLabel}</strong></p>
      {mode === 'paste' && <section aria-label="Target photos"><p>{targets.length} target {targets.length === 1 ? 'photo' : 'photos'}</p><ul className="reuse-targets">{targets.map(target => <li key={target.id}>{target.filename}</li>)}</ul></section>}
      <CategorySelection transfer={transfer} selected={chosen} onChange={setSelected} disabled={busy} />
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" data-initial-focus disabled={busy} onClick={onClose}>Cancel</button><button type="button" disabled={busy || !chosen.length || (mode === 'paste' && !targets.length)} onClick={() => onConfirm(selectCategories(transfer, chosen))}>{mode === 'copy' ? 'Copy selected categories' : 'Apply edits'}</button></div>
    </div>
  </Dialog>;
}
