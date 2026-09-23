import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Profiler } from 'react';
import App from './App';
import { FolderBrowser } from './FolderBrowser';
import { Editor } from './editor';
import './test/dialog';
import { defaults, type FolderRoot, type FolderEntry, type ImageRecord } from './types';

// Navigation persistence is intentional within a session, not between tests.
// Use the same isolated storage regardless of Node's native Web Storage support.
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  });
});

const root: FolderRoot = { id: 'disk', name: 'Photos', path: '/Volumes/Drive/Photos', status: 'online' };
const image = (name: string): FolderEntry => ({ name, relative_path: name, kind: 'image', image_id: name });
const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults() });
const preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
function server(roots: FolderRoot[] = [], entries: FolderEntry[] = []) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    let value: unknown;
    if (url === '/api/health') value = { status: 'ok', raw_supported: true };
    else if (url === '/api/images') value = [];
    else if (url === '/api/folder-browser/places') value = { places: [] };
    else if (url === '/api/folders') value = init?.method === 'POST' ? root : roots;
    else if (url.startsWith('/api/folders/disk/entries')) value = { folder: root, directory: '', entries, total: entries.length, truncated: false };
    else if (url.endsWith('/preview')) value = preview;
    else throw new Error(`Unexpected request ${url}`);
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
it('chooses a disk folder from Home without a pasted path or registration while browsing', async () => {
  const fetchMock = server([], [image('coast.CR2')]); const original = fetchMock.getMockImplementation()!;
  const home = { id: 'home', name: 'Home', path: '/home/user' };
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/folder-browser/places') return new Response(JSON.stringify({ places: [home, { id: 'drives', name: 'Drives', path: '/Volumes' }] }));
    if (url === '/api/folder-browser/entries') {
      const { directory } = JSON.parse(init!.body as string);
      return new Response(JSON.stringify({ place: home, directory, entries: directory ? [] : [{ name: 'Pictures', directory: 'Pictures' }], total: directory ? 0 : 1, truncated: false, skipped_unsupported_names: 0 }));
    }
    if (url === '/api/folder-browser/register') return new Response(JSON.stringify(root));
    return original(url, init);
  });
  render(<App />); await browse();
  fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
  const dialog = screen.getByRole('dialog', { name: 'Choose disk folder' });
  expect(dialog).toHaveTextContent('computer running the local service');
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Open folder Pictures' }));
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Use this folder' })).toBeEnabled());
  expect(within(dialog).getByRole('button', { name: 'Parent folder' })).toBeEnabled();
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/register'))).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Use this folder' }));
  await screen.findByRole('button', { name: 'coast.CR2' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls).toContainEqual(['/api/folder-browser/register', expect.objectContaining({ body: JSON.stringify({ place_id: 'home', directory: 'Pictures' }) })]);
});

it('selects ordered folder photos with modifiers and keyboard, preserving other pages but clearing on directory change', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (!url.includes('/entries?')) return original(url, init);
    const offset = Number(new URL(url, 'http://local').searchParams.get('offset'));
    return new Response(JSON.stringify({ folder: root, directory: '', total: 50, truncated: false, entries: offset ? [image('next.CR2'), image('last.CR2')] : [image('a.CR2'), { name: 'Sub', relative_path: 'Sub', kind: 'directory', image_id: null }, image('b.CR2'), image('c.CR2')] }));
  });
  render(<App />); await browse();
  fireEvent.click(await screen.findByRole('button', { name: 'a.CR2' }));
  fireEvent.click(screen.getByRole('button', { name: 'c.CR2' }), { shiftKey: true });
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('3 selected');
  expect(screen.getByRole('button', { name: 'Open folder Sub' })).not.toHaveAttribute('aria-pressed');
  fireEvent.keyDown(screen.getByRole('button', { name: 'b.CR2' }), { key: ' ' });
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('2 selected');
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.click(await screen.findByRole('button', { name: 'last.CR2' }), { shiftKey: true, ctrlKey: true });
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('3 selected');
  fireEvent.click(screen.getByRole('button', { name: 'Select page' }));
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('4 selected');
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
  expect(await screen.findByRole('button', { name: 'a.CR2' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('0 selected');
  fireEvent.click(screen.getByRole('button', { name: 'Select page' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open folder Sub' }));
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('0 selected');
});

it('keeps adding across FolderBrowser unmount without activating, then explicitly develops the complete added outing', async () => {
  const fetchMock = server([root], [image('b.CR2'), image('c.CR2')]); const original = fetchMock.getMockImplementation()!;
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/images') return new Response(JSON.stringify([photo('a')]));
    if (url.endsWith('/open')) {
      const { path } = JSON.parse(init!.body as string);
      if (path === 'b.CR2') return new Promise(resolve => { finish = resolve; });
      return new Response(JSON.stringify(photo('c')));
    }
    return original(url, init);
  });
  render(<App />); await screen.findByTestId('photo-preview'); await browse();
  fireEvent.click(await screen.findByRole('button', { name: 'b.CR2' }));
  fireEvent.click(screen.getByRole('button', { name: 'c.CR2' }), { metaKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Add selected' }));
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(screen.getByRole('region', { name: 'Adding folder photographs' })).toHaveTextContent('b.CR2');
  fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
  await act(async () => { finish(new Response(JSON.stringify(photo('b')))); });
  expect(screen.getByRole('region', { name: 'Adding folder photographs' })).toHaveTextContent('2 completed · 0 failed · 0 skipped');
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-pressed', 'true');
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/images')).toHaveLength(1);
  expect(screen.getByRole('button', { name: /b.CR2/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Develop added photos' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.CR2'));
  expect(within(screen.getByTestId('image-list')).getAllByRole('button')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Next photograph' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of c.CR2'));
});

it('caps cross-page folder selection at 200 and discloses the nonrecursive limit', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (!url.includes('/entries?')) return original(url, init);
    const offset = Number(new URL(url, 'http://local').searchParams.get('offset'));
    return new Response(JSON.stringify({ folder: root, directory: '', total: 201, truncated: false, entries: Array.from({ length: Math.min(48, 201 - offset) }, (_, i) => image(`${offset + i}.CR2`)) }));
  });
  render(<App />); await browse();
  for (let page = 0; page < 5; page++) {
    await screen.findByRole('button', { name: `${page * 48}.CR2` });
    fireEvent.click(screen.getByRole('button', { name: 'Select page' }));
    if (page < 4) fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  }
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('200 selected');
  expect(screen.getByText(/At most 200/)).toHaveTextContent('No subfolders are added recursively');
  fireEvent.click(screen.getByRole('button', { name: '200.CR2' }), { ctrlKey: true });
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('200 selected');
  expect(screen.getByRole('button', { name: '200.CR2' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(screen.getByRole('button', { name: '200.CR2' }));
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('1 selected');
});

it('keeps unrelated page preview URLs unchanged after additions and offers an honest preview fallback', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (url.endsWith('/open')) return new Response(JSON.stringify(photo('added')));
    if (!url.includes('/entries?')) return original(url, init);
    const offset = Number(new URL(url, 'http://local').searchParams.get('offset'));
    return new Response(JSON.stringify({ folder: root, directory: '', total: 49, truncated: false, entries: [image(offset ? 'last.CR2' : 'first.CR2')] }));
  });
  render(<App />); await browse(); await screen.findByRole('button', { name: 'first.CR2' });
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  const last = await screen.findByRole('button', { name: 'last.CR2' });
  const oldURL = last.querySelector('img')!.getAttribute('src');
  fireEvent.error(last.querySelector('img')!);
  expect(last).toHaveTextContent('Preview unavailable · add photo to generate one');
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
  fireEvent.click(await screen.findByRole('button', { name: 'first.CR2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add selected' }));
  await waitFor(() => expect(screen.getByRole('region', { name: 'Adding folder photographs' })).toHaveTextContent('Adding complete'));
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  const refreshed = await screen.findByRole('button', { name: 'last.CR2' });
  expect(refreshed.querySelector('img')).toHaveAttribute('src', oldURL);
});

it.each(['mount', 'source refresh', 'rescan'])('retains a thumbnail error delivered at %s commit before passive effects, including after an unrelated source revision', async phase => {
  server([root], [image('failed.CR2'), image('added.CR2')]);
  let armed = phase === 'mount';
  let failedURL: string | null = null;
  const sourceRevisions: Record<string, number> = {};
  const tree = (sourceRevisions: Readonly<Record<string, number>>) => <Profiler id="folder-preview" onRender={() => {
    const thumbnail = document.querySelector<HTMLImageElement>('.folder-browser [aria-label="failed.CR2"] img');
    if (armed && thumbnail && failedURL === null) {
      failedURL = thumbnail.getAttribute('src');
      // Native commit callback: dispatch before React flushes passive effects.
      // Unlike fireEvent after findByRole, this does not depend on scheduler timing.
      thumbnail.dispatchEvent(new Event('error'));
    }
  }}><FolderBrowser view={{ mode: 'folders', rootId: root.id, directory: '', offset: 0 }} onViewChange={() => {}} busy={false} onOpen={() => {}} onAdd={() => {}} sourceRevisions={sourceRevisions} /></Profiler>;
  const mounted = render(tree(sourceRevisions));
  await screen.findByRole('button', { name: 'failed.CR2' });
  await act(async () => {});
  if (phase !== 'mount') {
    armed = true;
    if (phase === 'source refresh') {
      sourceRevisions[JSON.stringify([root.id, 'failed.CR2'])] = 1;
      mounted.rerender(tree(sourceRevisions));
    } else fireEvent.click(screen.getByRole('button', { name: 'Rescan folder' }));
    await act(async () => {});
  }
  expect(failedURL).toBe('/api/folders/disk/thumbnail?path=failed.CR2' + (phase === 'source refresh' ? '&added=1' : phase === 'rescan' ? '&rescan=1' : ''));
  const failedCard = screen.getByRole('button', { name: 'failed.CR2' });
  expect(failedCard.querySelector('img')).toBeNull();
  expect(failedCard).toHaveTextContent('Preview unavailable · add photo to generate one');
  mounted.rerender(tree({ ...sourceRevisions, [JSON.stringify([root.id, 'added.CR2'])]: 1 }));
  expect(screen.getByRole('button', { name: 'added.CR2' }).querySelector('img')).toHaveAttribute('src', expect.stringContaining('&added=1'));
  expect(failedCard.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry thumbnail for failed.CR2' }));
  expect(failedCard.querySelector('img')).toHaveAttribute('src', `${failedURL}&retry=1`);
});

it.each(['root', 'directory'])('refreshes only each successful source during multi-add, never retrying unrelated failed previews, and retains revisions across %s navigation', async destination => {
  const otherRoot = { ...root, id: 'other', name: 'Other photos' };
  const entries = ['a.CR2', 'bad.CR2', 'c.CR2', 'untouched.CR2', 'failed.CR2'].map(image);
  const fetchMock = server([root, otherRoot], [...entries, { name: 'Sub', relative_path: 'Sub', kind: 'directory', image_id: null }]); const original = fetchMock.getMockImplementation()!;
  const pending = new Map<string, (response: Response) => void>();
  fetchMock.mockImplementation(async (url, init) => {
    if (url.endsWith('/open')) return new Promise(resolve => { pending.set(JSON.parse(init!.body as string).path, resolve); });
    if (url.startsWith('/api/folders/disk/entries') && new URL(url, 'http://local').searchParams.get('directory') === 'Sub') return new Response(JSON.stringify({ folder: root, directory: 'Sub', entries: entries.map(entry => ({ ...entry, relative_path: `Sub/${entry.name}` })), total: entries.length, truncated: false }));
    if (url.startsWith('/api/folders/other/entries')) return new Response(JSON.stringify({ folder: otherRoot, directory: '', entries, total: entries.length, truncated: false }));
    return original(url, init);
  });
  const card = (name: string) => screen.getByRole('button', { name });
  const url = (name: string) => card(name).querySelector('img')!.getAttribute('src');
  render(<App />); await browse(); await screen.findByRole('button', { name: 'a.CR2' });
  const before = Object.fromEntries(entries.map(entry => [entry.name, url(entry.name)]));
  fireEvent.error(card('failed.CR2').querySelector('img')!);
  fireEvent.error(card('a.CR2').querySelector('img')!);
  fireEvent.click(card('a.CR2'));
  fireEvent.click(card('bad.CR2'), { ctrlKey: true });
  fireEvent.click(card('c.CR2'), { ctrlKey: true });
  fireEvent.click(card('Add selected'));
  await waitFor(() => expect(pending.has('a.CR2')).toBe(true));
  await act(async () => { pending.get('a.CR2')!(new Response(JSON.stringify(photo('a')))); });
  expect(url('a.CR2')).not.toBe(before['a.CR2']);
  const addedA = url('a.CR2');
  for (const name of ['bad.CR2', 'c.CR2', 'untouched.CR2']) expect(url(name)).toBe(before[name]);
  expect(card('failed.CR2').querySelector('img')).toBeNull();
  expect(card('failed.CR2')).toHaveTextContent('Preview unavailable · add photo to generate one');
  await act(async () => { pending.get('bad.CR2')!(new Response(JSON.stringify({ detail: 'Source changed' }), { status: 409 })); });
  expect(url('a.CR2')).toBe(addedA);
  for (const name of ['bad.CR2', 'c.CR2', 'untouched.CR2']) expect(url(name)).toBe(before[name]);
  expect(card('failed.CR2').querySelector('img')).toBeNull();

  fireEvent.click(card(destination === 'root' ? 'Other photos' : 'Open folder Sub'));
  await waitFor(() => expect(url('c.CR2')).toContain(destination === 'root' ? '/other/thumbnail' : 'path=Sub%2Fc.CR2'));
  const otherURLs = Object.fromEntries(entries.map(entry => [entry.name, url(entry.name)]));
  fireEvent.error(card('failed.CR2').querySelector('img')!);
  await act(async () => { pending.get('c.CR2')!(new Response(JSON.stringify(photo('c')))); });
  for (const name of ['a.CR2', 'bad.CR2', 'c.CR2', 'untouched.CR2']) expect(url(name)).toBe(otherURLs[name]);
  expect(card('failed.CR2').querySelector('img')).toBeNull();
  expect(screen.getByRole('region', { name: 'Adding folder photographs' })).toHaveTextContent('2 completed · 1 failed · 0 skipped');

  // Unmount and return: the Editor, not the ephemeral browser, owns revisions.
  fireEvent.click(card('Catalog'));
  fireEvent.click(card('Browse folders'));
  fireEvent.click(await within(screen.getByRole('navigation', { name: 'Registered folders' })).findByRole('button', { name: 'Photos' }));
  await waitFor(() => expect(url('c.CR2')).toContain('/disk/thumbnail'));
  expect(new URL(url('a.CR2')!, 'http://local').searchParams.get('added')).toBe('1');
  expect(new URL(url('c.CR2')!, 'http://local').searchParams.get('added')).toBe('1');
  for (const name of ['bad.CR2', 'untouched.CR2', 'failed.CR2']) expect(new URL(url(name)!, 'http://local').searchParams.has('added')).toBe(false);
});

it('extends keyboard ranges within the current photo page and never selects directory cards', async () => {
  server([root], [image('a.CR2'), { name: 'Sub', relative_path: 'Sub', kind: 'directory', image_id: null }, image('b.CR2'), image('c.CR2')]);
  render(<App />); await browse();
  const first = await screen.findByRole('button', { name: 'a.CR2' });
  first.focus(); fireEvent.click(first);
  fireEvent.keyDown(first, { key: 'ArrowRight', shiftKey: true });
  const second = screen.getByRole('button', { name: 'b.CR2' });
  expect(second).toHaveFocus();
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('2 selected');
  fireEvent.keyDown(second, { key: 'End', ctrlKey: true });
  const last = screen.getByRole('button', { name: 'c.CR2' });
  expect(last).toHaveFocus();
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('2 selected');
  fireEvent.keyDown(last, { key: ' ', shiftKey: true, metaKey: true });
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('3 selected');
  fireEvent.keyDown(last, { key: 'Escape' });
  expect(screen.getByLabelText('Selected folder photographs')).toHaveTextContent('0 selected');
});

it('reports failed and skipped files honestly, finishes the in-flight add on cancellation, and develops only completed photos', async () => {
  const fetchMock = server([root], [image('bad.CR2'), image('good.CR2'), image('skipped.CR2')]); const original = fetchMock.getMockImplementation()!;
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation(async (url, init) => {
    if (!url.endsWith('/open')) return original(url, init);
    const { path } = JSON.parse(init!.body as string);
    if (path === 'bad.CR2') return new Response(JSON.stringify({ detail: 'Source changed. Rescan the folder.' }), { status: 409 });
    return new Promise(resolve => { finish = resolve; });
  });
  render(<App />); await browse(); await screen.findByRole('button', { name: 'good.CR2' });
  fireEvent.click(screen.getByRole('button', { name: 'Select page' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add selected' }));
  await waitFor(() => expect(screen.getByRole('region', { name: 'Adding folder photographs' })).toHaveTextContent('Adding 2 of 3 · good.CR2'));
  fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel adding' }));
  expect(screen.getByText('Stopping after the current photograph finishes.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Cancel adding' })).toBeDisabled();
  await act(async () => { finish(new Response(JSON.stringify(photo('good')))); });
  const report = screen.getByRole('region', { name: 'Adding folder photographs' });
  expect(report).toHaveTextContent('Adding cancelled');
  expect(report).toHaveTextContent('1 completed · 1 failed · 1 skipped');
  fireEvent.click(within(report).getByText('1 failed photographs'));
  expect(within(report).getByText('bad.CR2: Source changed. Rescan the folder.')).toBeVisible();
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/open'))).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Develop added photos' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of good.CR2'));
  expect(within(screen.getByTestId('image-list')).getAllByRole('button')).toHaveLength(1);
});

it.each(['Catalog', 'Develop', 'root', 'directory'])('does not let explicit added-photo activation hijack newer %s navigation', async navigation => {
  const fetchMock = server([root], [image('b.CR2'), { name: 'Sub', relative_path: 'Sub', kind: 'directory', image_id: null }]); const original = fetchMock.getMockImplementation()!;
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/images') return new Response(JSON.stringify([photo('a')]));
    if (url.endsWith('/open')) return new Response(JSON.stringify(photo('b')));
    if (url === '/api/images/b/preview') return new Promise(resolve => { finish = resolve; });
    return original(url, init);
  });
  render(<App />); await screen.findByTestId('photo-preview'); await browse();
  fireEvent.click(await screen.findByRole('button', { name: 'b.CR2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add selected' }));
  await waitFor(() => expect(screen.getByRole('region', { name: 'Adding folder photographs' })).toHaveTextContent('Adding complete'));
  fireEvent.click(screen.getByRole('button', { name: 'Develop added photos' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/images/b/preview')).toBe(true));
  const target = navigation === 'root' ? within(screen.getByRole('navigation', { name: 'Registered folders' })).getByRole('button', { name: root.name }) : screen.getByRole('button', { name: navigation === 'directory' ? 'Open folder Sub' : navigation });
  fireEvent.click(target);
  await act(async () => { finish(new Response(JSON.stringify(preview))); });
  expect(screen.getByRole('button', { name: navigation === 'Develop' ? 'Develop' : 'Library' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
});

it('navigates subdirectories and bounded 48-entry pages, rescans and clamps a shortened listing', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  let total = 50;
  fetchMock.mockImplementation(async (url, init) => {
    if (!url.includes('/entries?')) return original(url, init);
    const query = new URL(url, 'http://local').searchParams;
    const directory = query.get('directory')!;
    const offset = Number(query.get('offset'));
    expect(query.get('limit')).toBe('48');
    return new Response(JSON.stringify({ folder: root, directory, total: directory ? total : 1, truncated: false,
      entries: directory ? Array.from({ length: Math.max(0, Math.min(48, total - offset)) }, (_, index) => ({ ...image(`${index + offset}.CR2`), relative_path: `${directory}/${index + offset}.CR2` })) : [{ name: 'Shoot #1', relative_path: 'Shoot #1', kind: 'directory', image_id: null }] }));
  });
  render(<App />); await browse();
  fireEvent.click(await screen.findByRole('button', { name: 'Open folder Shoot #1' }));
  await screen.findByRole('button', { name: '47.CR2' });
  expect(document.querySelectorAll('.folder-browser img')).toHaveLength(48);
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByRole('button', { name: '49.CR2' });
  expect(document.querySelectorAll('.folder-browser img')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  total = 1;
  fireEvent.click(screen.getByRole('button', { name: 'Rescan folder' }));
  await screen.findByRole('button', { name: '0.CR2' });
  expect(screen.getByText('Page 1 of 1 · 1 entries')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Parent folder' }));
  await screen.findByRole('button', { name: 'Open folder Shoot #1' });
});

it('labels online folder thumbnails conservatively even when the drive disconnects after listing', async () => {
  server([root], [image('cached.CR2')]);
  render(<App />); await browse();
  const card = await screen.findByRole('button', { name: 'cached.CR2' });
  // A plain lazy img cannot observe the endpoint's X-Source-Status header.
  fireEvent.load(card.querySelector('img')!);
  expect(card).toHaveAccessibleDescription('Browsing preview · source checked when added/opened');
  expect(within(card).getByText('Browsing preview · source checked when added/opened')).toBeVisible();
  expect(card.querySelector('img')).toHaveAttribute('loading', 'lazy');
});

it('labels offline cached listings and thumbnails, retries failures, and reconnects on rescan', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  let offline = true;
  fetchMock.mockImplementation(async (url, init) => url.includes('/entries?')
    ? new Response(JSON.stringify({ folder: { ...root, status: offline ? 'offline' : 'online' }, directory: '', entries: [image('cached.CR2')], total: 1, truncated: true })) : original(url, init));
  render(<App />); await browse();
  const card = await screen.findByRole('button', { name: 'cached.CR2' });
  expect(screen.getByText('Folder disconnected or unavailable')).toBeInTheDocument();
  expect(screen.getByText(/Cached listing and thumbnails/)).toBeInTheDocument();
  expect(screen.getByText(/Listing truncated/)).toBeInTheDocument();
  fireEvent.error(card.querySelector('img')!);
  expect(card).toHaveAccessibleName('cached.CR2');
  fireEvent.click(screen.getByRole('button', { name: 'Retry thumbnail for cached.CR2' }));
  expect(card.querySelector('img')).toHaveAttribute('src', expect.stringContaining('&retry=1'));
  offline = false;
  fireEvent.click(screen.getByRole('button', { name: 'Rescan folder' }));
  await waitFor(() => expect(screen.queryByText('Folder disconnected or unavailable')).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'cached.CR2' })).toBeInTheDocument();
});
it('describes truncation as an examined-entry limit rather than a supported-image quota', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => url.includes('/entries?')
    ? new Response(JSON.stringify({ folder: root, directory: '', entries: [], total: 0, truncated: true })) : original(url, init));
  render(<App />); await browse();
  expect(await screen.findByText(/Listing truncated/)).toHaveTextContent('only the first 5,000 directory entries were examined before filtering');
  expect(screen.queryByText(/5,000 supported entries/)).not.toBeInTheDocument();
});

it('discloses unsupported filenames omitted from the listing without exposing unsafe names', async () => {
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  let skipped = 2;
  fetchMock.mockImplementation(async (url, init) => url.includes('/entries?')
    ? new Response(JSON.stringify({ folder: root, directory: '', entries: [], total: 0, truncated: false, skipped_unsupported_names: skipped })) : original(url, init));
  render(<App />); await browse();
  expect(await screen.findByText('2 entries have unsupported filenames and were omitted.')).toBeVisible();
  skipped = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Rescan folder' }));
  await waitFor(() => expect(screen.queryByText(/unsupported filenames/)).not.toBeInTheDocument());
});

it('keeps a newly registered root when older root discovery resolves last', async () => {
  const fetchMock = server([], [image('new.CR2')]); const original = fetchMock.getMockImplementation()!;
  let resolveRoots!: (response: Response) => void;
  const oldRoots = new Promise<Response>(resolve => { resolveRoots = resolve; });
  fetchMock.mockImplementation((url, init) => url === '/api/folders' && init?.method !== 'POST' ? oldRoots : original(url, init));
  render(<App />); await browse();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add folder' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
  fireEvent.click(screen.getByText('Advanced path'));
  fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: root.path } });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add folder' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  // The mock deliberately ignores abort, as a response can already be queued.
  await act(async () => { resolveRoots(new Response(JSON.stringify([]))); });
  expect(within(screen.getByRole('navigation', { name: 'Registered folders' })).getByRole('button', { name: root.name })).toHaveAttribute('aria-pressed', 'true');
  expect(await screen.findByRole('button', { name: 'new.CR2' })).toBeVisible();
  expect(screen.queryByText('No disk folders registered')).not.toBeInTheDocument();
});

it('keeps registration and listing failures explicit and retryable', async () => {
  const fetchMock = server([root], [image('recovered.CR2')]);
  const original = fetchMock.getMockImplementation()!;
  let fail = true;
  fetchMock.mockImplementation(async (url, init) => fail && url === '/api/folders'
    ? new Response(JSON.stringify({ detail: 'Local service unavailable' }), { status: 503 }) : original(url, init));
  render(<App />); await browse();
  await screen.findByText('Local service unavailable');
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry folders' }));
  await screen.findByRole('button', { name: 'recovered.CR2' });
  fetchMock.mockImplementation(async (url, init) => url.includes('/entries?')
    ? new Response(JSON.stringify({ detail: 'Drive unavailable; no cached listing' }), { status: 503 }) : original(url, init));
  fireEvent.click(screen.getByRole('button', { name: 'Rescan folder' }));
  await screen.findByText('Drive unavailable; no cached listing');
  expect(screen.getByText(/Cached listing and thumbnails/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'recovered.CR2' })).toBeInTheDocument();
  fetchMock.mockImplementation(original);
  fireEvent.click(screen.getByRole('button', { name: 'Retry folder' }));
  await waitFor(() => expect(screen.queryByText('Drive unavailable; no cached listing')).not.toBeInTheDocument());
});

it('keeps folder browsing single-file and resets the Catalog outing only after a successful explicit folder open', async () => {
  const linked = { ...photo('linked'), source: { kind: 'linked', folder_id: root.id, relative_path: 'linked.CR2' } };
  const fetchMock = server([root], [image('linked.CR2'), image('other.CR2')]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/images') return new Response(JSON.stringify([photo('trip-a'), photo('trip-b')]));
    if (url.endsWith('/open')) return new Response(JSON.stringify(linked));
    return original(url, init);
  });
  render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select all results' }));
  fireEvent.doubleClick(screen.getByRole('button', { name: /trip-a.CR2/ }));
  await screen.findByTestId('photo-preview');
  expect(screen.getByRole('button', { name: 'Next photograph' })).toBeEnabled();
  await browse(); await screen.findByRole('button', { name: 'linked.CR2' });
  expect(screen.queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Select all results' })).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/open'))).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
  expect(screen.getByLabelText('Selected photographs')).toHaveTextContent('2 selected');
  await browse(); fireEvent.doubleClick(await screen.findByRole('button', { name: 'linked.CR2' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of linked.CR2'));
  expect(screen.getByRole('button', { name: 'Next photograph' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Previous photograph' })).toBeDisabled();
  expect(within(screen.getByTestId('image-list')).getAllByRole('button')).toHaveLength(1);
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/open'))).toHaveLength(1);
});

it.each(['double-click', 'action'])('opens a selected folder file in Develop via %s without importing or resetting saved edits', async method => {
  const linked = { ...photo('b'), source: { kind: 'linked', folder_id: root.id, relative_path: 'b.CR2' }, adjustments: { ...defaults(), exposure: -1 } };
  const fetchMock = server([root], [image('b.CR2')]); const original = fetchMock.getMockImplementation()!;
  let opened = false;
  fetchMock.mockImplementation(async (url, init) => {
    if (url.endsWith('/open')) { opened = true; return new Response(JSON.stringify(linked)); }
    if (url === '/api/images') return new Response(JSON.stringify(opened ? [photo('a'), linked] : [photo('a')]));
    return original(url, init);
  });
  render(<App />); await screen.findByTestId('photo-preview');
  await browse();
  const card = await screen.findByRole('button', { name: 'b.CR2' });
  expect(screen.getByRole('button', { name: 'Open in Develop' })).toBeDisabled();
  if (method === 'double-click') fireEvent.doubleClick(card);
  else { fireEvent.click(card); expect(card).toHaveAttribute('aria-pressed', 'true'); fireEvent.click(screen.getByRole('button', { name: 'Open in Develop' })); }
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of b.CR2'));
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('-1');
  expect(fetchMock.mock.calls).toContainEqual(['/api/folders/disk/open', expect.objectContaining({ body: JSON.stringify({ path: 'b.CR2' }) })]);
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});
it.each(['Catalog', 'Develop', 'Library', 'root', 'directory'])('does not let a pending folder open hijack newer %s navigation or the active edit session', async navigation => {
  const fetchMock = server([root], [image('b.CR2'), { name: 'Shoot', relative_path: 'Shoot', kind: 'directory', image_id: null }]); const original = fetchMock.getMockImplementation()!;
  let resolveOpen!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { resolveOpen = resolve; });
  fetchMock.mockImplementation((url, init) => url.endsWith('/open') ? delayed : url === '/api/images' ? Promise.resolve(new Response(JSON.stringify([photo('a')]))) : original(url, init));
  const open = vi.spyOn(Editor.prototype, 'openFolder');
  render(<App />); await screen.findByTestId('photo-preview');
  await browse(); fireEvent.doubleClick(await screen.findByRole('button', { name: 'b.CR2' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/open'))).toBe(true));
  const target = navigation === 'root' ? within(screen.getByRole('navigation', { name: 'Registered folders' })).getByRole('button', { name: root.name })
    : screen.getByRole('button', { name: navigation === 'directory' ? 'Open folder Shoot' : navigation });
  fireEvent.click(target);
  await act(async () => { resolveOpen(new Response(JSON.stringify(photo('b')))); });
  expect((open.mock.contexts[0] as Editor).getSnapshot()).toMatchObject({ selectedId: 'a', switching: false });
  expect(screen.getByRole('button', { name: navigation === 'Develop' ? 'Develop' : 'Library' })).toHaveAttribute('aria-pressed', 'true');
  if (navigation === 'Catalog') expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  else if (navigation !== 'Develop') expect(screen.getByRole('region', { name: 'Disk folders' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
});

it('leaves Library open and the current unsaved Develop session intact when folder open cannot save', async () => {
  const fetchMock = server([root], [image('b.CR2')]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/images') return new Response(JSON.stringify([photo('a')]));
    if (url.endsWith('/adjustments')) return new Response(JSON.stringify({ detail: 'Save failed; disk full' }), { status: 503 });
    return original(url, init);
  });
  render(<App />); await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  const open = vi.spyOn(Editor.prototype, 'openFolder');
  await browse(); fireEvent.doubleClick(await screen.findByRole('button', { name: 'b.CR2' }));
  expect(open).toHaveBeenCalledWith('disk', 'b.CR2');
  await screen.findByText('Save failed; disk full');
  expect(screen.getByRole('region', { name: 'Disk folders' })).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/open'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
  expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.CR2');
});

it('warns that linked deletion removes only app caches and edits, never the disk file', async () => {
  const linked = { ...photo('b'), source: { kind: 'linked', folder_id: root.id, relative_path: 'b.CR2' } };
  const fetchMock = server(); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/images') return new Response(JSON.stringify([linked]));
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    return original(url, init);
  });
  render(<App />); await screen.findByTestId('photo-preview');
  expect(screen.queryByText('LOCAL COPIES')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Delete selected' })).toHaveAttribute('title', 'Remove app caches and edits');
  fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
  const dialog = screen.getByRole('dialog', { name: 'Remove linked photograph?' });
  expect(dialog).toHaveTextContent('b.CR2');
  expect(dialog).toHaveTextContent('Only app-managed caches and edit metadata will be removed. The disk file and its folder will not be touched.');
  expect(dialog).toHaveTextContent('Reopening the file creates an unedited entry.');
  expect(within(dialog).queryByRole('button', { name: 'Delete local copy' })).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove cached edits' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(fetchMock.mock.calls).toContainEqual(['/api/images/b', { method: 'DELETE' }]);
});

it('restores bounded source navigation across remounts and reads roots from the service', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  const fetchMock = server([root]); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (!url.includes('/entries?')) return original(url, init);
    const query = new URL(url, 'http://local').searchParams;
    const directory = query.get('directory')!;
    return new Response(JSON.stringify({ folder: root, directory, entries: directory ? [image('b.CR2')] : [{ name: 'Shoot', relative_path: 'Shoot', kind: 'directory', image_id: null }], total: directory ? 49 : 1, truncated: false }));
  });
  const mounted = render(<App />); await browse();
  fireEvent.click(await screen.findByRole('button', { name: 'Open folder Shoot' }));
  await screen.findByRole('button', { name: 'b.CR2' });
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByText('Page 2 of 2 · 49 entries');
  mounted.unmount(); fetchMock.mockClear(); render(<App />);
  await screen.findByText('Page 2 of 2 · 49 entries');
  expect(screen.getByRole('button', { name: 'Browse folders' })).toHaveAttribute('aria-pressed', 'true');
  expect(fetchMock.mock.calls.filter(([url]) => url.includes('/entries?')).map(([url]) => url)).toEqual(['/api/folders/disk/entries?directory=Shoot&offset=48&limit=48']);
  expect(JSON.parse(storage.get('raw-studio.folder-view')!)).toEqual({ mode: 'folders', rootId: 'disk', directory: 'Shoot', offset: 48 });
});

it('keeps source controls and the grid in one bounded workspace row', async () => {
  server([root], [image('a.CR2')]); render(<App />); await browse();
  await screen.findByRole('button', { name: 'a.CR2' });
  const source = screen.getByRole('navigation', { name: 'Library source' });
  expect(source.parentElement).toHaveClass('library-workspace');
  expect(source.parentElement).toContainElement(screen.getByRole('region', { name: 'Disk folders' }));
  fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
  expect(source.parentElement).toContainElement(screen.getByRole('region', { name: 'Photo library' }));
});

it('keeps retained Develop pixels visibly out of date on offline preview failure until retry succeeds', async () => {
  const linked = { ...photo('b'), source: { kind: 'linked', folder_id: root.id, relative_path: 'b.CR2' } };
  const fetchMock = server(); const original = fetchMock.getMockImplementation()!;
  let offline = false;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === '/api/images') return new Response(JSON.stringify([linked]));
    if (offline && url.endsWith('/preview')) return new Response(JSON.stringify({ detail: 'Folder disconnected or unavailable' }), { status: 409 });
    return original(url, init);
  });
  render(<App />); const preview = await screen.findByTestId('photo-preview'); const pixels = preview.getAttribute('src');
  offline = true;
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '1' } });
  expect(await screen.findByText('Preview out of date')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Folder disconnected or unavailable');
  expect(preview).toHaveAttribute('src', pixels);
  offline = false; fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
  await waitFor(() => expect(screen.queryByText('Preview out of date')).not.toBeInTheDocument());
});
it('rescans the already selected root without clearing its grid permanently and retries thumbnails', async () => {
  server([root], [image('a.CR2')]); render(<App />); await browse();
  const card = await screen.findByRole('button', { name: 'a.CR2' }); fireEvent.click(card);
  const thumbnail = card.querySelector('img')!;
  const previousURL = thumbnail.getAttribute('src');
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Registered folders' })).getByRole('button', { name: root.name }));
  const nextCard = await screen.findByRole('button', { name: 'a.CR2' });
  expect(nextCard.querySelector('img')).not.toHaveAttribute('src', previousURL);
  const url = nextCard.querySelector('img')!.getAttribute('src');
  nextCard.focus(); fireEvent.click(nextCard);
  fireEvent.click(screen.getByRole('button', { name: 'Rescan folder' }));
  await waitFor(() => expect(nextCard.querySelector('img')).not.toHaveAttribute('src', url));
  expect(screen.getByRole('button', { name: 'a.CR2' })).toBe(nextCard);
});
it('explains empty roots and empty subfolders instead of presenting an unexplained blank grid', async () => {
  const fetchMock = server(); const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((url, init) => url === '/api/folders' && init?.method === 'POST' ? Promise.resolve(new Response(JSON.stringify(root))) : original(url, init));
  render(<App />); await browse();
  expect(await screen.findByText('No disk folders registered')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
  fireEvent.click(screen.getByText('Advanced path'));
  fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: root.path } });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add folder' }));
  expect(await screen.findByText('No supported images or subfolders in this folder')).toBeVisible();
});

async function browse() {
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.click(screen.getByRole('button', { name: 'Browse folders' }));
  return screen.findByRole('region', { name: 'Disk folders' });
}
it('adds an explicitly entered local path and browses the server listing without importing files', async () => {
  const fetchMock = server([], [image('coast.CR2')]);
  render(<App />);
  await browse();
  fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }));
  const dialog = screen.getByRole('dialog', { name: 'Choose disk folder' });
  fireEvent.click(within(dialog).getByText('Advanced path'));
  expect(dialog).toHaveTextContent('local service');
  expect(dialog).toHaveTextContent('/Volumes/Drive/Photos');
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Folder path' }), { target: { value: root.path } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add folder' }));
  const card = await screen.findByRole('button', { name: 'coast.CR2' });
  expect(card.querySelector('img')).toHaveAttribute('src', expect.stringMatching(/^\/api\/folders\/disk\/thumbnail\?path=coast\.CR2(?:&rescan=\d+)?$/));
  expect(fetchMock.mock.calls).toContainEqual(['/api/folders', expect.objectContaining({ body: JSON.stringify({ path: root.path }) })]);
  expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/images' && init?.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Disk folders' })).not.toBeInTheDocument();
});
