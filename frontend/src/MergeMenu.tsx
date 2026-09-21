import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import './MergeMenu.css';

const modes = [{ id: 'hdr', label: 'HDR merge' }, { id: 'focus', label: 'Focus stack' }, { id: 'noise', label: 'Noise stack' }] as const;
export function MergeMenu({ disabled, reason, available, onChoose }: { disabled: boolean; reason?: string | null; available?: Record<'hdr' | 'focus' | 'noise', boolean>; onChoose: (mode: 'hdr' | 'focus' | 'noise') => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstIndex = useRef(0);
  const menuId = useId();
  const reasonId = useId();
  const items = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
  function close(restore = false) { setOpen(false); if (restore) trigger.current?.focus(); }
  function show(index = 0) { if (!disabled) { firstIndex.current = index; setOpen(true); } }
  useEffect(() => {
    if (disabled) { setOpen(false); return; }
    if (open) items()[Math.min(firstIndex.current, items().length - 1)]?.focus();
  }, [open, disabled]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const choices = items();
    const index = choices.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % choices.length : event.key === 'ArrowUp' ? (index + choices.length - 1) % choices.length : event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : null;
    if (next !== null) { event.preventDefault(); choices[next]?.focus(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'Tab') close(true);
  }
  return <div className="merge-launcher" ref={root}>
    <button ref={trigger} disabled={disabled} aria-describedby={reason ? reasonId : undefined} aria-haspopup="menu" aria-expanded={open && !disabled} aria-controls={menuId}
      onClick={() => open ? close(true) : show()}
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); show(event.key === 'ArrowUp' ? modes.length - 1 : 0); } }}>Merge</button>
    {reason && <span className="library-query-hint" id={reasonId}>{reason}</span>}
    {open && !disabled && <div id={menuId} className="merge-menu" role="menu" aria-label="Merge photographs" onKeyDown={keyboard}>
      {modes.map(mode => <button key={mode.id} role="menuitem" disabled={available && !available[mode.id]} title={available && !available[mode.id] ? 'HDR requires 2–7 originals.' : undefined} tabIndex={-1} onClick={() => { if (disabled || (available && !available[mode.id])) return; close(true); onChoose(mode.id); }}>{mode.label}</button>)}
    </div>}
  </div>;
}
