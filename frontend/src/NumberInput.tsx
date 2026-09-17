import { useEffect, useState } from 'react';

export function NumberInput({ label, value, min, max, step = 0.01, disabled = false, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; disabled?: boolean; onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  function commit() {
    const number = Number(draft);
    const next = draft.trim() && Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  }
  return <input type="number" className="number-input" aria-label={label} value={draft} min={min} max={max} step={step} disabled={disabled}
    onChange={(event) => setDraft(event.target.value)} onBlur={(event) => {
      // A modal/Before/busy transition can disable the ancestor fieldset before blur.
      if (event.currentTarget.matches(':disabled')) { setDraft(String(value)); return; }
      commit();
    }}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}
