// Mocked HTTP/catalog fixtures; browser acceptance tests exercise real imports separately.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import './test/dialog';
import { defaults, type ImageRecord, type Preview } from './types';
import { LIBRARY_STORAGE_KEY } from './library-state';

const photo = (id: string, patch: Partial<ImageRecord> = {}): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 100, is_raw: true, created_at: '2026-01-01T00:00:00Z', adjustments: defaults(), ...patch });
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
function server(images: ImageRecord[]) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/health') return new Response(JSON.stringify({ status: 'ok', raw_supported: true }));
    if (url === '/api/images') return new Response(JSON.stringify(images));
    if (/^\/api\/images\/[^/]+$/.test(url)) return new Response(JSON.stringify(images.find(image => image.id === url.split('/')[3])));
    if (url.endsWith('/preview')) return new Response(JSON.stringify(preview));
    if (url.endsWith('/adjustments')) {
      const image = images.find(image => image.id === url.split('/')[3])!;
      return new Response(JSON.stringify({ ...image, adjustments: JSON.parse(init!.body as string).adjustments }));
    }
    throw Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
const library = () => screen.getByRole('region', { name: 'Photo library' });
const grid = () => library().querySelector('.library-grid')!;
const filenames = () => Array.from(grid().querySelectorAll('.library-filename')).map(node => node.textContent);
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search filenames' }), { target: { value } });
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library' }));
});
afterEach(() => { sessionStorage.clear(); });

it.each(['hdr', 'focus', 'noise'])('keeps query controls usable during a resumed %s stack without preview requests', async kind => {
  sessionStorage.setItem(`raw-studio.${kind}-job`, 'job');
  const fetcher = server([photo('a'), photo('b')]); const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((url, init) => url.includes(`/${kind}/jobs/`) ? Promise.resolve(new Response(JSON.stringify({ id: 'job', status: url.endsWith('/cancel') ? 'cancelled' : 'running', stage: 'Merging', progress: 0.4 }))) : original(url, init));
  const user = userEvent.setup(); render(<App />);
  await screen.findByRole('dialog');
  await user.click(screen.getByRole('button', { name: 'Hide progress' }));
  await screen.findByText('a.CR2');
  await user.type(screen.getByRole('searchbox', { name: 'Search filenames' }), 'a.CR2');
  await user.keyboard('{ArrowLeft}{ArrowRight}{Home}{End}');
  expect(filenames()).toEqual(['a.CR2']);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'filename');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Sort direction' }), 'asc');
  await user.click(screen.getByRole('checkbox', { name: 'Originals' }));
  await user.click(screen.getByRole('checkbox', { name: 'Edited only' }));
  expect(filenames()).toEqual([]);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/preview'))).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Stack progress' }));
  const cancel = { hdr: 'Cancel HDR merge', focus: 'Cancel focus stack', noise: 'Cancel noise stack' }[kind]!;
  await user.click(screen.getByRole('button', { name: cancel }));
  await screen.findByText(/cancelled. Originals are unchanged/);
  expect(fetcher.mock.calls.some(([url]) => url === `/api/${kind}/jobs/job/cancel`)).toBe(true);
});

it('distinguishes an empty catalog from filtered results and offers the existing import action', async () => {
  server([]); render(<App />);
  expect(await screen.findByText(/No photographs yet.*working copies/)).toBeVisible();
  expect(screen.queryByText('No photographs match your search and filters.')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 1 of 1 · 0 of 0 photographs');
});

it('excludes pending/failed edits, then adds a photograph only after the retry is saved', async () => {
  const image = photo('a'); const fetcher = server([image]); const original = fetcher.getMockImplementation()!;
  let respond: ((response: Response) => void) | undefined;
  fetcher.mockImplementation((url, init) => url.endsWith('/adjustments') ? new Promise(resolve => { respond = resolve; }) : original(url, init));
  const user = userEvent.setup(); render(<App />); await screen.findByText('a.CR2');
  await user.click(screen.getByRole('checkbox', { name: 'Edited only' }));
  expect(filenames()).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(filenames()).toEqual([]);
  await waitFor(() => expect(respond).toBeDefined());
  expect(filenames()).toEqual([]);
  await act(async () => respond!(new Response(JSON.stringify({ detail: 'Disk full' }), { status: 500 })));
  expect(await screen.findByRole('alert')).toHaveTextContent('Disk full');
  expect(filenames()).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
  respond = undefined;
  await user.click(screen.getByRole('button', { name: 'Retry save' }));
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await waitFor(() => expect(respond).toBeDefined());
  expect(filenames()).toEqual([]);
  await act(async () => respond!(new Response(JSON.stringify({ ...image, adjustments: { ...defaults(), exposure: 2 } }))));
  expect(filenames()).toEqual(['a.CR2']);
  expect(within(library()).getByRole('status')).toHaveTextContent('1 of 1 photographs');
});

it('removes a reset photograph only after save and clamps the now-shorter filtered page', async () => {
  const images = Array.from({ length: 100 }, (_, i) => photo(`photo-${i}`, { adjustments: { ...defaults(), exposure: i < 49 ? 1 : 0 } }));
  const fetcher = server(images); const original = fetcher.getMockImplementation()!;
  let respond: ((response: Response) => void) | undefined;
  fetcher.mockImplementation((url, init) => url.endsWith('/adjustments') ? new Promise(resolve => { respond = resolve; }) : original(url, init));
  const user = userEvent.setup(); render(<App />); await screen.findByText('photo-0.CR2');
  await user.click(screen.getByRole('checkbox', { name: 'Edited only' }));
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.scroll(grid(), { target: { scrollTop: 100 } });
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  await user.click(screen.getByRole('button', { name: 'Reset edits' }));
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 2 of 2 · 49 of 100 photographs');
  await waitFor(() => expect(respond).toBeDefined());
  await act(async () => respond!(new Response(JSON.stringify({ ...images[0], adjustments: defaults() }))));
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 1 of 1 · 48 of 100 photographs');
  expect(filenames()).not.toContain('photo-0.CR2');
  expect(grid().scrollTop).toBe(0);
  expect(JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY)!)).toMatchObject({ page: 0, scroll: 0, editedOnly: true });
});

it('restores query controls and clamps reload page against filtered count, retaining valid navigation and scroll', async () => {
  const images = Array.from({ length: 101 }, (_, i) => photo(`photo-${i}`, { filename: `Trip-${String(i).padStart(3, '0')}.CR2`, kind: i < 55 ? 'hdr' : 'original', adjustments: { ...defaults(i < 55 ? 'hdr' : 'original'), exposure: 1 } }));
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library', query: 'Trip', sort: 'filename', direction: 'asc', kinds: ['hdr'], editedOnly: true, page: 2, scroll: 125, size: 'large', browseId: 'photo-54', developId: 'photo-0' }));
  server(images); const user = userEvent.setup(); const mounted = render(<App />);
  await waitFor(() => expect(within(library()).getByRole('status')).toHaveTextContent('Page 2 of 2 · 55 of 101 photographs'));
  expect(filenames()).toHaveLength(7);
  expect(filenames()[0]).toBe('Trip-048.CR2');
  expect(grid().scrollTop).toBe(0);
  expect(JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY)!)).toMatchObject({ page: 1, scroll: 0 });
  expect(screen.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue('Trip');
  expect(screen.getByRole('checkbox', { name: 'HDR' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Edited only' })).toBeChecked();
  fireEvent.scroll(grid(), { target: { scrollTop: 80 } });
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(grid().scrollTop).toBe(80);
  expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('filename');
  expect(screen.getByRole('combobox', { name: 'Sort direction' })).toHaveValue('asc');
  expect(screen.getByRole('combobox', { name: 'Thumbnail size' })).toHaveValue('large');
  mounted.unmount(); render(<App />);
  await screen.findByText('Trip-048.CR2');
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 2 of 2 · 55 of 101 photographs');
  expect(grid().scrollTop).toBe(80);
  expect(screen.getByRole('button', { name: /Trip-054.CR2/ })).toHaveAttribute('aria-pressed', 'true');
});

it('disables opening a filtered-out browse selection without replacing the Develop session', async () => {
  const fetcher = server([photo('a'), photo('b')]);
  const user = userEvent.setup(); render(<App />);
  await screen.findByText('a.CR2');
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '1.5' } });
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeEnabled();
  search('a.CR2');
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeDisabled();
  expect(JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY)!)).toMatchObject({ browseId: 'b', developId: 'a' });
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/images/b/preview')).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1.5');
  expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue('a.CR2');
  search('');
  expect(screen.getByRole('button', { name: /b.CR2/ })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: /b.CR2/ }));
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeEnabled();
});

it('combines type choices with OR and edited/search with AND and resets paging', async () => {
  const images = Array.from({ length: 49 }, (_, i) => photo(`original-${i}`));
  images.push(photo('hdr-default', { kind: 'hdr', adjustments: defaults('hdr') }), photo('hdr-edited', { kind: 'hdr', adjustments: { ...defaults('hdr'), exposure: 1 } }), photo('focus', { kind: 'focus' }), photo('noise-edited', { kind: 'noise', adjustments: { ...defaults(), exposure: 1 } }));
  server(images); const user = userEvent.setup(); render(<App />);
  await screen.findByText('original-0.CR2');
  expect(screen.getByText(/selected types match any/i)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.scroll(grid(), { target: { scrollTop: 150 } });
  await user.click(screen.getByRole('checkbox', { name: 'Originals' }));
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 1 of 2 · 49 of 53 photographs');
  expect(grid().scrollTop).toBe(0);
  await user.click(screen.getByRole('checkbox', { name: 'Originals' }));
  await user.click(screen.getByRole('checkbox', { name: 'HDR' }));
  expect(filenames()).toEqual(['hdr-default.CR2', 'hdr-edited.CR2']);
  await user.click(screen.getByRole('checkbox', { name: 'Noise' }));
  expect(filenames()).toEqual(['hdr-default.CR2', 'hdr-edited.CR2', 'noise-edited.CR2']);
  fireEvent.scroll(grid(), { target: { scrollTop: 75 } });
  await user.click(screen.getByRole('checkbox', { name: 'Edited only' }));
  expect(grid().scrollTop).toBe(0);
  expect(filenames()).toEqual(['hdr-edited.CR2', 'noise-edited.CR2']);
  search('noise');
  expect(filenames()).toEqual(['noise-edited.CR2']);
  await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  for (const checkbox of within(library()).getAllByRole('checkbox')) expect(checkbox).not.toBeChecked();
  expect(within(library()).getByRole('status')).toHaveTextContent('53 of 53 photographs');
  await user.click(screen.getByRole('checkbox', { name: 'Focus' }));
  expect(filenames()).toEqual(['focus.CR2']);
});

it('sorts the full result set and resets page/scroll while clear retains sort and thumbnail size', async () => {
  const images = Array.from({ length: 55 }, (_, i) => photo(`photo-${i}`, { filename: `${String(i).padStart(2, '0')}.CR2`, created_at: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`, captured_at: `2026-01-01T00:00:${String(54 - i).padStart(2, '0')}Z` }));
  server(images); const user = userEvent.setup(); render(<App />);
  await screen.findByText('54.CR2');
  expect(filenames()[0]).toBe('54.CR2');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Thumbnail size' }), 'large');
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.scroll(grid(), { target: { scrollTop: 100 } });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'capture');
  expect(filenames()[0]).toBe('00.CR2');
  expect(grid().scrollTop).toBe(0);
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 1 of 2');
  expect(screen.getByText(/camera timezone/i)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.scroll(grid(), { target: { scrollTop: 100 } });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Sort direction' }), 'asc');
  expect(filenames()[0]).toBe('54.CR2');
  expect(grid().scrollTop).toBe(0);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'filename');
  expect(filenames()[0]).toBe('00.CR2');
  search('10');
  await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  expect(filenames()[0]).toBe('00.CR2');
  expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('filename');
  expect(screen.getByRole('combobox', { name: 'Sort direction' })).toHaveValue('asc');
  expect(screen.getByRole('combobox', { name: 'Thumbnail size' })).toHaveValue('large');
});

it('searches the full catalog before paging and resets page/scroll with honest counts and empty/reset', async () => {
  const images = Array.from({ length: 101 }, (_, i) => photo(`photo-${i}`, { filename: `${i >= 46 ? 'Trip [A]+' : 'other'}-${i}.CR2` }));
  server(images); const user = userEvent.setup(); render(<App />);
  await screen.findByText('other-0.CR2');
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.scroll(grid(), { target: { scrollTop: 200 } });
  search('  trip [a]+  ');
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 1 of 2 · 55 of 101 photographs');
  expect(within(library()).getAllByRole('status')).toHaveLength(1);
  expect(within(library()).getByRole('heading')).toHaveTextContent('101 photographs');
  expect(grid().querySelectorAll('img')).toHaveLength(48);
  expect(filenames()[0]).toBe('Trip [A]+-46.CR2');
  expect(grid().scrollTop).toBe(0);
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(grid().querySelectorAll('img')).toHaveLength(7);
  search('nothing matches');
  expect(screen.getByText('No photographs match your search and filters.')).toBeVisible();
  expect(screen.queryByText(/No photographs yet/)).not.toBeInTheDocument();
  expect(within(library()).getByRole('status')).toHaveTextContent('Page 1 of 1 · 0 of 101 photographs');
  expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  expect(screen.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue('');
  expect(within(library()).getByRole('status')).toHaveTextContent('101 of 101 photographs');
});
