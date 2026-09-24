import { trashApi } from './trash-api';
import { removalReceipt } from './test/trash';
// Synthetic records and mocked uploads; exact-byte identity is covered by backend/browser tests.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import App from './App';
import * as Results from './ImportResults';
import { Editor } from './editor';
import { api, APIError, DuplicateImport, ImportCheckIncomplete } from './api';
import { defaults, type ImageRecord } from './types';
import { LIBRARY_STORAGE_KEY } from './library-state';
import './test/dialog';
const photo = (id: string): ImageRecord => ({ id, filename: `${id}.jpg`, width: 100, height: 100, is_raw: false, created_at: '2026-01-01', adjustments: defaults() });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const upload = (...names: string[]) => {
  const files = names.map(name => new File(['synthetic'], name, { type: 'image/jpeg' }));
  fireEvent.change(screen.getByLabelText('Import photographs'), { target: { files } }); return files;
};
const result = () => within(screen.getByRole('region', { name: 'Import results' }));
const review = () => fireEvent.click(result().getByText(/^Review (duplicates|incomplete checks)/));
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify({ workspace: 'library' }));
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'folders').mockResolvedValue([]);
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments }));
});
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it.each(['duplicate', 'check-incomplete'] as const)('keeps initial %s feedback compact with explicit row disclosure', async outcome => {
  vi.spyOn(api, 'import').mockRejectedValue(outcome === 'duplicate' ? new DuplicateImport(photo('a')) : new ImportCheckIncomplete('Candidate unreadable'));
  render(<App />); await screen.findByText('a.jpg'); click('Develop');
  upload('renamed.jpg');
  const panel = await screen.findByRole('region', { name: 'Import results' });
  expect(panel.querySelector('details')).not.toHaveAttribute('open');
  expect(result().getByRole('status')).toHaveTextContent(outcome === 'duplicate' ? '0 added · 1 duplicate skipped' : '0 added · 1 duplicate check incomplete');
  expect(result().getByRole('status')).not.toHaveTextContent('0 failed');
  expect(result().getByRole('button', { name: 'Import another copy' })).not.toBeVisible();
  if (outcome === 'duplicate') expect(result().getByRole('button', { name: 'Show existing photos' })).toHaveClass('library-result-primary');
  else expect(result().queryByRole('button', { name: 'Show existing photos' })).not.toBeInTheDocument();
  fireEvent.click(result().getByText(outcome === 'duplicate' ? 'Review duplicates' : 'Review incomplete checks'));
  expect(result().getByRole('button', { name: 'Import another copy' })).toBeVisible();
});
it('collapses a new duplicate report after the previous report was explicitly expanded', async () => {
  const importing = vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(photo('a')));
  render(<App />); await screen.findByText('a.jpg'); upload('first.jpg');
  await screen.findByRole('region', { name: 'Import results' }); review();
  expect(result().getByRole('button', { name: 'Import another copy' })).toBeVisible();
  upload('second.jpg');
  await waitFor(() => expect(importing).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result().getByText(/second.jpg: duplicate skipped/)).toBeInTheDocument());
  expect(screen.getByRole('region', { name: 'Import results' }).querySelector('details')).not.toHaveAttribute('open');
  expect(result().getByRole('button', { name: 'Import another copy' })).not.toBeVisible();
});
it.each(['Library', 'Develop'])('offers explicit recovery only for known incomplete checks in %s', async workspace => {
  let finish!: (image: ImageRecord) => void;
  const importing = vi.spyOn(api, 'import')
    .mockRejectedValueOnce(new ImportCheckIncomplete('Candidate unreadable'))
    .mockRejectedValueOnce(new APIError('Storage unavailable', 503))
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<App />); await screen.findByText('a.jpg');
  if (workspace === 'Develop') click('Develop');
  const files = upload('known.jpg', 'unknown.jpg', 'network.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  expect(result().getByRole('status')).toHaveTextContent('0 added · 2 failed · 1 duplicate check incomplete');
  expect(result().getByRole('status')).not.toHaveTextContent('duplicate skipped');
  review();
  const button = result().getByRole('button', { name: 'Import another copy' });
  expect(button).toHaveAccessibleDescription(/known.jpg.*check incomplete.*Candidate unreadable.*No copy was imported/);
  expect(result().getAllByText(/outcome unknown.*Check Catalog/)).toHaveLength(2);
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(importing).toHaveBeenCalledTimes(4));
  expect(importing).toHaveBeenLastCalledWith(files[0], 'copy');
  await act(async () => finish(photo('copy')));
  expect(result().getByRole('status')).toHaveTextContent('1 added · 2 failed');
  expect(result().getByRole('status')).not.toHaveTextContent('check incomplete');
  expect(result().queryByRole('button', { name: 'Import another copy' })).not.toBeInTheDocument();
  expect(result().getByText('copy.jpg: added')).toBeVisible();
  expect(result().getAllByText(/outcome unknown.*Check Catalog/)).toHaveLength(2);
});
it('copies only the named retained file once while preserving successful and other duplicate outcomes', async () => {
  let finish!: (image: ImageRecord) => void;
  const importing = vi.spyOn(api, 'import').mockResolvedValueOnce(photo('new'))
    .mockRejectedValueOnce(new DuplicateImport(photo('a'))).mockRejectedValueOnce(new DuplicateImport(photo('b')))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<App />); await screen.findByText('a.jpg');
  const files = upload('new.jpg', 'renamed-a.jpg', 'renamed-b.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  expect(result().getByRole('status')).toHaveTextContent('1 added · 2 duplicates skipped');
  review();
  const buttons = result().getAllByRole('button', { name: 'Import another copy' });
  fireEvent.click(buttons[0]); fireEvent.click(buttons[0]);
  await waitFor(() => expect(importing).toHaveBeenCalledTimes(4));
  expect(importing).toHaveBeenLastCalledWith(files[1], 'copy');
  expect(buttons[0]).toBeDisabled();
  await act(async () => finish(photo('copy')));
  expect(result().getByRole('status')).toHaveTextContent('2 added · 1 duplicate skipped');
  expect(result().getByText(/new.jpg: added/)).toBeVisible();
  expect(result().getByText(/copy.jpg: added/)).toBeVisible();
  expect(result().getByRole('button', { name: 'Import another copy' })).toHaveAccessibleDescription(/renamed-b.jpg/);
  // Do not recycle the clicked row into a different file's copy action.
  expect(result().getByRole('button', { name: 'Import another copy' })).toBe(buttons[1]);
  expect(buttons[0]).not.toBeInTheDocument();
  fireEvent.click(buttons[0]); expect(importing).toHaveBeenCalledTimes(4);
  click('Show imported photos');
  const library = within(screen.getByRole('region', { name: 'Photo library' }));
  expect(library.getByRole('button', { name: /IMAGE new.jpg/ })).toHaveAttribute('aria-pressed', 'true');
  expect(library.getByRole('button', { name: /IMAGE copy.jpg/ })).toHaveAttribute('aria-pressed', 'true');
});
it('keeps a last-copy outcome expanded and returns keyboard focus to the result rather than a removed button', async () => {
  vi.spyOn(api, 'import').mockRejectedValueOnce(new DuplicateImport(photo('a'))).mockResolvedValueOnce(photo('copy'));
  render(<App />); await screen.findByText('a.jpg'); upload('renamed.jpg');
  const panel = await screen.findByRole('region', { name: 'Import results' });
  review();
  const button = result().getByRole('button', { name: 'Import another copy' }); button.focus(); fireEvent.click(button);
  await waitFor(() => expect(result().getByRole('status')).toHaveTextContent('1 added · 0 failed'));
  expect(result().getByText('copy.jpg: added')).toBeVisible();
  expect(panel).toHaveFocus();
  expect(result().queryByRole('button', { name: 'Import another copy' })).not.toBeInTheDocument();
});
it.each([new APIError('Storage unavailable', 503), new Error('Connection lost'), new APIError('Damaged file', 422)])('reports an explicit copy failure without retrying or losing other batch outcomes (%s)', async error => {
  const importing = vi.spyOn(api, 'import').mockResolvedValueOnce(photo('new'))
    .mockRejectedValueOnce(new DuplicateImport(photo('a'))).mockRejectedValueOnce(new DuplicateImport(photo('b'))).mockRejectedValueOnce(error);
  render(<App />); await screen.findByText('a.jpg'); upload('new.jpg', 'renamed-a.jpg', 'renamed-b.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  review();
  fireEvent.click(result().getAllByRole('button', { name: 'Import another copy' })[0]);
  await waitFor(() => expect(result().getByRole('status')).toHaveTextContent('1 added · 1 failed · 1 duplicate skipped'));
  expect(result().getByText(/new.jpg: added/)).toBeVisible();
  expect(result().getByText(new RegExp(`renamed-a.jpg:.*${error.message}`))).toBeVisible();
  if (!(error instanceof APIError) || error.status >= 500) expect(result().getByText(/outcome unknown.*Check Catalog/)).toBeVisible();
  expect(result().getByRole('button', { name: 'Import another copy' })).toHaveAccessibleDescription(/renamed-b.jpg/);
  expect(importing).toHaveBeenCalledTimes(4);
});
it.each(['navigation', 'replacement', 'disposal', 'copy completion'] as const)('rejects stale duplicate callbacks after %s', async phase => {
  let props!: Parameters<typeof Results.ImportResults>[0]; const component = Results.ImportResults;
  vi.spyOn(Results, 'ImportResults').mockImplementation(value => { props = value; return component(value); });
  const importing = vi.spyOn(api, 'import').mockRejectedValueOnce(new DuplicateImport(photo('a'))).mockResolvedValue(photo('new'));
  const ui = render(<App />); await screen.findByText('a.jpg'); upload('renamed.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  const callback = props.onCopy!; const duplicate = props.result.duplicates![0];
  if (phase === 'navigation') { click('Develop'); click('Library'); }
  if (phase === 'replacement') { upload('new.jpg'); await waitFor(() => expect(result().getByRole('status')).toHaveTextContent('1 added')); }
  if (phase === 'disposal') ui.unmount();
  if (phase === 'copy completion') { await act(async () => callback(duplicate)); }
  const count = importing.mock.calls.length;
  await act(async () => { callback(duplicate); callback({ ...duplicate }); });
  expect(importing).toHaveBeenCalledTimes(count);
});
it('does not publish a late copy after unmount or resume its stale callback', async () => {
  let finish!: (image: ImageRecord) => void; let editor!: Editor;
  const load = Editor.prototype.load;
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor) { editor = this; return load.call(this); });
  const importing = vi.spyOn(api, 'import').mockRejectedValueOnce(new DuplicateImport(photo('a')))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const ui = render(<App />); await screen.findByText('a.jpg'); upload('renamed.jpg');
  await screen.findByRole('region', { name: 'Import results' }); review(); click('Import another copy');
  await waitFor(() => expect(finish).toBeDefined()); ui.unmount(); const state = editor.getSnapshot();
  await act(async () => finish(photo('copy')));
  expect(editor.getSnapshot()).toBe(state); expect(importing).toHaveBeenCalledTimes(2);
});
it('retains a hidden copy outcome without reopening results or stealing navigation focus', async () => {
  let finish!: (image: ImageRecord) => void;
  vi.spyOn(api, 'import').mockRejectedValueOnce(new DuplicateImport(photo('a')))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<App />); await screen.findByText('a.jpg'); upload('renamed.jpg');
  await screen.findByRole('region', { name: 'Import results' }); review(); click('Import another copy');
  click('Hide import results'); click('Develop'); const nav = screen.getByRole('button', { name: 'Develop' }); nav.focus();
  await act(async () => finish(photo('copy')));
  expect(nav).toHaveFocus(); expect(screen.queryByRole('region', { name: 'Import results' })).not.toBeInTheDocument();
  click('Import results'); expect(result().getByText('copy.jpg: added')).toBeVisible();
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.jpg');
});
it('never reveals a replacement from a retained previous-generation duplicate report or callback', async () => {
  const linked = (generation: string): ImageRecord => ({ ...photo('a'), source: { kind: 'linked', folder_id: 'folder', relative_path: 'a.jpg', generation } });
  vi.mocked(api.list).mockResolvedValue([linked('g1'), photo('b')]);
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(linked('g1')));
  let editor!: Editor;
  const load = Editor.prototype.load;
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor) { editor = this; return load.call(this); });
  let props!: Parameters<typeof Results.ImportResults>[0]; const component = Results.ImportResults;
  vi.spyOn(Results, 'ImportResults').mockImplementation(value => { props = value; return component(value); });
  render(<App />); await screen.findByText('a.jpg');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'b.jpg' } });
  upload('renamed.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  expect(result().getByRole('button', { name: 'Show existing photos' })).toBeEnabled();
  const staleShow = props.onShow;
  vi.mocked(api.list).mockResolvedValue([linked('g2'), photo('b')]);
  await act(async () => editor.load());
  expect(result().queryByRole('button', { name: 'Show existing photos' })).not.toBeInTheDocument();
  review();
  expect(result().getByText(/renamed.jpg.*no longer in Catalog or source changed/)).toBeVisible();
  expect(result().getByRole('button', { name: 'Import another copy' })).toBeEnabled();
  await act(async () => staleShow(['a']));
  expect(screen.getByRole('searchbox')).toHaveValue('b.jpg');
  expect(screen.getByRole('region', { name: 'Import results' })).toBeVisible();
});
it('only offers existing-photo reveal for surviving matches while still allowing an independent copy', async () => {
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(photo('a')));
  vi.spyOn(trashApi, 'remove').mockImplementation(removalReceipt);
  render(<App />); await screen.findByText('a.jpg'); upload('renamed.jpg');
  await screen.findByRole('region', { name: 'Import results' });
  fireEvent.click(within(screen.getByRole('region', { name: 'Photo library' })).getByRole('button', { name: /IMAGE a.jpg/ }));
  click('Remove selected'); click('Remove from library');
  await screen.findByRole('region', { name: 'Removal results' }); click('Import results');
  expect(result().queryByRole('button', { name: 'Show existing photos' })).not.toBeInTheDocument();
  review();
  expect(result().getByText(/renamed.jpg.*no longer in Catalog/)).toBeVisible();
  expect(result().getByRole('button', { name: 'Import another copy' })).toBeEnabled();
});
it('opens duplicate-only Develop feedback and explicitly reveals existing photos without replacing edits', async () => {
  vi.spyOn(api, 'import').mockRejectedValue(new DuplicateImport(photo('b')));
  render(<App />); await screen.findByText('a.jpg'); click('Develop'); await screen.findByTestId('photo-preview');
  fireEvent.change(screen.getByRole('slider', { name: 'Exposure' }), { target: { value: '1.5' } });
  upload('renamed.jpg');
  const panel = await screen.findByRole('region', { name: 'Import results' });
  expect(result().getByRole('status')).toHaveTextContent('0 added · 1 duplicate skipped');
  expect(panel.querySelector('details')).not.toHaveAttribute('open');
  review();
  expect(panel.querySelector('details')).toHaveAttribute('open');
  expect(result().getByText(/renamed.jpg.*b.jpg/)).toBeVisible();
  expect(result().getByRole('button', { name: 'Import another copy' })).toHaveAccessibleDescription(/renamed.jpg.*b.jpg/);
  expect(screen.queryByRole('button', { name: 'Show imported photos' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
  click('Show existing photos');
  expect(screen.getByRole('searchbox')).toHaveValue('');
  const card = within(screen.getByRole('region', { name: 'Photo library' })).getByRole('button', { name: /IMAGE b.jpg/ });
  expect(card).toHaveAttribute('aria-pressed', 'true'); expect(card).toHaveFocus();
  click('Develop'); expect(screen.getByRole('slider', { name: 'Exposure' })).toHaveValue('1.5');
  expect(screen.getByTestId('photo-preview')).toHaveAttribute('alt', 'Edited preview of a.jpg');
});
