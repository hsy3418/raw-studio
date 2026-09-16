import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import './MergeMenu.css';

const modes = [{ id: 'hdr', label: 'HDR merge' }, { id: 'focus', label: 'Focus stack' }, { id: 'noise', label: 'Noise stack' }] as const;
export function MergeMenu({ disabled, onChoose }: { disabled: boolean; onChoose: (mode: 'hdr' | 'focus' | 'noise') => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstIndex = useRef(0);
  const menuId = useId();
  const items = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  function close(restore = false) { setOpen(false); if (restore) trigger.current?.focus(); }
  function show(index = 0) { if (!disabled) { firstIndex.current = index; setOpen(true); } }
  useEffect(() => {
    if (disabled) { setOpen(false); return; }
    if (open) items()[firstIndex.current]?.focus();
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
    <button ref={trigger} disabled={disabled} aria-haspopup="menu" aria-expanded={open && !disabled} aria-controls={menuId}
      onClick={() => open ? close(true) : show()}
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); show(event.key === 'ArrowUp' ? modes.length - 1 : 0); } }}>Merge</button>
    {open && !disabled && <div id={menuId} className="merge-menu" role="menu" aria-label="Merge photographs" onKeyDown={keyboard}>
      {modes.map(mode => <button key={mode.id} role="menuitem" tabIndex={-1} onClick={() => { close(true); onChoose(mode.id); }}>{mode.label}</button>)}
    </div>}
  </div>;
}
