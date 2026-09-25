import { removalResponse } from './test/trash';
// Synthetic records and mocked HTTP; production-browser/source-byte checks live in e2e.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import App from './App';
import { Editor } from './editor';
import './test/dialog';
import { defaults, type ImageRecord } from './types';
import { LIBRARY_STORAGE_KEY } from './library-state';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.jpg`, width: 100, height: 100, is_raw: false, created_at: id === 'a' ? '2026-01-01T00:00:00Z' : '2026-02-01T00:00:00Z', adjustments: defaults() });
const preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
function server(initial: ImageRecord[] = [photo('a')]) {
  const images = [...initial];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/health') return new Response(JSON.stringify({ status: 'ok', raw_supported: true }));
    if (url === '/api/folders') return new Response(JSON.stringify([]));
    if (url === '/api/images' && init?.method === 'POST') {
      const file = (init.body as FormData).get('file') as File;
      if (file.name === 'broken.jpg') return new Response(JSON.stringify({ detail: 'Damaged image data' }), { status: 422 });
      const image = photo(file.name.replace('.jpg', '')); images.push(image); return new Response(JSON.stringify(image), { status: 201 });
    }
    if (url === '/api/images') return new Response(JSON.stringify(images));
    if (url.endsWith('/remove')) { const index = images.findIndex(image => image.id === url.split('/')[3].split('?')[0]); images.splice(index, 1); return removalResponse(url, init); }
    if (url.endsWith('/preview')) return new Response(JSON.stringify(preview));
    if (url.endsWith('/adjustments')) return new Response(JSON.stringify({ ...images.find(image => image.id === url.split('/')[3]), adjustments: JSON.parse(init!.body as string).adjustments }));
    if (/^\/api\/images\/[^/]+$/.test(url)) return new Response(JSON.stringify(images.find(image => image.id === url.split('/')[3])));
    throw Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetcher); return fetcher;
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const upload = (...names: string[]) => fireEvent.change(screen.getByLabelText('Import photographs'), { target: { files: names.map(name => new File(['synthetic'], name, { type: 'image/jpeg' })) } });
const card = (name: string) => within(screen.getByRole('region', { name: 'Photo library' })).getByRole('button', { name: new RegExp(name) });
const result = () => within(screen.getByRole('region', { name: 'Import results' }));
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library' }));
});
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

it('reports mixed import outcomes without clearing filters or replacing Develop and explicitly reveals surviving additions', async () => {
  const fetcher = server(); render(<App />); await screen.findByText('a.jpg');
  click('Develop'); await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '1.5' } });
  click('Library');
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search filenames' }), { target: { value: 'a.jpg' } });
  upload('b.jpg', 'broken.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  expect(result().getByRole('status')).toHaveTextContent('1 added · 1 failed');
  expect(result().getByText(/broken.jpg.*Damaged image data/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
  expect(screen.getByRole('searchbox')).toHaveValue('a.jpg');
  expect(screen.queryByRole('button', { name: /IMAGE b.jpg/ })).not.toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/images/b/preview')).toHaveLength(0);
  click('Show imported photos');
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'true');
  expect(JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY)!)).toMatchObject({ sort: 'import', direction: 'desc', page: 0, scroll: 0 });
  click('Develop'); expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1.5');
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.jpg');
});

it('reveals a surviving retained import on its actual query page after newer folder additions', async () => {
  let editor!: Editor; const load = Editor.prototype.load;
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor) { editor = this; return load.call(this); });
  const fetcher = server(); const original = fetcher.getMockImplementation()!;
  render(<App />); await screen.findByText('a.jpg'); upload('b.jpg', 'c.jpg');
  await screen.findByRole('region', { name: 'Import results' }); click('Hide import results');
  // Folder additions refresh the Catalog without replacing the retained file-import result.
  const newer = Array.from({ length: 55 }, (_, i) => ({ ...photo(`folder-${i}`), created_at: '2026-03-01T00:00:00Z' }));
  fetcher.mockImplementation((url, init) => url === '/api/images' && init?.method === 'GET'
    ? Promise.resolve(new Response(JSON.stringify([photo('a'), photo('c'), ...newer]))) : original(url, init));
  await act(async () => { await editor.load(); });
  click('Import results'); click('Show imported photos');
  expect(screen.getByText('Page 2 of 2 · 57 of 57 photographs')).toBeVisible();
  expect(card('c.jpg')).toHaveAttribute('aria-pressed', 'true');
  expect(Array.from(document.querySelectorAll('.library-card'), element => element.getAttribute('title')))
    .toEqual([...newer.slice(48).map(image => image.filename), 'c.jpg', 'a.jpg']);
  expect(JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY)!)).toMatchObject({ browseId: 'c', sort: 'import', direction: 'desc', page: 1 });
});

it('restores focus when hiding or reopening import results and focuses the explicitly revealed card', async () => {
  server(); render(<App />); await screen.findByText('a.jpg'); upload('b.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  const grid = document.querySelector('.library-grid')!;
  fireEvent.scroll(grid, { target: { scrollTop: 80 } });
  const hide = result().getByRole('button', { name: 'Hide import results' }); hide.focus();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus'); click('Hide import results');
  expect(screen.getByRole('button', { name: 'Import results' })).toHaveFocus();
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  expect(grid.scrollTop).toBe(80);
  click('Import results');
  expect(screen.getByRole('region', { name: 'Import results' })).toHaveFocus();
  const show = result().getByRole('button', { name: 'Show imported photos' }); show.focus(); click('Show imported photos');
  expect(card('b.jpg')).toHaveFocus();
  expect(screen.queryByRole('region', { name: 'Import results' })).not.toBeInTheDocument();
});

it('restores focus when hiding and reopening retained removal results without scrolling the grid', async () => {
  server([photo('a'), photo('b')]); render(<App />); await screen.findByText('a.jpg');
  fireEvent.click(card('b.jpg')); click('Remove selected'); click('Remove from library');
  const panel = await screen.findByRole('region', { name: 'Removal results' });
  const grid = document.querySelector('.library-grid')!;
  fireEvent.scroll(grid, { target: { scrollTop: 80 } });
  within(panel).getByRole('button', { name: 'Hide removal results' }).focus();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus'); click('Hide removal results');
  expect(screen.getByRole('button', { name: 'Removal results' })).toHaveFocus();
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  expect(grid.scrollTop).toBe(80);
  click('Removal results'); expect(screen.getByRole('region', { name: 'Removal results' })).toHaveFocus();
});

it('does not overwrite an explicit Select all during a first multi-file import', async () => {
  const fetcher = server([]); const original = fetcher.getMockImplementation()!;
  let finish!: () => void; let sent = 0;
  fetcher.mockImplementation((url, init) => url === '/api/images' && init?.method === 'POST' && ++sent === 2 ? new Promise(resolve => { finish = () => { void original(url, init).then(resolve); }; }) : original(url, init));
  render(<App />); await screen.findByText(/No photographs yet/); upload('b.jpg', 'c.jpg');
  await waitFor(() => expect(finish).toBeDefined()); click('Select all results');
  await act(async () => finish()); await screen.findByRole('region', { name: 'Import results' });
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'true');
  expect(card('c.jpg')).toHaveAttribute('aria-pressed', 'false');
});

it('preserves deliberate grid scrolling while the first import is pending', async () => {
  const fetcher = server([]); const original = fetcher.getMockImplementation()!;
  let finish!: () => void;
  fetcher.mockImplementation((url, init) => url === '/api/images' && init?.method === 'POST' ? new Promise(resolve => { finish = () => { void original(url, init).then(resolve); }; }) : original(url, init));
  render(<App />); await screen.findByText(/No photographs yet/); upload('b.jpg');
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.scroll(document.querySelector('.library-grid')!, { target: { scrollTop: 80 } });
  await act(async () => finish()); await screen.findByRole('region', { name: 'Import results' });
  expect(document.querySelector('.library-grid')!.scrollTop).toBe(80);
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'false');
});

it('routes known Develop file failures to file recovery instead of a Reconnect banner', async () => {
  server(); render(<App />); await screen.findByText('a.jpg'); click('Develop');
  await screen.findByTestId('photo-preview'); upload('broken.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  expect(result().getByText(/broken.jpg.*Damaged image data/)).toBeVisible();
  expect(result().getByRole('button', { name: 'Choose another file' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
});

it('places compact import feedback before the workspace with an immediate reveal and disclosed secondary options', async () => {
  server([]); render(<App />); await screen.findByText(/No photographs yet/); upload('b.jpg');
  const panel = await screen.findByRole('region', { name: 'Import results' });
  expect(screen.getByRole('banner')).toContainElement(panel);
  expect(result().getByRole('button', { name: 'Show imported photos' })).toBeVisible();
  const details = panel.querySelector('details')!;
  expect(details).not.toHaveAttribute('open');
  expect(details).toContainElement(panel.querySelector('#import-reveal-help'));
  expect(within(details).getByRole('button', { name: 'Import more', hidden: true })).toBeInTheDocument();
});

it('keeps successful Develop import feedback collapsed and reopenable without covering the filmstrip', async () => {
  server(); render(<App />); await screen.findByText('a.jpg'); click('Develop');
  await screen.findByTestId('photo-preview'); upload('b.jpg');
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.jpg'));
  expect(screen.queryByRole('region', { name: 'Import results' })).not.toBeInTheDocument();
  click('Import results');
  expect(result().getByRole('status')).toHaveTextContent('1 added · 0 failed');
  expect(result().getByText(/b.jpg: added/)).toBeInTheDocument();
});

it('automatically selects a first empty-Catalog import but not a repeated import', async () => {
  server([]); render(<App />); await screen.findByText(/No photographs yet/);
  upload('b.jpg'); await screen.findByRole('region', { name: 'Import results' });
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'true');
  upload('c.jpg'); await waitFor(() => expect(result().getByText(/c.jpg/)).toBeInTheDocument());
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'true');
  expect(card('c.jpg')).toHaveAttribute('aria-pressed', 'false');
});

it('does not auto-reveal when the user navigates away and back during the first import', async () => {
  const fetcher = server([]); const original = fetcher.getMockImplementation()!;
  let finish!: () => void;
  fetcher.mockImplementation((url, init) => url === '/api/images' && init?.method === 'POST' ? new Promise(resolve => { finish = () => { void original(url, init).then(resolve); }; }) : original(url, init));
  render(<App />); await screen.findByText(/No photographs yet/); upload('b.jpg');
  await waitFor(() => expect(finish).toBeDefined());
  click('Develop'); click('Library');
  await act(async () => finish());
  await screen.findByRole('region', { name: 'Import results' });
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'false');
  expect(result().getByRole('button', { name: 'Show imported photos' })).toBeEnabled();
});

it('confirms only the frozen Catalog selection with safe Cancel and removes it without changing unrelated Develop', async () => {
  const fetcher = server([photo('a'), photo('b'), photo('c')]); render(<App />); await screen.findByText('a.jpg');
  fireEvent.click(card('b.jpg')); fireEvent.click(card('c.jpg'), { ctrlKey: true });
  click('Remove selected');
  const dialog = within(screen.getByRole('dialog', { name: 'Remove from library?' }));
  expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(dialog.getByText('b.jpg')).toBeVisible(); expect(dialog.getByText('c.jpg')).toBeVisible();
  expect(dialog.queryByText('a.jpg')).not.toBeInTheDocument();
  expect(dialog.getByText(/Original files.*untouched/)).toBeVisible();
  expect(dialog.getByText(/No automatic expiry/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/remove'))).toHaveLength(0);
  click('Remove selected'); click('Remove from library');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const deleted = fetcher.mock.calls.filter(([url]) => url.endsWith('/remove')).map(([url]) => url.split('/')[3].split('?')[0]);
  expect(deleted).toEqual(['b', 'c']); expect(card('a.jpg')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Removal results' })).toHaveTextContent('2 removed · 0 failed');
  click('Develop'); await screen.findByTestId('photo-preview');
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.jpg');
});

it('rejects a changed source generation without substituting current records into a frozen confirmation', async () => {
  let editor!: Editor; const load = Editor.prototype.load;
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor) { editor = this; return load.call(this); });
  const linked = { ...photo('b'), source: { kind: 'linked' as const, folder_id: 'disk', relative_path: 'b.jpg', generation: 'one' } };
  const fetcher = server([photo('a'), linked]); render(<App />); await screen.findByText('b.jpg');
  fireEvent.click(card('b.jpg')); click('Remove selected');
  linked.source.generation = 'two'; await act(async () => { await editor.load(); });
  expect(screen.getByRole('dialog')).toHaveTextContent('The selection or source changed');
  expect(screen.getByRole('button', { name: 'Remove from library' })).toBeDisabled();
  click('Remove from library'); click('Cancel');
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/remove'))).toHaveLength(0);
});

it('shows only one results panel through import reopen, removal, and reopen without losing errors', async () => {
  const fetcher = server(); const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((url, init) => url.endsWith('/remove')
    ? Promise.resolve(new Response(JSON.stringify({ detail: 'Source is busy' }), { status: 409 })) : original(url, init));
  render(<App />); await screen.findByText('a.jpg'); upload('b.jpg', 'broken.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  click('Hide import results'); click('Import results');
  fireEvent.click(card('b.jpg')); click('Remove selected'); click('Remove from library');
  expect(await screen.findByRole('region', { name: 'Removal results' })).toHaveTextContent('b.jpg: Source is busy');
  expect(screen.queryByRole('region', { name: 'Import results' })).not.toBeInTheDocument();
  click('Import results');
  expect(screen.queryByRole('region', { name: 'Removal results' })).not.toBeInTheDocument();
  expect(result().getByText(/broken.jpg.*Damaged image data/)).toBeVisible();
  click('Removal results');
  expect(screen.queryByRole('region', { name: 'Import results' })).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Removal results' })).toHaveTextContent('b.jpg: Source is busy');
  click('Hide removal results'); click('Removal results');
  expect(screen.getByRole('region', { name: 'Removal results' })).toHaveTextContent('b.jpg: Source is busy');
  upload('c.jpg'); await screen.findByRole('region', { name: 'Import results' });
  expect(screen.queryByRole('region', { name: 'Removal results' })).not.toBeInTheDocument();
  click('Removal results');
  expect(screen.getByRole('region', { name: 'Removal results' })).toHaveTextContent('b.jpg: Source is busy');
});

it('retains failed removals and serializes repeated confirmation clicks', async () => {
  const fetcher = server([photo('a'), photo('b'), photo('c')]); const original = fetcher.getMockImplementation()!;
  let finish!: () => void;
  fetcher.mockImplementation((url, init) => url.endsWith('/remove') && url.includes('/b/remove') ? new Promise(resolve => { finish = () => { void original(url, init).then(resolve); }; })
    : url.endsWith('/remove') && url.includes('/c/remove') ? Promise.resolve(new Response(JSON.stringify({ detail: 'Source is busy' }), { status: 409 })) : original(url, init));
  render(<App />); await screen.findByText('a.jpg'); fireEvent.click(card('b.jpg')); fireEvent.click(card('c.jpg'), { ctrlKey: true });
  click('Remove selected'); click('Remove from library'); click('Remove from library');
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await act(async () => finish());
  const results = await screen.findByRole('region', { name: 'Removal results' });
  expect(results).toHaveTextContent('1 removed · 1 failed'); expect(results).toHaveTextContent('c.jpg: Source is busy');
  expect(card('c.jpg')).toHaveAttribute('aria-pressed', 'true'); expect(card('a.jpg')).toBeVisible();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/remove'))).toHaveLength(2);
});

it('disables Catalog removal when more than 200 photographs are selected', async () => {
  const fetcher = server(Array.from({ length: 201 }, (_, i) => photo(`p-${i}`))); render(<App />); await screen.findByText('p-0.jpg');
  click('Select all results'); expect(screen.getByRole('button', { name: 'Remove selected' })).toBeDisabled();
  click('Remove selected'); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/remove'))).toHaveLength(0);
});

it('opens the same removal confirmation only for an unmodified nonrepeating Delete on a focused card', async () => {
  server([photo('a'), photo('b')]); render(<App />); await screen.findByText('a.jpg');
  const target = card('b.jpg'); fireEvent.click(target); target.focus();
  for (const options of [{ repeat: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }]) fireEvent.keyDown(target, { key: 'Delete', ...options });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Delete' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.keyDown(target, { key: 'Delete' });
  expect(screen.getByRole('dialog', { name: 'Remove from library?' })).toBeVisible();
  click('Cancel'); expect(target).toHaveFocus();
});

it('keeps folder browsing on import and gives an explicit Catalog destination', async () => {
  server(); render(<App />); await screen.findByText('a.jpg'); click('Browse folders');
  upload('b.jpg'); await screen.findByRole('region', { name: 'Import results' });
  expect(screen.getByRole('button', { name: 'Browse folders' })).toHaveAttribute('aria-pressed', 'true');
  click('Show imported photos');
  expect(screen.getByRole('button', { name: 'Catalog' })).toHaveAttribute('aria-pressed', 'true');
  expect(card('b.jpg')).toHaveAttribute('aria-pressed', 'true');
});
