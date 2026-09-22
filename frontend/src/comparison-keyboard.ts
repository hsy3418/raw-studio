// App and the standalone Comparison must agree before either consumes Escape.
export function isComparisonEscape(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || event.repeat || event.isComposing) return false;
  const target = event.target;
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable], dialog, [role="dialog"], [aria-modal="true"]')
    || target instanceof HTMLElement && target.isContentEditable) return false;
  return !document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]');
}
