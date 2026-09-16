import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Library } from './Library';
import { readLibraryView } from './library-state';

const props = () => ({ images: [], totalCount: 0, selectedId: null, onSelect: vi.fn(), onOpen: vi.fn(), busy: false, view: readLibraryView(), onViewChange: vi.fn(), onImport: vi.fn(), onDropFiles: vi.fn() });
it('offers an in-context local-copy import action in an empty Library', () => {
  const p = props(); render(<Library {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open photos' }));
  expect(p.onImport).toHaveBeenCalledOnce();
  expect(screen.getByText(/working copies/i)).toBeVisible();
});
it('prevents file navigation on drop and imports only when not busy', () => {
  const p = props(); const ui = render(<Library {...p} />);
  const region = screen.getByRole('region', { name: 'Photo library' });
  const file = new File(['synthetic'], 'test.png', { type: 'image/png' });
  const drop = () => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
    fireEvent(region, event); expect(event.defaultPrevented).toBe(true);
  };
  drop(); expect(p.onDropFiles).toHaveBeenCalledWith([file]);
  ui.rerender(<Library {...p} busy />);
  drop(); expect(p.onDropFiles).toHaveBeenCalledOnce();
});
