import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Library } from './Library';
import { readLibraryView } from './library-state';
import { emptySelection } from './library-selection';
import { defaults } from './types';

it('keeps Add photos available in populated and filtered catalogs with a busy explanation', () => {
  const p = props(); const images = [{ id: 'a', filename: 'a.jpg', width: 100, height: 100, is_raw: false, created_at: '', adjustments: defaults() }];
  const ui = render(<Library {...p} images={images} totalCount={1} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add photos' }));
  expect(p.onImport).toHaveBeenCalledOnce();
  ui.rerender(<Library {...p} totalCount={1} busy />);
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add photos' })).toHaveAccessibleDescription(/Wait/);
});

it('keeps search visible while advanced Filters are collapsed and indicates active restrictions', () => {
  const p = props(); const ui = render(<Library {...p} />);
  expect(screen.getByRole('searchbox', { name: 'Search filenames' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('combobox', { name: 'Flag filter' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Flag filter' }), { target: { value: 'picked' } });
  expect(p.onViewChange).toHaveBeenCalledWith({ flag: 'picked', page: 0, scroll: 0 });
  ui.rerender(<Library {...p} view={{ ...p.view, flag: 'picked' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  expect(screen.getByText('Filters active')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Clear search and filters' })).toBeVisible();
});

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
});

const props = () => ({ autoAdvance: false, onAutoAdvance: vi.fn(), focusId: null, onFocusHandled: vi.fn(), onClassify: vi.fn(), classificationBusy: false, images: [], totalCount: 0, selection: emptySelection, onClear: vi.fn(), onSelectAll: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), busy: false, view: readLibraryView(), onViewChange: vi.fn(), onImport: vi.fn(), onDropFiles: vi.fn() });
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
