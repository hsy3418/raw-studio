import { trashApi } from './trash-api';
import { removalReceipt } from './test/trash';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { api } from './api';
import { Editor } from './editor';
import { defaults, type ImageRecord, type Preview } from './types';
import './test/dialog';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults() });
const preview: Preview = { image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } };
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue(preview);
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments }));
});
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });
const filmstripIds = () => within(screen.getByTestId('image-list')).queryAllByRole('button').map(button => button.getAttribute('aria-label'));

async function openTrip(id: string) {
  const user = userEvent.setup(); render(<App />);
  await screen.findByTestId('photo-preview');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'trip' } });
  await user.dblClick(screen.getByRole('button', { name: new RegExp(`${id}.CR2`) }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${id}.CR2`));
  vi.mocked(api.preview).mockClear();
  return user;
}
async function deleteActive(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Delete selected' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove from library' }));
}

it('deletes the first filtered outing photo into its surviving neighbor without ever rendering the hidden catalog fallback', async () => {
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a', 'trip-b'].map(photo));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const user = await openTrip('trip-a');
  await deleteActive(user);
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of trip-b.CR2'));
  expect(trashApi.remove).toHaveBeenCalledExactlyOnceWith('trip-a', expect.objectContaining({ expected_record_token: 'trip-a' }));
  expect(filmstripIds()).toEqual(['trip-b.CR2']);
  expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual(['trip-b']);
});

it.each([['middle', 'trip-b', 'trip-c'], ['last', 'trip-c', 'trip-b']])('deletes the %s sorted outing photo into the nearest surviving neighbor', async (_position, active, replacement) => {
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ sort: 'filename', direction: 'asc' }));
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-c', 'trip-a', 'trip-b'].map(photo));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const user = await openTrip(active);
  expect(filmstripIds()).toEqual(['trip-a.CR2', 'trip-b.CR2', 'trip-c.CR2']);
  await deleteActive(user);
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${replacement}.CR2`));
  expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual([replacement]);
  expect(filmstripIds()).toEqual(['trip-a', 'trip-b', 'trip-c'].filter(id => id !== active).map(id => `${id}.CR2`));
});

it('exhausts an outing into an empty Develop state while retaining the hidden catalog', async () => {
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a', 'trip-b'].map(photo));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const user = await openTrip('trip-a');
  await deleteActive(user);
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of trip-b.CR2'));
  await deleteActive(user);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByTestId('photo-preview')).not.toBeInTheDocument();
  expect(screen.getByTestId('save-status')).toHaveTextContent('No image selected');
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Previous photograph' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Next photograph' })).toBeDisabled();
  expect(filmstripIds()).toEqual([]);
  expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual(['trip-b']);
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  expect(screen.getByRole('button', { name: /outside.CR2/ })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.queryByTestId('photo-preview')).not.toBeInTheDocument();
  expect(filmstripIds()).toEqual([]);
});

it('refreshes an exhausted filtered outing without selecting or previewing the hidden catalog', async () => {
  vi.spyOn(api, 'list').mockResolvedValueOnce(['outside', 'trip-a'].map(photo)).mockResolvedValue([photo('outside')]);
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const user = await openTrip('trip-a');
  await deleteActive(user);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByTestId('save-status')).toHaveTextContent('No image selected');

  await user.click(screen.getByRole('button', { name: 'Refresh library' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh library' })).toBeEnabled());
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('save-status')).toHaveTextContent('No image selected');
  expect(screen.queryByTestId('photo-preview')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Delete selected' })).toBeDisabled();
  expect(filmstripIds()).toEqual([]);
  expect(api.preview).not.toHaveBeenCalled();
});

it('retains the active edit and outing after deletion failure, then retries within that outing', async () => {
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a', 'trip-b'].map(photo));
  vi.spyOn(trashApi, 'remove').mockRejectedValueOnce(Object.assign(Error('Delete denied'), { status: 403 })).mockImplementation(removalReceipt);
  const user = await openTrip('trip-a');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '2' } });
  await deleteActive(user);
  expect(await screen.findByRole('alert')).toHaveTextContent('Delete denied');
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of trip-a.CR2');
  expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('2');
  expect(filmstripIds()).toEqual(['trip-a.CR2', 'trip-b.CR2']);
  expect(api.preview).toHaveBeenCalledExactlyOnceWith('trip-a', expect.objectContaining({ exposure: 2 }), expect.any(AbortSignal));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove from library' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of trip-b.CR2'));
  expect(vi.mocked(trashApi.remove).mock.calls.map(([id]) => id)).toEqual(['trip-a', 'trip-a']);
});

it('removes a folder-opened single photo without inheriting the previous Catalog outing', async () => {
  const folder = { id: 'disk', name: 'Photos', path: '/Photos', status: 'online' as const };
  const linked: ImageRecord = { ...photo('linked'), source: { kind: 'linked', folder_id: folder.id, relative_path: 'linked.CR2' } };
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a', 'trip-b'].map(photo));
  vi.spyOn(api, 'folders').mockResolvedValue([folder]);
  vi.spyOn(api, 'folderEntries').mockResolvedValue({ folder, directory: '', total: 2, truncated: false, entries: ['linked', 'other'].map(id => ({ name: `${id}.CR2`, relative_path: `${id}.CR2`, kind: 'image' as const, image_id: null })) });
  vi.spyOn(api, 'folderOpen').mockResolvedValue(linked);
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const user = await openTrip('trip-a');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(screen.getByRole('button', { name: 'Browse folders' }));
  await user.dblClick(await screen.findByRole('button', { name: 'linked.CR2' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of linked.CR2'));
  expect(filmstripIds()).toEqual(['linked.CR2']);
  vi.mocked(api.preview).mockClear();
  await user.click(screen.getByRole('button', { name: 'Delete selected' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove from library' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByTestId('photo-preview')).not.toBeInTheDocument();
  expect(filmstripIds()).toEqual([]);
  expect(api.preview).not.toHaveBeenCalled();
  expect(trashApi.remove).toHaveBeenCalledExactlyOnceWith('linked', expect.any(Object));
  expect(api.folderOpen).toHaveBeenCalledExactlyOnceWith('disk', 'linked.CR2');
});

it.each(['trip-a', 'trip-b', 'trip-c'])('keeps standalone no-argument deletion of %s selecting the first surviving catalog record', async active => {
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a', 'trip-b', 'trip-c'].map(photo));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const editor = new Editor(active);
  try {
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: active, preview });
    expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual([active]);
    await editor.removeSelected();
    expect(editor.getSnapshot().selectedId).toBe('outside');
    expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual([active, 'outside']);
    expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['outside', 'trip-a', 'trip-b', 'trip-c'].filter(id => id !== active));
  } finally { editor.dispose(); }
});

it.each([{ scope: [] }, { scope: ['trip-a'] }, { scope: ['missing', 'trip-a'] }])('keeps an explicit exhausted replacement scope $scope empty in every emitted editor snapshot', async ({ scope }) => {
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a'].map(photo));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const editor = new Editor('trip-a');
  try {
    await editor.load();
    const selectedIds: (string | null)[] = [];
    editor.subscribe(() => selectedIds.push(editor.getSnapshot().selectedId));
    vi.mocked(api.preview).mockClear();
    await editor.removeSelected(scope);
    expect(editor.getSnapshot().selectedId).toBeNull();
    expect(selectedIds).not.toContain('outside');
    expect(api.preview).not.toHaveBeenCalled();
  } finally { editor.dispose(); }
});

it('retries initial Editor restoration but keeps an intentional scoped clear empty across successful and failed refreshes', async () => {
  vi.spyOn(api, 'list').mockRejectedValueOnce(Error('Startup unavailable'))
    .mockResolvedValueOnce(['outside', 'trip-a'].map(photo)).mockResolvedValue([photo('outside')]);
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  vi.spyOn(api, 'export').mockResolvedValue(new Blob());
  const editor = new Editor('trip-a');
  try {
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: null, error: 'Startup unavailable', loading: false });
    expect(api.preview).not.toHaveBeenCalled();
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: 'trip-a', preview, error: null });
    expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual(['trip-a']);

    await editor.removeSelected(['trip-a']);
    vi.mocked(api.preview).mockClear();
    const selectedIds: (string | null)[] = [];
    editor.subscribe(() => selectedIds.push(editor.getSnapshot().selectedId));
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null, preview: null, error: null });
    expect(editor.getSnapshot().images.map(image => image.id)).toEqual(['outside']);

    vi.mocked(api.list).mockRejectedValueOnce(Error('Refresh unavailable'));
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: null, error: 'Refresh unavailable' });
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: null, adjustments: null, preview: null, error: null });
    expect(selectedIds.length).toBeGreaterThan(0);
    expect(selectedIds.every(id => id === null)).toBe(true);
    expect(api.preview).not.toHaveBeenCalled();
    expect(await editor.exportImage('jpeg', 90)).toBeNull();
    expect(api.export).not.toHaveBeenCalled();
  } finally { editor.dispose(); }
});

it('restores the initial Editor selection when records arrive after an empty catalog and a failed refresh', async () => {
  vi.spyOn(api, 'list').mockResolvedValueOnce([]).mockRejectedValueOnce(Error('Refresh unavailable'))
    .mockResolvedValue(['outside', 'trip-a'].map(photo));
  const editor = new Editor('trip-a');
  try {
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ images: [], selectedId: null, loading: false, error: null });
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: null, error: 'Refresh unavailable' });
    expect(api.preview).not.toHaveBeenCalled();
    await editor.load();
    expect(editor.getSnapshot()).toMatchObject({ selectedId: 'trip-a', preview, error: null });
    expect(vi.mocked(api.preview).mock.calls.map(([id]) => id)).toEqual(['trip-a']);
  } finally { editor.dispose(); }
});

it('reconstructs the saved filtered/sorted outing after startup failure and Reconnect', async () => {
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'develop', query: 'trip', sort: 'filename', direction: 'desc', developId: 'trip-b' }));
  vi.spyOn(api, 'list').mockRejectedValueOnce(Error('Service unavailable')).mockResolvedValue(['outside', 'trip-a', 'trip-b', 'trip-c'].map(photo));
  const user = userEvent.setup(); render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  await user.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of trip-b.CR2');
  expect(filmstripIds()).toEqual(['trip-c.CR2', 'trip-b.CR2', 'trip-a.CR2']);
  await user.click(screen.getByRole('button', { name: 'Next photograph' }));
  await waitFor(() => expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of trip-a.CR2'));
  expect(screen.getByRole('button', { name: 'Next photograph' })).toBeDisabled();
});

it.each([
  { active: 'trip-a', replacement: 'trip-b' },
  { active: 'trip-b', replacement: 'trip-c' },
  { active: 'trip-c', replacement: 'trip-b' },
])('emits only outing selections when deleting $active with stale scoped IDs', async ({ active, replacement }) => {
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-c', 'trip-a', 'trip-b'].map(photo));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  const editor = new Editor(active);
  try {
    await editor.load();
    const selectedIds: (string | null)[] = [];
    editor.subscribe(() => selectedIds.push(editor.getSnapshot().selectedId));
    await editor.removeSelected(['missing-first', 'trip-a', 'missing-middle', 'trip-b', 'trip-c', 'missing-last']);
    expect(editor.getSnapshot().selectedId).toBe(replacement);
    expect(selectedIds.every(id => id === null || id === active || id === replacement)).toBe(true);
  } finally { editor.dispose(); }
});

it('preserves a successful empty query snapshot when browsing changes and the catalog refreshes', async () => {
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'develop', query: 'missing', developId: 'outside' }));
  vi.spyOn(api, 'list').mockResolvedValue(['outside', 'trip-a'].map(photo));
  const user = userEvent.setup(); render(<App />);
  expect(await screen.findByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of outside.CR2');
  expect(filmstripIds()).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'trip' } });
  await user.click(screen.getByRole('button', { name: 'Develop' }));
  await user.click(screen.getByRole('button', { name: 'Refresh library' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh library' })).toBeEnabled());
  expect(filmstripIds()).toEqual([]);
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of outside.CR2');
  expect(screen.getByRole('button', { name: 'Next photograph' })).toBeDisabled();
});
