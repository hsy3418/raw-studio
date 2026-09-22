import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { EditReuseMenu } from './EditReuseMenu';

it('exposes a compact menu, skips disabled copy/paste and restores focus before a dialog opens', () => {
  const onPresets = vi.fn(() => expect(screen.getByRole('button', { name: 'Edit reuse' })).toHaveFocus());
  render(<EditReuseMenu disabled={false} canCopy={false} canPaste={false} onCopy={vi.fn()} onPaste={vi.fn()} onPresets={onPresets} />);
  const trigger = screen.getByRole('button', { name: 'Edit reuse' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(screen.getByRole('menuitem', { name: 'Presets' })).toHaveFocus();
  expect(screen.getByRole('menuitem', { name: 'Copy edits' })).toBeDisabled();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Presets' }));
  expect(onPresets).toHaveBeenCalledOnce();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('supports wrapping arrows, Home, End, Escape and nontrapping Tab; closes outside and when disabled', () => {
  const p = { disabled: false, canCopy: true, canPaste: true, onCopy: vi.fn(), onPaste: vi.fn(), onPresets: vi.fn() };
  const ui = render(<><EditReuseMenu {...p} /><button>Next</button></>);
  const trigger = screen.getByRole('button', { name: 'Edit reuse' });
  fireEvent.keyDown(trigger, { key: 'ArrowUp' });
  expect(screen.getByRole('menuitem', { name: 'Presets' })).toHaveFocus();
  for (const [key, name] of [['ArrowDown', 'Copy edits'], ['End', 'Presets'], ['Home', 'Copy edits'], ['ArrowUp', 'Presets']]) {
    fireEvent.keyDown(document.activeElement!, { key }); expect(screen.getByRole('menuitem', { name })).toHaveFocus();
  }
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); expect(trigger).toHaveFocus();
  fireEvent.click(trigger); const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  fireEvent(document.activeElement!, event); expect(event.defaultPrevented).toBe(false); expect(trigger).toHaveFocus();
  fireEvent.click(trigger); fireEvent.pointerDown(document.body); expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(trigger); ui.rerender(<EditReuseMenu {...p} disabled />); expect(trigger).toBeDisabled(); expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});
