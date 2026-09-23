import { openLibraryFilters } from './test/library-ui';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { Editor } from './editor';
import { api } from './api';
import { defaults, type ImageRecord } from './types';
import type { ComparisonItem } from './comparison-types';
import './test/dialog';

let editCallback: (id: string) => Promise<boolean>;
// Exercise the App/editor boundary independently of the pair renderer/scheduler.
vi.mock('./Comparison', () => ({ Comparison: ({ items, onClose, onEdit, disabled, error }: { items: readonly [ComparisonItem, ComparisonItem]; onClose: () => void; onEdit: (id: string) => Promise<boolean>; disabled: boolean; error?: string | null }) => {
  editCallback = onEdit;
  const [swapped, swap] = useState(false);
  const shown = swapped ? [items[1], items[0]] : items;
  return <section aria-label="Photo comparison"><button onClick={onClose}>Back to Library</button><button onClick={() => swap(!swapped)}>Swap sides</button>
    {shown.map((item, index) => <section key={item.image.id} aria-label={index ? 'Right photograph' : 'Left photograph'}><span>{item.image.filename}</span><span>{item.editState === 'unsaved' ? 'Current edits (unsaved)' : 'Saved edits'}</span><output>{item.adjustments.exposure}</output><button disabled={disabled} onClick={() => void onEdit(item.image.id)}>{index ? 'Edit right' : 'Edit left'}</button></section>)}
    {error && <p role="alert">{error}</p>}</section>;
} }));
const photo = (id: string, patch: Partial<ImageRecord> = {}): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80, is_raw: true, created_at: '2026-01-01', adjustments: defaults(), ...patch });
const card = (id: string) => screen.getByRole('button', { name: new RegExp(`${id}\\.CR2`) });
let editor: Editor;
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: vi.fn((key: string, value: string) => data.set(key, value)) });
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library', sort: 'filename', direction: 'asc' }));
  const load = Editor.prototype.load;
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor) { editor = this; return load.call(this); });
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b'), photo('c')]);
  vi.spyOn(api, 'image').mockResolvedValue(photo('a'));
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80, histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
});
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

async function comparePair() {
  render(<App />); await screen.findByText('a.CR2');
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
}

it('does not restart a hidden Develop preview when the whole comparison workspace unmounts', async () => {
  const app = render(<App />); await screen.findByText('a.CR2');
  act(() => editor.change({ exposure: 2 }));
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  vi.mocked(api.preview).mockClear();
  app.unmount();
  expect(api.preview).not.toHaveBeenCalled();
});

it('rejects foreign IDs and callbacks retained from an obsolete comparison', async () => {
  await comparePair();
  await act(async () => { expect(await editCallback('c')).toBe(false); });
  const obsoleteEdit = editCallback;
  fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  await act(async () => { expect(await obsoleteEdit('b')).toBe(false); });
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(screen.getByRole('region', { name: 'Photo comparison' })).toBeVisible();
});

it('runs no hidden Develop preview timer under comparison and resumes unfinished work only on exit', async () => {
  render(<App />); await screen.findByText('a.CR2');
  vi.useFakeTimers();
  try {
    act(() => editor.change({ exposure: 2 }));
    fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(api.preview).toHaveBeenCalledTimes(1);
    expect(api.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.preview).toHaveBeenCalledTimes(2);
    expect(editor.getSnapshot().adjustments!.exposure).toBe(2);
  } finally { vi.useRealTimers(); }
});

it('does not silently persist/clamp the hidden Library when an existing autosave changes query membership', async () => {
  vi.mocked(api.list).mockResolvedValue(Array.from({ length: 49 }, (_, i) => photo(`p${String(i).padStart(2, '0')}`, { adjustments: { ...defaults(), exposure: 1 } })));
  render(<App />); await screen.findByText('p00.CR2');
  openLibraryFilters();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Edited only' }));
  fireEvent.click(card('p47')); fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.click(card('p48'), { ctrlKey: true });
  act(() => editor.change({ exposure: 0 }));
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  const persisted = localStorage.getItem('raw-studio.library-view');
  await act(async () => { await editor.flush(); });
  expect(screen.getByRole('region', { name: 'Photo comparison' })).toBeVisible();
  expect(localStorage.getItem('raw-studio.library-view')).toBe(persisted);
  expect(api.list).toHaveBeenCalledTimes(1);
});

it('closes on an observed source generation change instead of keeping stale panes', async () => {
  const source = { kind: 'linked' as const, folder_id: 'disk', relative_path: 'a.CR2', generation: 'g1' };
  vi.mocked(api.list).mockResolvedValue([photo('a', { source }), photo('b')]);
  render(<App />); await screen.findByText('a.CR2');
  act(() => editor.change({ exposure: 2 }));
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  vi.mocked(api.list).mockResolvedValue([photo('a', { source: { ...source, generation: 'g2' } }), photo('b')]);
  await act(async () => { await editor.load(); });
  expect(screen.queryByRole('region', { name: 'Photo comparison' })).not.toBeInTheDocument();
  expect(screen.getByText(/comparison closed/i)).toBeVisible();
});

it('closes/cancels comparison work before a conflicting stack job or Catalog reload', async () => {
  await comparePair();
  vi.spyOn(api, 'startHDR').mockResolvedValue({ id: 'job', status: 'queued', progress: 0, stage: 'Queued', result_id: null, error: null });
  await act(async () => { await editor.startHDR({ image_ids: ['a', 'b'], reference_id: 'a', exposure_evs: [-1, 1], align: false, deghost: 'off' }); });
  expect(screen.queryByRole('region', { name: 'Photo comparison' })).not.toBeInTheDocument();
  expect(screen.getByText(/comparison closed/i)).toBeVisible();
});

it('does not activate an obsolete comparison after Back during a pending save', async () => {
  render(<App />); await screen.findByText('a.CR2');
  act(() => editor.change({ exposure: 2 }));
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  let finish!: (value: ImageRecord) => void;
  vi.mocked(api.save).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit right' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
  await act(async () => { finish({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); });
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
});

it('rejects an activation when its target generation changes during the pending save', async () => {
  const source = { kind: 'linked' as const, folder_id: 'disk', relative_path: 'b.CR2', generation: 'g1' };
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', { source })]);
  render(<App />); await screen.findByText('a.CR2');
  act(() => editor.change({ exposure: 2 }));
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  let finish!: (value: ImageRecord) => void;
  vi.mocked(api.save).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit right' }));
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', { source: { ...source, generation: 'g2' } })]);
  await act(async () => { await editor.load(); });
  await act(async () => { finish({ ...photo('a'), adjustments: { ...defaults(), exposure: 2 } }); });
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(screen.queryByRole('region', { name: 'Photo comparison' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-pressed', 'true');
});

it('keeps failed-save edits recoverable and activates the displayed ID after swap only on success', async () => {
  render(<App />); await screen.findByText('a.CR2');
  vi.mocked(api.save).mockRejectedValue(Error('Disk full'));
  await act(async () => { editor.change({ exposure: 2 }); await editor.flush(); });
  fireEvent.click(card('a')); fireEvent.click(card('b'), { ctrlKey: true });
  vi.mocked(api.save).mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  expect(api.save).not.toHaveBeenCalled();
  expect(screen.getByText('Current edits (unsaved)')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Left photograph' })).toHaveTextContent('2');
  fireEvent.click(screen.getByRole('button', { name: 'Edit right' }));
  // Selection is not consent to retry an uncertain write.
  expect(api.save).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit right' })).toBeEnabled());
  expect(screen.getByRole('region', { name: 'Photo comparison' })).toHaveTextContent(/save|Disk full/i);
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(editor.getSnapshot().adjustments!.exposure).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'Swap sides' }));
  expect(screen.getByRole('region', { name: 'Left photograph' })).toHaveTextContent('b.CR2');
  vi.mocked(api.save).mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
  // Explicit guarded recovery releases the write block; reopen comparison afterward.
  fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
  await act(async () => { expect(await editor.recoverWrite('a')).toBe(true); });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  fireEvent.click(screen.getByRole('button', { name: 'Swap sides' }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit left' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Photo comparison' })).not.toBeInTheDocument());
  expect(editor.getSnapshot().selectedId).toBe('b');
  expect(screen.getByRole('button', { name: 'Develop' })).toHaveAttribute('aria-pressed', 'true');
  expect(editor.comparisonSnapshot(['a', 'b'])![0].adjustments.exposure).toBe(2);
});

it('scopes Escape to comparison outside typing/modifiers/dialogs and never classifies or edits through global shortcuts', async () => {
  await comparePair();
  const region = screen.getByRole('region', { name: 'Photo comparison' });
  const state = editor.getSnapshot();
  const review = vi.spyOn(api, 'review');
  for (const key of ['p', 'x', '5', 'b', 'z']) fireEvent.keyDown(region, { key });
  expect(editor.getSnapshot()).toBe(state); expect(review).not.toHaveBeenCalled();
  for (const guard of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }, { repeat: true }]) fireEvent.keyDown(region, { key: 'Escape', ...guard });
  const input = document.createElement('input'); region.append(input); fireEvent.keyDown(input, { key: 'Escape' }); input.remove();
  const editable = document.createElement('span'); editable.setAttribute('contenteditable', 'true'); region.append(editable); fireEvent.keyDown(editable, { key: 'Escape' }); editable.remove();
  const dialog = document.createElement('dialog'); dialog.setAttribute('open', ''); document.body.append(dialog); fireEvent.keyDown(region, { key: 'Escape' }); dialog.remove();
  expect(region).toBeInTheDocument();
  fireEvent.keyDown(region, { key: 'Escape' });
  expect(region).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compare selected' })).toHaveFocus();
});

it('disables and rejects hidden imports/exports and exits explicitly on workspace navigation', async () => {
  const importer = vi.spyOn(api, 'import'); const exporter = vi.spyOn(api, 'export');
  await comparePair();
  expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Import photographs'), { target: { files: [new File(['raw'], 'new.CR2')] } });
  expect(importer).not.toHaveBeenCalled(); expect(exporter).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  expect(screen.queryByRole('region', { name: 'Photo comparison' })).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Photograph workspace' })).toBeVisible();
});

it('restores page, query, size, scroll, selection, primary, outing and Develop session without comparison persistence', async () => {
  vi.mocked(api.list).mockResolvedValue([photo('outside'), ...Array.from({ length: 55 }, (_, i) => photo(`trip${String(i).padStart(2, '0')}`))]);
  render(<App />); await screen.findByText('outside.CR2');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'trip' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Thumbnail size' }), { target: { value: 'small' } });
  fireEvent.click(card('trip00'));
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.click(card('trip50'), { ctrlKey: true });
  fireEvent.scroll(document.querySelector('.library-grid')!, { target: { scrollTop: 137 } });
  const before = editor.getSnapshot();
  const persisted = localStorage.getItem('raw-studio.library-view');
  const compare = screen.getByRole('button', { name: 'Compare selected' }); compare.focus(); fireEvent.click(compare);
  expect(document.querySelectorAll('.library-card')).toHaveLength(0);
  expect(editor.getSnapshot()).toBe(before);
  expect(localStorage.getItem('raw-studio.library-view')).toBe(persisted);
  fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
  expect(screen.getByRole('button', { name: 'Compare selected' })).toHaveFocus();
  expect(screen.getByText(/Page 2 of 2/)).toBeVisible();
  expect(screen.getByRole('searchbox')).toHaveValue('trip');
  expect(screen.getByRole('combobox', { name: 'Thumbnail size' })).toHaveValue('small');
  expect(document.querySelector('.library-grid')!.scrollTop).toBe(137);
  expect(card('trip50')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByLabelText('Selected photographs')).toHaveTextContent('2 selected');
  fireEvent.click(screen.getByRole('button', { name: 'Develop' }));
  expect(editor.getSnapshot().selectedId).toBe('outside');
  expect(screen.getByRole('button', { name: 'Next photograph' })).toBeEnabled();
  expect(api.list).toHaveBeenCalledTimes(1); expect(api.preview).toHaveBeenCalledTimes(1);
});

it('requires exactly two explicit current-query selections, accepts derived records, and never picks a hidden default', async () => {
  vi.mocked(api.list).mockResolvedValue([photo('a'), photo('b', { kind: 'hdr' }), photo('c')]);
  render(<App />); await screen.findByText('a.CR2');
  const compare = screen.getByRole('button', { name: 'Compare selected' });
  expect(compare).toBeDisabled(); expect(compare).toHaveAccessibleDescription(/exactly two/i);
  fireEvent.click(card('b')); expect(compare).toBeDisabled();
  card('b').focus(); fireEvent.keyDown(card('b'), { key: 'ArrowLeft', shiftKey: true });
  expect(compare).toBeEnabled();
  fireEvent.click(card('c'), { ctrlKey: true }); expect(compare).toBeDisabled();
  fireEvent.click(card('c'), { ctrlKey: true }); expect(compare).toBeEnabled();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'b.CR2' } }); expect(compare).toBeDisabled();
  fireEvent.click(compare); expect(screen.queryByRole('region', { name: 'Photo comparison' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  expect(compare).toBeDisabled();
  fireEvent.click(card('a'), { ctrlKey: true }); fireEvent.click(compare);
  expect(screen.getByRole('region', { name: 'Photo comparison' })).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Photo library' })).not.toBeInTheDocument();
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(api.save).not.toHaveBeenCalled(); expect(api.list).toHaveBeenCalledTimes(1);
});
