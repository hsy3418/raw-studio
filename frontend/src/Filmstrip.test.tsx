import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Filmstrip } from './Filmstrip';
import { thumbnailURL } from './Library';
import { defaults, type ImageRecord } from './types';

const photos = (count: number): ImageRecord[] => Array.from({ length: count }, (_, i) => ({
  id: `photo-${i}`, filename: `photo-${i}.CR2`, width: 1000, height: 800,
  is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults(),
}));

it('reveals the same active photograph when refreshed catalog insertions move it to another page', () => {
  const images = photos(53);
  const ui = render(<Filmstrip images={images} selectedId={images[20].id} disabled={false} onSelect={vi.fn()} />);
  const added = photos(8).map(image => ({ ...image, id: `new-${image.id}`, filename: `new-${image.filename}` }));
  ui.rerender(<Filmstrip images={[...added, ...images]} selectedId={images[20].id} disabled={false} onSelect={vi.fn()} />);
  expect(screen.getByRole('button', { name: images[20].filename })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('status')).toHaveTextContent('25–48 of 61 photographs');
});

it('does not spend photograph height on paging controls for a single page', () => {
  const images = photos(4);
  render(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Previous photos' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Next photos' })).not.toBeInTheDocument();
  expect(screen.getByTestId('image-list').querySelectorAll('.film-card')).toHaveLength(4);
});

it('bounds mounted cards and saved thumbnails to 24 with exact filename names and independent paging', () => {
  const images = photos(53); const onSelect = vi.fn();
  images[1].is_raw = false;
  images[2].kind = 'hdr'; images[3].kind = 'focus'; images[4].kind = 'noise';
  render(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  const list = screen.getByTestId('image-list');
  expect(list).toHaveAttribute('id', 'library-filmstrip');
  expect(list.querySelectorAll('.film-card')).toHaveLength(24);
  expect(list.querySelectorAll('img')).toHaveLength(24);
  images.slice(0, 24).forEach(image => {
    const card = within(list).getByRole('button', { name: image.filename });
    expect(card.querySelector('img')).toHaveAttribute('src', thumbnailURL(image));
  });
  for (const badge of ['RAW', 'IMAGE', 'HDR', 'FOCUS', 'NOISE']) expect(within(list).getAllByText(badge).length).toBeGreaterThan(0);
  expect(screen.getByRole('status')).toHaveTextContent('1–24 of 53 photographs');
  expect(screen.getByRole('button', { name: 'Previous photos' })).toBeDisabled();
  const next = screen.getByRole('button', { name: 'Next photos' });
  expect(list.contains(next)).toBe(false);
  fireEvent.click(next);
  expect(list.querySelectorAll('.film-card')).toHaveLength(24);
  expect(screen.getByRole('status')).toHaveTextContent('25–48 of 53 photographs');
  expect(within(list).getByRole('button', { name: images[24].filename })).toBeVisible();
  fireEvent.click(next);
  expect(list.querySelectorAll('.film-card')).toHaveLength(5);
  expect(screen.getByRole('status')).toHaveTextContent('49–53 of 53 photographs');
  expect(next).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Previous photos' }));
  expect(screen.getByRole('status')).toHaveTextContent('25–48 of 53 photographs');
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(within(list).getByRole('button', { name: images[25].filename }));
  expect(onSelect).toHaveBeenCalledWith(images[25].id);
});

it('reveals the selected page initially and on selection changes, preserves manual paging on saves, and clamps catalog removal', () => {
  const images = photos(53); const onSelect = vi.fn();
  const { rerender } = render(<Filmstrip images={images} selectedId={images[30].id} disabled={false} onSelect={onSelect} />);
  expect(screen.getByRole('button', { name: images[30].filename })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('status')).toHaveTextContent('25–48 of 53 photographs');
  fireEvent.click(screen.getByRole('button', { name: 'Next photos' }));
  rerender(<Filmstrip images={images.map(image => ({ ...image }))} selectedId={images[30].id} disabled={false} onSelect={onSelect} />);
  expect(screen.getByRole('status')).toHaveTextContent('49–53 of 53 photographs');
  rerender(<Filmstrip images={images} selectedId={images[2].id} disabled={false} onSelect={onSelect} />);
  expect(screen.getByRole('button', { name: images[2].filename })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Next photos' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next photos' }));
  rerender(<Filmstrip images={images.slice(0, 25)} selectedId={images[2].id} disabled={false} onSelect={onSelect} />);
  expect(screen.getByRole('status')).toHaveTextContent('25–25 of 25 photographs');
  expect(screen.getByTestId('image-list').querySelectorAll('.film-card')).toHaveLength(1);
  rerender(<Filmstrip images={[]} selectedId={null} disabled={false} onSelect={onSelect} />);
  expect(screen.getByTestId('image-list')).toBeEmptyDOMElement();
  expect(screen.queryByRole('button', { name: 'Previous photos' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Next photos' })).not.toBeInTheDocument();
  expect(onSelect).not.toHaveBeenCalled();
});

it('scrolls the selected card inside the filmstrip only, in either direction, without stealing focus', () => {
  const images = photos(4); const onSelect = vi.fn();
  const { rerender } = render(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  const list = screen.getByTestId('image-list');
  Object.defineProperty(list, 'clientWidth', { configurable: true, value: 200 });
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ left: 10, right: 210, width: 200 } as DOMRect);
  const right = screen.getByRole('button', { name: images[3].filename });
  vi.spyOn(right, 'getBoundingClientRect').mockReturnValue({ left: 300, right: 406, width: 106 } as DOMRect);
  const previous = screen.getByRole('button', { name: images[1].filename });
  // An unrelated card retains focus while selection changes externally.
  previous.focus();
  const documentScroll = vi.spyOn(window, 'scrollTo');
  rerender(<Filmstrip images={images} selectedId={images[3].id} disabled={false} onSelect={onSelect} />);
  expect(list.scrollLeft).toBe(196);
  expect(previous).toHaveFocus();
  const left = screen.getByRole('button', { name: images[0].filename });
  vi.spyOn(left, 'getBoundingClientRect').mockReturnValue({ left: -80, right: 26, width: 106 } as DOMRect);
  rerender(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  expect(list.scrollLeft).toBe(106);
  expect(documentScroll).not.toHaveBeenCalled();
});

it('moves keyboard selection across pages and restores focus only after the parent accepts a delayed selection', () => {
  const images = photos(53); const onSelect = vi.fn();
  const { rerender } = render(<Filmstrip images={images} selectedId={images[23].id} disabled={false} onSelect={onSelect} />);
  const card = screen.getByRole('button', { name: images[23].filename });
  card.focus();
  fireEvent.keyDown(card, { key: 'ArrowRight' });
  expect(onSelect).toHaveBeenLastCalledWith(images[24].id);
  expect(card).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent('1–24 of 53 photographs');
  rerender(<Filmstrip images={images} selectedId={images[23].id} disabled={true} onSelect={onSelect} />);
  rerender(<Filmstrip images={images} selectedId={images[24].id} disabled={true} onSelect={onSelect} />);
  rerender(<Filmstrip images={images} selectedId={images[24].id} disabled={false} onSelect={onSelect} />);
  const selected = screen.getByRole('button', { name: images[24].filename });
  expect(selected).toHaveFocus();
  for (const [key, target] of [['ArrowLeft', 23], ['End', 52], ['Home', 0]] as const) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(onSelect).toHaveBeenLastCalledWith(images[target].id);
    rerender(<Filmstrip images={images} selectedId={images[target].id} disabled={false} onSelect={onSelect} />);
    expect(screen.getByRole('button', { name: images[target].filename })).toHaveFocus();
  }
});

it('ignores modified keys and blocks pointer and keyboard selection while disabled', () => {
  const images = photos(25); const onSelect = vi.fn();
  const { rerender } = render(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  const card = screen.getByRole('button', { name: images[0].filename });
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
    expect(fireEvent.keyDown(card, { key: 'ArrowRight', [modifier]: true })).toBe(true);
  }
  fireEvent.keyDown(card, { key: 'a' });
  expect(onSelect).not.toHaveBeenCalled();
  rerender(<Filmstrip images={images} selectedId={images[0].id} disabled={true} onSelect={onSelect} />);
  expect(card).toBeDisabled();
  fireEvent.click(card);
  fireEvent.keyDown(card, { key: 'End' });
  expect(onSelect).not.toHaveBeenCalled();
});

it('shows honest errors, retries explicitly without selecting, and resets retries on saved URL changes without replacing the card', () => {
  const images = photos(2); const onSelect = vi.fn();
  const { rerender } = render(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  const card = screen.getByRole('button', { name: images[0].filename });
  const source = thumbnailURL(images[0]);
  fireEvent.error(card.querySelector('img')!);
  expect(within(card).getByText('Thumbnail unavailable')).toBeVisible();
  expect(card.querySelector('img')).toBeNull();
  rerender(<Filmstrip images={[...images]} selectedId={images[1].id} disabled={false} onSelect={onSelect} />);
  expect(card.querySelector('img')).toBeNull();
  const retry = screen.getByRole('button', { name: `Retry thumbnail for ${images[0].filename}` });
  expect(card.contains(retry)).toBe(false);
  fireEvent.click(retry);
  expect(card.querySelector('img')).toHaveAttribute('src', `${source}&retry=1`);
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.error(card.querySelector('img')!);
  fireEvent.click(screen.getByRole('button', { name: `Retry thumbnail for ${images[0].filename}` }));
  expect(card.querySelector('img')).toHaveAttribute('src', `${source}&retry=2`);
  fireEvent.error(card.querySelector('img')!);
  card.focus();
  const saved = images.map(image => ({ ...image, adjustments: { ...image.adjustments, exposure: 1.5 } }));
  rerender(<Filmstrip images={saved} selectedId={images[1].id} disabled={false} onSelect={onSelect} />);
  expect(screen.getByRole('button', { name: images[0].filename })).toBe(card);
  expect(card).toHaveFocus();
  expect(card.querySelector('img')).toHaveAttribute('src', thumbnailURL(saved[0]));
  expect(screen.queryByText('Thumbnail unavailable')).not.toBeInTheDocument();
  const img = card.querySelector('img');
  rerender(<Filmstrip images={saved.map(image => ({ ...image }))} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  expect(card.querySelector('img')).toBe(img);
  expect(card).toHaveFocus();
});

it('keeps the selected card visible when the scroller narrows and releases its resize observer', () => {
  let resize: (() => void) | undefined;
  const observe = vi.fn(); const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  const images = photos(2);
  const { unmount } = render(<Filmstrip images={images} selectedId={images[1].id} disabled={false} onSelect={vi.fn()} />);
  const list = screen.getByTestId('image-list');
  expect(observe).toHaveBeenCalledWith(list);
  Object.defineProperty(list, 'clientWidth', { configurable: true, value: 140 });
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 140 } as DOMRect);
  vi.spyOn(screen.getByRole('button', { name: images[1].filename }), 'getBoundingClientRect').mockReturnValue({ left: 115, right: 221 } as DOMRect);
  act(() => resize!());
  expect(list.scrollLeft).toBe(81);
  unmount();
  expect(disconnect).toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('preserves a healthy focused card through autosave and clamps keyboard navigation at both catalog ends', () => {
  const images = photos(2); const onSelect = vi.fn();
  const { rerender } = render(<Filmstrip images={images} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  const first = screen.getByRole('button', { name: images[0].filename });
  const thumbnail = first.querySelector('img');
  first.focus();
  const saved = [{ ...images[0], adjustments: { ...images[0].adjustments, contrast: 20 } }, images[1]];
  rerender(<Filmstrip images={saved} selectedId={images[0].id} disabled={false} onSelect={onSelect} />);
  expect(screen.getByRole('button', { name: images[0].filename })).toBe(first);
  expect(first).toHaveFocus();
  expect(first.querySelector('img')).toBe(thumbnail);
  expect(thumbnail).toHaveAttribute('src', thumbnailURL(saved[0]));
  const focus = vi.spyOn(first, 'focus');
  fireEvent.keyDown(first, { key: 'ArrowLeft' });
  expect(onSelect).toHaveBeenLastCalledWith(images[0].id);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  rerender(<Filmstrip images={saved} selectedId={images[1].id} disabled={false} onSelect={onSelect} />);
  fireEvent.keyDown(screen.getByRole('button', { name: images[1].filename }), { key: 'ArrowRight' });
  expect(onSelect).toHaveBeenLastCalledWith(images[1].id);
});
