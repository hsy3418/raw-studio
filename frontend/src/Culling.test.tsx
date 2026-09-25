import { openLibraryFilters } from './test/library-ui';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import './test/dialog';
import { defaults, type ImageRecord } from './types';
import { LIBRARY_STORAGE_KEY } from './library-state';

const photo = (id: string, patch: Partial<ImageRecord> = {}): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 100, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults(), ...patch });
const response = (value: unknown) => new Response(JSON.stringify(value));
function server(images: ImageRecord[]) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/health') return response({ status: 'ok', raw_supported: true });
    if (url === '/api/images') return response(images);
    if (url.endsWith('/preview')) return response({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
    const image = images.find(image => image.id === url.split('/')[3])!;
    if (url.endsWith('/adjustments')) return response({ ...image, adjustments: JSON.parse(init!.body as string).adjustments });
    if (url.endsWith('/review')) {
      image.review = { rating: 0, flag: 'unflagged', ...image.review, ...JSON.parse(init!.body as string) };
      return response({ id: image.id, review: image.review });
    }
    throw Error(`Unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
const card = (id: string) => screen.getByRole('button', { name: new RegExp(`${id}\\.CR2`) });
const patches = (fetcher: ReturnType<typeof server>) => fetcher.mock.calls.filter(([url]) => url.endsWith('/review'));
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library' }));
});

it('hides and reopens parent-owned classification feedback without cancelling the batch', async () => {
  const fetcher = server([photo('a')]); const original = fetcher.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetcher.mockImplementation((url, init) => url.endsWith('/review') ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
  render(<App />); await screen.findByText('a.CR2'); fireEvent.click(card('a'));
  fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
  fireEvent.click(screen.getByRole('button', { name: 'Hide classification results' }));
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  await act(async () => finish(response({ id: 'a', review: { flag: 'picked', rating: 0 } })));
  expect(screen.queryByRole('region', { name: 'Classification results' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Classification results' }));
  expect(screen.getByText(/1 succeeded · 0 failed/)).toBeVisible();
  expect(patches(fetcher)).toHaveLength(1);
});

it.each([false, true])('never auto-advances a failed or multi-selection classification (multi=%s)', async multi => {
  const fetcher = server([photo('a'), photo('b'), photo('c')]); const original = fetcher.getMockImplementation()!;
  if (!multi) fetcher.mockImplementation((url, init) => url.endsWith('/review') ? Promise.resolve(new Response('{"detail":"Offline storage"}', { status: 503 })) : original(url, init));
  render(<App />); await screen.findByText('a.CR2');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-advance' }));
  fireEvent.click(card('a'));
  if (multi) fireEvent.click(card('b'), { ctrlKey: true });
  card('a').focus(); fireEvent.keyDown(card('a'), { key: 'p' });
  await screen.findByText(multi ? /2 succeeded · 0 failed/ : /0 succeeded · 1 failed/);
  expect(card('a')).toHaveFocus();
  expect(card('a')).toHaveAttribute('aria-pressed', 'true');
  expect(card('c')).toHaveAttribute('aria-pressed', 'false');
  if (!multi) expect(within(card('a')).queryByText('Picked')).not.toBeInTheDocument();
});

it('ignores held-key repeats without cancelling a successful single-photo advance', async () => {
  const fetcher = server([photo('a'), photo('b')]); const original = fetcher.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetcher.mockImplementation((url, init) => url.endsWith('/review') ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
  render(<App />); await screen.findByText('a.CR2');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-advance' }));
  fireEvent.click(card('a')); card('a').focus();
  fireEvent.keyDown(card('a'), { key: 'p' });
  fireEvent.keyDown(card('a'), { key: 'p', repeat: true });
  await act(async () => finish(response({ id: 'a', review: { flag: 'picked', rating: 0 } })));
  await waitFor(() => expect(card('b')).toHaveFocus());
  expect(patches(fetcher)).toHaveLength(1);
});

it.each(['selection', 'query', 'navigation', 'focus', 'page'].flatMap(change => [true, false].map(autoAdvance => ({ change, autoAdvance }))))('does not restore selection or steal focus after a pending batch and $change changes (auto-advance=$autoAdvance)', async ({ change, autoAdvance }) => {
  const fetcher = server(Array.from({ length: 50 }, (_, i) => photo(`photo${i}`)));
  const original = fetcher.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetcher.mockImplementation((url, init) => url.endsWith('/review') ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
  render(<App />); await screen.findByText('photo0.CR2');
  if (autoAdvance) fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-advance' }));
  else { openLibraryFilters(); fireEvent.change(screen.getByRole('combobox', { name: 'Flag filter' }), { target: { value: 'unflagged' } }); }
  fireEvent.click(card('photo0')); card('photo0').focus(); fireEvent.keyDown(card('photo0'), { key: 'p' });
  if (change === 'selection') { fireEvent.click(card('photo5')); card('photo5').focus(); }
  if (change === 'query') { fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'photo4' } }); }
  if (change === 'navigation') { fireEvent.click(screen.getByRole('button', { name: 'Develop' })); fireEvent.click(screen.getByRole('button', { name: 'Library' })); }
  if (change === 'focus') screen.getByRole('searchbox').focus();
  if (change === 'page') fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  const focused = document.activeElement;
  const selected = Array.from(document.querySelectorAll('.library-card[aria-pressed="true"]')).map(node => node.getAttribute('title'));
  await act(async () => finish(response({ id: 'photo0', review: { flag: 'picked', rating: 0 } })));
  await screen.findByText(/1 succeeded · 0 failed/);
  expect(document.activeElement).toBe(focused);
  expect(Array.from(document.querySelectorAll('.library-card[aria-pressed="true"]')).map(node => node.getAttribute('title'))).toEqual(autoAdvance ? selected : selected.filter(title => title !== 'photo0.CR2'));
  if (change === 'page') expect(screen.getByText(/Page 2 of 2/)).toBeVisible();
});

it.each([false, true])('uses the next surviving pre-action neighbor, previous at end, then an honest empty selection (auto-advance=%s)', async autoAdvance => {
  server([photo('a'), photo('b'), photo('c')]); render(<App />); await screen.findByText('a.CR2');
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Flag filter' }), { target: { value: 'unflagged' } });
  const advance = screen.getByRole('checkbox', { name: 'Auto-advance' });
  expect(advance).not.toBeChecked();
  if (autoAdvance) fireEvent.click(advance);
  fireEvent.click(card('b')); card('b').focus(); fireEvent.keyDown(card('b'), { key: 'p' });
  await waitFor(() => expect(card('c')).toHaveFocus());
  fireEvent.keyDown(card('c'), { key: 'x' });
  await waitFor(() => expect(card('a')).toHaveFocus());
  openLibraryFilters();
  expect(screen.getByRole('combobox', { name: 'Flag filter' })).toHaveValue('unflagged');
  fireEvent.keyDown(card('a'), { key: 'p' });
  await screen.findByText('No photographs match your search and filters.');
  expect(screen.getByLabelText('Selected photographs')).toHaveTextContent('0 selected');
  expect(screen.getByRole('button', { name: 'Pick' })).toBeDisabled();
});

it('auto-advances only when enabled after a successful single selection across the 48-card boundary', async () => {
  const fetcher = server(Array.from({ length: 50 }, (_, i) => photo(`photo${i}`)));
  render(<App />); await screen.findByText('photo0.CR2');
  const advance = screen.getByRole('checkbox', { name: 'Auto-advance' });
  expect(advance).not.toBeChecked();
  fireEvent.click(card('photo47')); card('photo47').focus();
  fireEvent.keyDown(card('photo47'), { key: 'p' });
  await waitFor(() => expect(within(card('photo47')).getByText('Picked')).toBeVisible());
  expect(card('photo47')).toHaveFocus();
  fireEvent.click(advance); card('photo47').focus();
  fireEvent.keyDown(card('photo47'), { key: '5' });
  await waitFor(() => expect(card('photo48')).toHaveFocus());
  expect(card('photo48')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText(/Page 2 of 2/)).toBeVisible();
  expect(patches(fetcher)).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-pressed', 'true');
});

it('classifies only focused Catalog cards with P/X/U and 0..5, ignoring unsafe key events', async () => {
  const fetcher = server([photo('a'), photo('b')]); render(<App />); await screen.findByText('a.CR2');
  fireEvent.click(card('a')); card('a').focus();
  expect(screen.getByText('Culling keyboard help', { selector: 'summary' })).toBeVisible();
  for (const [key, patch] of [['P', { flag: 'picked' }], ['x', { flag: 'rejected' }], ['u', { flag: 'unflagged' }], ...[0, 1, 2, 3, 4, 5].map(rating => [String(rating), { rating }])] as const) {
    const count = patches(fetcher).length;
    fireEvent.keyDown(card('a'), { key });
    await waitFor(() => expect(patches(fetcher)).toHaveLength(count + 1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pick' })).toBeEnabled());
    expect(JSON.parse(patches(fetcher).at(-1)![1]!.body as string)).toEqual(patch);
  }
  const count = patches(fetcher).length;
  for (const guard of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { repeat: true }, { isComposing: true }]) fireEvent.keyDown(card('a'), { key: 'p', ...guard });
  fireEvent.keyDown(card('b'), { key: 'p' });
  const input = screen.getByRole('searchbox', { name: 'Search filenames' }); input.focus();
  fireEvent.keyDown(input, { key: 'p' });
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Set rating' }), { key: '5' });
  const editable = document.createElement('span'); editable.setAttribute('contenteditable', 'true'); card('a').append(editable); fireEvent.keyDown(editable, { key: 'p' }); editable.remove();
  card('a').focus();
  const dialog = document.createElement('dialog'); dialog.setAttribute('open', ''); document.body.append(dialog); fireEvent.keyDown(card('a'), { key: 'p' }); dialog.remove();
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  fireEvent.keyDown(document.body, { key: 'p' });
  expect(patches(fetcher)).toHaveLength(count);
});

it('refuses over 200 targets explicitly and snapshots only full-query selected IDs across pages', async () => {
  const fetcher = server(Array.from({ length: 201 }, (_, i) => photo(`photo${i}`)));
  render(<App />); await screen.findByText('photo0.CR2');
  fireEvent.click(screen.getByRole('button', { name: 'Select all results' }));
  expect(screen.getByRole('button', { name: 'Pick' })).toBeDisabled();
  expect(screen.getByText(/Select at most 200 photographs/)).toBeVisible();
  expect(patches(fetcher)).toHaveLength(0);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search filenames' }), { target: { value: 'photo1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
  await waitFor(() => expect(screen.getByText(/111 succeeded · 0 failed/)).toBeVisible());
  const ids = patches(fetcher).map(([url]) => url.split('/')[3]);
  expect(ids).toEqual(Array.from({ length: 201 }, (_, i) => `photo${i}`).filter(id => id.includes('photo1')));
});

it('owns one sequential snapshot batch above Library with partial failures and no retries', async () => {
  const fetcher = server([photo('a'), photo('b'), photo('c'), photo('d')]);
  const original = fetcher.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetcher.mockImplementation((url, init) => url === '/api/images/a/review' ? new Promise<Response>(resolve => { finish = resolve; }) : url === '/api/images/b/review' ? Promise.resolve(new Response('{"detail":"Disk full"}', { status: 500 })) : original(url, init));
  render(<App />); await screen.findByText('a.CR2');
  fireEvent.click(card('a')); fireEvent.click(card('c'), { shiftKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
  expect(patches(fetcher)).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  fireEvent.click(card('d'));
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  await act(async () => finish(response({ id: 'a', review: { flag: 'picked', rating: 0 } })));
  await waitFor(() => expect(screen.getByText(/2 succeeded · 1 failed/)).toBeVisible());
  expect(screen.getByText(/b.CR2: Disk full/)).toBeVisible();
  expect(patches(fetcher).map(([url]) => url)).toEqual(['/api/images/a/review', '/api/images/b/review', '/api/images/c/review']);
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(within(card('a')).getByText('Picked')).toBeVisible();
  expect(within(card('c')).getByText('Picked')).toBeVisible();
  expect(within(card('b')).queryByText('Picked')).not.toBeInTheDocument();
  expect(card('d')).toHaveAttribute('aria-pressed', 'true');
});

it('queries flags and minimum stars before pagination and clears all composed filters', async () => {
  server([...Array.from({ length: 48 }, (_, i) => photo(`z${i}`)), photo('a', { review: { flag: 'picked', rating: 4 } }), photo('b', { review: { flag: 'rejected', rating: 5 } })]);
  render(<App />); await screen.findByText('z0.CR2');
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Flag filter' }), { target: { value: 'picked' } });
  expect(card('a')).toBeVisible(); expect(screen.queryByText('z0.CR2')).not.toBeInTheDocument();
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Rating filter' }), { target: { value: '5' } });
  expect(screen.getByText('No photographs match your search and filters.')).toBeVisible();
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Flag filter' }), { target: { value: 'all' } });
  expect(card('b')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  openLibraryFilters();
  expect(screen.getByRole('combobox', { name: 'Flag filter' })).toHaveValue('all');
  openLibraryFilters();
  expect(screen.getByRole('combobox', { name: 'Rating filter' })).toHaveValue('all');
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'rating' } });
  expect(Array.from(document.querySelectorAll('.library-filename')).slice(0, 2).map(node => node.textContent)).toEqual(['b.CR2', 'a.CR2']);
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'flag' } });
  expect(Array.from(document.querySelectorAll('.library-filename')).slice(0, 2).map(node => node.textContent)).toEqual(['b.CR2', 'a.CR2']);
  openLibraryFilters();
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort direction' }), { target: { value: 'asc' } });
  expect(document.querySelector('.library-filename')).toHaveTextContent('z0.CR2');
});

it('sets optional stars independently of reversible flags for the selected set', async () => {
  const fetcher = server([photo('a'), photo('b')]); render(<App />); await screen.findByText('a.CR2');
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  const rating = screen.getByRole('combobox', { name: 'Set rating' });
  expect(rating).toHaveValue('');
  fireEvent.change(rating, { target: { value: '4' } });
  await waitFor(() => expect(within(card('b')).getByText('4 stars')).toBeVisible());
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  await waitFor(() => expect(within(card('b')).getByText('Rejected')).toBeVisible());
  expect(screen.getByText('Reject never deletes photographs')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear flag' }));
  await waitFor(() => expect(within(card('b')).queryByText('Rejected')).not.toBeInTheDocument());
  expect(within(card('a')).getByText('4 stars')).toBeVisible();
  fireEvent.change(rating, { target: { value: '0' } });
  await waitFor(() => expect(within(card('a')).queryByText('4 stars')).not.toBeInTheDocument());
  expect(patches(fetcher).map(([, init]) => JSON.parse(init!.body as string))).toEqual([{ rating: 4 }, { rating: 4 }, { flag: 'rejected' }, { flag: 'rejected' }, { flag: 'unflagged' }, { flag: 'unflagged' }, { rating: 0 }, { rating: 0 }]);
});

it('picks an explicit Catalog selection with a metadata-only PATCH and durable badge', async () => {
  const fetcher = server([photo('a'), photo('b')]);
  const mounted = render(<App />); await screen.findByText('a.CR2');
  const pick = screen.getByRole('button', { name: 'Pick' });
  expect(pick).toBeDisabled();
  fireEvent.click(card('a'));
  const thumbnail = card('a').querySelector('img')!.src;
  const requests = fetcher.mock.calls.length;
  fireEvent.click(pick);
  await waitFor(() => expect(within(card('a')).getByText('Picked')).toBeVisible());
  expect(patches(fetcher)).toEqual([['/api/images/a/review', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Record-Token': 'a' }, body: '{"flag":"picked"}' }]]);
  expect(fetcher.mock.calls.length).toBe(requests + 1);
  expect(card('a').querySelector('img')!.src).toBe(thumbnail);
  expect(card('a')).toHaveAttribute('aria-pressed', 'true');
  mounted.unmount(); render(<App />);
  await waitFor(() => expect(within(card('a')).getByText('Picked')).toBeVisible());
});
