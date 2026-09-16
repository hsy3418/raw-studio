import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import './test/dialog';
import { defaults, type ImageRecord, type Preview } from './types';

const photo = (id = 'a'): ImageRecord => ({ id, filename: `${id}.CR2`, width: 5760, height: 3840, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults() });
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 1280, height: 853, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
function server(images: ImageRecord[] = [photo(), photo('b')]) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    let value: unknown;
    if (url === '/api/health') value = { status: 'ok', raw_supported: true };
    else if (url === '/api/images') value = images;
    else if (url.endsWith('/preview')) value = preview;
    else if (url.endsWith('/adjustments')) value = { ...photo(url.split('/')[3]), adjustments: JSON.parse(init!.body as string) };
    else throw Error(`Unexpected fetch: ${url}`);
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value), clear: () => data.clear() });
});
afterEach(() => { sessionStorage.clear(); });

it('automatically thumbnails only the current 48-card page with size controls and type badges', async () => {
  const images = Array.from({ length: 101 }, (_, i) => photo(`photo-${i}`));
  images[1].is_raw = false;
  images[2].kind = 'hdr'; images[3].kind = 'focus'; images[4].kind = 'noise';
  const fetcher = server(images); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  const library = screen.getByRole('region', { name: 'Photo library' });
  expect(library.querySelectorAll('img')).toHaveLength(48);
  expect(library.querySelector('img')).toHaveAttribute('src', expect.stringMatching(/^\/api\/images\/photo-0\/thumbnail\?v=.+/));
  expect(library.querySelector('img')).toHaveAttribute('loading', 'lazy');
  for (const badge of ['RAW', 'IMAGE', 'HDR', 'FOCUS', 'NOISE']) expect(within(library).getAllByText(badge).length).toBeGreaterThan(0);
  expect(within(library).getByRole('status')).toHaveTextContent('Page 1 of 3');
  expect(within(library).getByRole('button', { name: 'Previous page' })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Thumbnail size'), 'Large');
  expect(screen.getByLabelText('Thumbnail size')).toHaveValue('large');
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(library.querySelectorAll('img')).toHaveLength(48);
  expect(within(library).queryByText('photo-0.CR2')).not.toBeInTheDocument();
  expect(within(library).getByText('photo-48.CR2')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(library.querySelectorAll('img')).toHaveLength(5);
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(1);
});

it('browses without rendering and safely opens a different image after flushing edits', async () => {
  const fetcher = server(); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  await user.click(screen.getByRole('button', { name: 'Library' }));
  const library = within(screen.getByRole('region', { name: 'Photo library' }));
  const before = fetcher.mock.calls.filter(([url]) => url.endsWith('/preview')).length;
  await user.click(library.getByRole('button', { name: /b.CR2/ }));
  expect(library.getByRole('button', { name: /b.CR2/ })).toHaveAttribute('aria-pressed', 'true');
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(before);
  await user.click(screen.getByRole('button', { name: 'Open in Develop' }));
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.CR2');
  expect(fetcher.mock.calls.some(([url, init]) => url === '/api/images/a/adjustments' && JSON.parse(init!.body as string).exposure === 2)).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.dblClick(screen.getByRole('button', { name: /a.CR2/ }));
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
});

it('restores workspace, page, size, scroll and independent browse/editor selections across reload', async () => {
  server(Array.from({ length: 60 }, (_, i) => photo(`photo-${i}`)));
  const user = userEvent.setup(); const mounted = render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(within(screen.getByTestId('image-list')).getByRole('button', { name: /photo-1.CR2/ }));
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  await user.selectOptions(screen.getByLabelText('Thumbnail size'), 'Small');
  await user.click(screen.getByRole('button', { name: /photo-50.CR2/ }));
  const grid = screen.getByRole('region', { name: 'Photo library' }).querySelector('.library-grid')!;
  fireEvent.scroll(grid, { target: { scrollTop: 123 } });
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of photo-1.CR2');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('button', { name: /photo-50.CR2/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByLabelText('Thumbnail size')).toHaveValue('small');
  expect(screen.getByRole('region', { name: 'Photo library' }).querySelector('.library-grid')!.scrollTop).toBe(123);
  mounted.unmount(); render(<App />);
  const restored = await screen.findByRole('button', { name: /photo-50.CR2/ });
  expect(restored).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByLabelText('Thumbnail size')).toHaveValue('small');
  expect(screen.getByRole('region', { name: 'Photo library' }).querySelector('.library-grid')!.scrollTop).toBe(123);
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of photo-1.CR2');
  expect(localStorage.getItem('raw-studio.library-view')!.length).toBeLessThan(500);
});

it('validates persisted browsing state and clamps removed selections/pages when the catalog loads', async () => {
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library', page: 9999, size: 'giant', scroll: -20, browseId: 'removed', developId: 'missing', images: ['must not persist'] }));
  server(); const user = userEvent.setup(); render(<App />);
  await screen.findByRole('button', { name: /a.CR2/ });
  expect(screen.getByRole('status')).toHaveTextContent('Page 1 of 1');
  expect(screen.getByLabelText('Thumbnail size')).toHaveValue('medium');
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeDisabled();
  expect(screen.getByRole('region', { name: 'Photo library' }).querySelector('.library-grid')!.scrollTop).toBe(0);
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
  const stored = JSON.parse(localStorage.getItem('raw-studio.library-view')!);
  expect(stored).toMatchObject({ page: 0, browseId: null, size: 'medium', scroll: 0 });
  expect(stored).not.toHaveProperty('images');
});

it('moves keyboard focus/selection in the grid and Enter opens without hijacking select keys', async () => {
  const fetcher = server(); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  const a = screen.getByRole('button', { name: /a.CR2/ });
  a.focus(); await user.keyboard('{ArrowRight}');
  const b = screen.getByRole('button', { name: /b.CR2/ });
  expect(b).toHaveFocus(); expect(b).toHaveAttribute('aria-pressed', 'true');
  await user.keyboard('{Home}'); expect(a).toHaveFocus();
  await user.keyboard('{End}'); expect(b).toHaveFocus();
  screen.getByLabelText('Thumbnail size').focus(); await user.keyboard('b{Enter}');
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  b.focus(); await user.keyboard('b');
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(1);
  await user.keyboard('{Enter}');
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.CR2');
});

it('shows a failed thumbnail placeholder and retries only on explicit request', async () => {
  server(); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  const card = screen.getByRole('button', { name: /a.CR2/ });
  const source = card.querySelector('img')!.getAttribute('src');
  fireEvent.error(card.querySelector('img')!);
  expect(within(card).getByText('Thumbnail unavailable')).toBeVisible();
  expect(card.querySelector('img')).toBeNull();
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  expect(card.querySelector('img')).toBeNull();
  const retry = screen.getByRole('button', { name: 'Retry thumbnail for a.CR2' });
  expect(retry.closest('.library-card')).toBeNull();
  await user.click(retry);
  expect(card.querySelector('img')).not.toBeNull();
  expect(card.querySelector('img')!.getAttribute('src')).toContain(source);
  expect(screen.queryByText('Thumbnail unavailable')).not.toBeInTheDocument();
});

it.each([
  ['hdr', 'HDR merge', 'Merge HDR', 'Cancel HDR merge'],
  ['focus', 'Focus stack', 'Stack focus', 'Cancel focus stack'],
  ['noise', 'Noise stack', 'Stack noise', 'Cancel noise stack'],
])('keeps Library browsing available during %s with reachable non-trapping progress/cancel', async (kind, label, start, cancel) => {
  const fetcher = server(Array.from({ length: 50 }, (_, i) => ({ ...photo(`photo-${i}`), exposure_ev: i - 1 })));
  const original = fetcher.getMockImplementation()!;
  let polling = 0;
  fetcher.mockImplementation(async (url, init) => {
    if (url.startsWith(`/api/${kind}/jobs`)) {
      if (init?.method === 'GET') polling++;
      return new Response(JSON.stringify({ id: 'job', status: url.endsWith('/cancel') ? 'cancelled' : 'running', stage: 'Merging', progress: 0.25, error: null }));
    }
    return original(url, init);
  });
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await user.click(screen.getByRole('menuitem', { name: label }));
  const dialog = within(screen.getByRole('dialog'));
  await user.click(dialog.getByLabelText('photo-0.CR2')); await user.click(dialog.getByLabelText('photo-1.CR2'));
  await user.click(dialog.getByRole('button', { name: start }));
  await dialog.findByRole('progressbar');
  await user.click(dialog.getByRole('button', { name: 'Hide progress' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  await user.click(screen.getByRole('button', { name: /photo-49.CR2/ }));
  await user.selectOptions(screen.getByLabelText('Thumbnail size'), 'Large');
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeDisabled();
  await user.dblClick(screen.getByRole('button', { name: /photo-49.CR2/ }));
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  await waitFor(() => expect(polling).toBeGreaterThan(0), { timeout: 2000 });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Stack progress' }));
  await user.click(screen.getByRole('button', { name: cancel }));
  await screen.findByText(/cancelled. Originals are unchanged/);
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeEnabled();
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/job/cancel'))).toBe(true);
});

it.each(['hdr', 'focus', 'noise'])('loads browsable thumbnails after reloading a running %s job without a Develop render', async kind => {
  sessionStorage.setItem(`raw-studio.${kind}-job`, 'job');
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library', browseId: 'b', developId: 'a' }));
  const fetcher = server(); const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((url, init) => url.includes(`/${kind}/jobs/`) ? Promise.resolve(new Response(JSON.stringify({ id: 'job', status: 'running', stage: 'Merging', progress: 0.4 }))) : original(url, init));
  const user = userEvent.setup(); render(<App />);
  await screen.findByRole('dialog');
  await user.click(screen.getByRole('button', { name: 'Hide progress' }));
  expect(await screen.findByRole('button', { name: /b.CR2/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('region', { name: 'Photo library' }).querySelectorAll('img')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeDisabled();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(0);
  expect(fetcher.mock.calls[0][0]).toBe(`/api/${kind}/jobs/job`);
});

it('keeps thumbnail URLs stable for browsing and changes them only when saved adjustments change', async () => {
  const fetcher = server(); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  const src = () => screen.getByRole('button', { name: /a.CR2/ }).querySelector('img')!.getAttribute('src');
  const initial = src();
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  await user.selectOptions(screen.getByLabelText('Thumbnail size'), 'Small');
  expect(src()).toBe(initial);
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '1.5' } });
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(src()).toBe(initial);
  screen.getByRole('button', { name: /a.CR2/ }).focus();
  await waitFor(() => expect(src()).not.toBe(initial), { timeout: 2000 });
  expect(screen.getByRole('button', { name: /a.CR2/ })).toHaveFocus();
  const saved = src();
  await user.click(screen.getByRole('button', { name: /a.CR2/ }));
  expect(src()).toBe(saved);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/adjustments'))).toHaveLength(1);
});

it('keeps edits and Library open when flushing before selection fails', async () => {
  const fetcher = server(); const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((url, init) => url.endsWith('/adjustments') ? Promise.reject(Error('Disk full')) : original(url, init));
  const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  await user.click(screen.getByRole('button', { name: 'Open in Develop' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Disk full');
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
});

it.each(['null', '{broken', '{"workspace":"bad","page":-2,"size":42}', '[]'])('ignores corrupt persisted view %s', async stored => {
  localStorage.setItem('raw-studio.library-view', stored); server(); render(<App />);
  await screen.findByTestId('photo-preview');
  expect(screen.getByRole('button', { name: 'Develop' })).toHaveAttribute('aria-pressed', 'true');
});

it('still browses when local storage reads and writes are blocked', async () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw Error('Blocked'); }, setItem: () => { throw Error('Blocked'); } });
  server(); const user = userEvent.setup(); render(<App />); await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('button', { name: /a.CR2/ })).toBeVisible();
});

it('uses rendered grid rows for vertical keyboard navigation', async () => {
  server([photo('a'), photo('b'), photo('c'), photo('d')]); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview'); await user.click(screen.getByRole('button', { name: 'Library' }));
  const cards = ['a', 'b', 'c', 'd'].map(id => screen.getByRole('button', { name: new RegExp(`${id}.CR2`) }));
  cards.forEach((card, index) => vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ top: index < 2 ? 0 : 200 } as DOMRect));
  cards[0].focus(); await user.keyboard('{ArrowDown}'); expect(cards[2]).toHaveFocus();
  await user.keyboard('{ArrowUp}'); expect(cards[0]).toHaveFocus();
});

it('starts in Develop and opens a dedicated Library without hidden Develop thumbnails', async () => {
  server(); const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  expect(screen.getByRole('button', { name: 'Develop' })).toHaveAttribute('aria-pressed', 'true');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  const library = screen.getByRole('region', { name: 'Photo library' });
  expect(within(library).getByRole('button', { name: /a.CR2/ })).toBeVisible();
  expect(screen.queryByTestId('image-list')).not.toBeInTheDocument();
  expect(screen.queryByRole('complementary', { name: 'Develop adjustments' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByTestId('image-list')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Photo library' })).not.toBeInTheDocument();
});
