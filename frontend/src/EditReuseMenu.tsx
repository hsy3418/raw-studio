import { useEffect, useId, useRef, useState } from 'react';
import './EditReuse.css';

export interface EditReuseMenuProps {
  disabled: boolean; canCopy: boolean; canPaste: boolean;
  onCopy: () => void; onPaste: () => void; onPresets: () => void;
}
export function EditReuseMenu({ disabled, canCopy, canPaste, onCopy, onPaste, onPresets }: EditReuseMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<'first' | 'last'>('first');
  const id = useId();
  const items = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useEffect(() => {
    if (disabled) setOpen(false);
    else if (open) { const enabled = items(); (first.current === 'last' ? enabled.at(-1) : enabled[0])?.focus(); }
  }, [open, disabled, canCopy, canPaste]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return <div className="edit-reuse-menu" ref={root} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button type="button" ref={trigger} disabled={disabled} aria-haspopup="menu" aria-expanded={open && !disabled} aria-controls={open ? id : undefined}
      onClick={() => { first.current = 'first'; setOpen(!open); }}
      onKeyDown={(event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); first.current = event.key === 'ArrowUp' ? 'last' : 'first'; setOpen(true); } }}>Edit reuse</button>
    {open && !disabled && <div role="menu" aria-label="Edit reuse" id={id} onKeyDown={(event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === 'Tab') close();
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const enabled = items(); const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
        enabled[next]?.focus();
      }
    }}>
      {([{ label: 'Copy edits', enabled: canCopy, action: onCopy }, { label: 'Paste edits', enabled: canPaste, action: onPaste }, { label: 'Presets', enabled: true, action: onPresets }]).map(({ label, enabled, action }) =>
        <button type="button" role="menuitem" tabIndex={-1} key={label} disabled={!enabled} onClick={() => { close(); action(); }}>{label}</button>)}
    </div>}
  </div>;
}
