import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MergeMenu } from './MergeMenu';

it('opens with keyboard, wraps menu focus, closes on Escape and restores trigger focus before choosing', () => {
  const choose = vi.fn(); render(<MergeMenu disabled={false} onChoose={choose} />);
  const trigger = screen.getByRole('button', { name: 'Merge' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  trigger.focus(); fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const hdr = screen.getByRole('menuitem', { name: 'HDR merge' });
  expect(hdr).toHaveFocus();
  fireEvent.keyDown(hdr, { key: 'ArrowUp' });
  expect(screen.getByRole('menuitem', { name: 'Noise stack' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(trigger).toHaveFocus(); expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(trigger); fireEvent.click(screen.getByRole('menuitem', { name: 'Focus stack' }));
  expect(choose).toHaveBeenCalledWith('focus'); expect(trigger).toHaveFocus();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('closes for outside interaction and becoming busy without exposing disabled launchers', () => {
  const choose = vi.fn(); const ui = render(<MergeMenu disabled={false} onChoose={choose} />);
  const trigger = screen.getByRole('button', { name: 'Merge' });
  fireEvent.click(trigger); fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(trigger); ui.rerender(<MergeMenu disabled onChoose={choose} />);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(trigger).toBeDisabled(); expect(choose).not.toHaveBeenCalled();
});
