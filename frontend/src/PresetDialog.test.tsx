import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PresetDialog } from './PresetDialog';
import type { PortablePreset, PresetRecord } from './edit-transfer';
import './test/dialog';

const portable: PortablePreset = { format: 'raw-studio-preset', version: 1, name: 'Landscape', transfer: { format: 'raw-studio-edit-transfer', version: 1, categories: { light: { contrast: 12, highlights: 0, shadows: 0 }, exposure: { exposure: 1 } } } };
const record: PresetRecord = { ...portable, id: '12345678-1234-4234-8234-123456789abc', revision: 1, created_at: '2026-01-01', updated_at: '2026-01-01' };
const props = () => ({ sourceTransfer: portable.transfer, sourceLabel: 'source.CR2 — unsaved edits', canApply: true, onApply: vi.fn(), onClose: vi.fn() });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

it('loads the collection and corruption diagnostics; applies the selected identified preset without saving the source', async () => {
  const fetch = vi.fn().mockResolvedValue(response({ presets: [record], errors: [{ id: 'broken', message: 'Corrupted preset' }] })); vi.stubGlobal('fetch', fetch);
  const p = props(); render(<PresetDialog {...p} />);
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  await screen.findByRole('option', { name: /Landscape/ });
  expect(screen.getByRole('alert')).toHaveTextContent('broken: Corrupted preset');
  expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveValue(record.id);
  fireEvent.click(screen.getByRole('button', { name: 'Apply preset' }));
  expect(p.onApply).toHaveBeenCalledExactlyOnceWith(portable.transfer, expect.stringContaining('Landscape'));
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/presets', expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) }));
});

it('saves an embedded safe category selection, locks duplicate mutations, selects the new ID and resets opt-ins', async () => {
  let finish!: (response: Response) => void;
  const created = { ...record, id: '22345678-1234-4234-8234-123456789abc', name: 'New look' };
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [record], errors: [] })).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetch);
  const p = props(); render(<PresetDialog {...p} />); await screen.findByRole('option', { name: /Landscape/ });
  expect(screen.getByText(p.sourceLabel)).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Exposure' })).not.toBeChecked();
  fireEvent.change(screen.getByRole('textbox', { name: 'Preset name' }), { target: { value: ' New look ' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Light' })); expect(screen.getByRole('button', { name: 'Save preset' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Exposure' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save preset' })); fireEvent.click(screen.getByRole('button', { name: 'Save preset' }));
  expect(fetch).toHaveBeenCalledTimes(2);
  const sent = JSON.parse(fetch.mock.calls[1][1].body);
  expect(sent).toEqual({ ...portable, name: 'New look', transfer: { ...portable.transfer, categories: { exposure: { exposure: 1 } } } });
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await act(async () => finish(response(created)));
  expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveValue(created.id);
  expect(screen.getByRole('textbox', { name: 'Preset name' })).toHaveValue('New look');
  expect(screen.getByRole('checkbox', { name: 'Exposure' })).not.toBeChecked();
});

it('renames with a revision, preserves identity on reload and deletes only after named Cancel-focused confirmation', async () => {
  const renamed = { ...record, name: 'Sunset', revision: 2 };
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [record], errors: [] })).mockResolvedValueOnce(response(renamed)).mockResolvedValueOnce(response({ presets: [{ ...record, id: '22345678-1234-4234-8234-123456789abc' }, renamed], errors: [] })).mockResolvedValueOnce(new Response(null, { status: 204 })); vi.stubGlobal('fetch', fetch);
  render(<PresetDialog {...props()} />); await screen.findByRole('option', { name: /Landscape/ });
  fireEvent.change(screen.getByRole('textbox', { name: 'Preset name' }), { target: { value: 'Sunset' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename preset' }));
  await screen.findByRole('option', { name: /Sunset/ });
  expect(fetch.mock.calls[1][0]).toBe(`/api/presets/${record.id}`);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ name: 'Sunset', expected_revision: 1 });
  expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveValue(record.id);
  fireEvent.click(screen.getByRole('button', { name: 'Reload presets' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Delete preset' })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveValue(record.id);
  fireEvent.click(screen.getByRole('button', { name: 'Delete preset' }));
  let confirmation = screen.getByRole('dialog', { name: 'Delete preset?' });
  expect(within(confirmation).getByText(/Sunset/)).toBeVisible();
  expect(within(confirmation).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' })); expect(fetch).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('button', { name: 'Delete preset' })); confirmation = screen.getByRole('dialog', { name: 'Delete preset?' });
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete preset' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete preset?' })).not.toBeInTheDocument());
  expect(fetch.mock.calls[3][0]).toBe(`/api/presets/${record.id}?expected_revision=2`); expect(fetch.mock.calls[3][1].method).toBe('DELETE');
  expect(screen.queryByRole('option', { name: /Sunset/ })).not.toBeInTheDocument();
});

it('imports only bounded valid portable files, keeps validation failures visible, and selects a newly created UUID', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [], errors: [] })).mockResolvedValueOnce(response({ detail: [{ loc: ['body', 'transfer', 'categories'], msg: 'Invalid category' }] }, 422)).mockResolvedValueOnce(response(record, 201)); vi.stubGlobal('fetch', fetch);
  render(<PresetDialog {...props()} sourceTransfer={null} />);
  await waitFor(() => expect(screen.queryByText('Loading presets…')).not.toBeInTheDocument());
  const input = screen.getByLabelText('Import preset');
  const text = vi.fn().mockResolvedValue(JSON.stringify(portable));
  fireEvent.change(input, { target: { files: [{ size: 65537, text }] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('64 KiB'); expect(text).not.toHaveBeenCalled();
  for (const value of ['{', JSON.stringify({ ...portable, version: 99 })]) {
    fireEvent.change(input, { target: { files: [{ size: value.length, text: async () => value }] } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/JSON|version/i));
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { files: [{ size: 200, text }] } });
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Invalid category'));
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(portable);
  fireEvent.change(input, { target: { files: [{ size: 200, text }] } });
  await screen.findByRole('option', { name: /Landscape/ });
  expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveValue(record.id);
});

it('exports a validated portable document through a user-triggered JSON download', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [record], errors: [] })).mockResolvedValueOnce(response(portable)); vi.stubGlobal('fetch', fetch);
  const createObjectURL = vi.fn().mockReturnValue('blob:preset'); const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function(this: HTMLAnchorElement) { expect(this.download).toBe('raw-studio-preset.json'); expect(this.href).toBe('blob:preset'); expect(this.isConnected).toBe(true); });
  render(<PresetDialog {...props()} />); await screen.findByRole('option', { name: /Landscape/ });
  expect(createObjectURL).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: 'Export preset' }));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(fetch.mock.calls[1][0]).toBe(`/api/presets/${record.id}/export`);
  expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob); expect(createObjectURL.mock.calls[0][0].type).toBe('application/json');
  expect(document.querySelector('a[download]')).toBeNull();
  click.mockRestore();
});

it('keeps failed rename drafts and errors visible; failed named deletion remains cancellable', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [record], errors: [] })).mockResolvedValueOnce(response({ detail: 'Revision conflict' }, 409)).mockResolvedValueOnce(response({ detail: 'Disk sync failed' }, 503)); vi.stubGlobal('fetch', fetch);
  render(<PresetDialog {...props()} />); await screen.findByRole('option', { name: /Landscape/ });
  fireEvent.change(screen.getByRole('textbox', { name: 'Preset name' }), { target: { value: 'Unsaved name' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename preset' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Revision conflict'); expect(screen.getByRole('textbox', { name: 'Preset name' })).toHaveValue('Unsaved name');
  expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveValue(record.id);
  fireEvent.click(screen.getByRole('button', { name: 'Delete preset' }));
  const confirmation = screen.getByRole('dialog', { name: 'Delete preset?' });
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete preset' }));
  expect(await within(confirmation).findByRole('alert')).toHaveTextContent('Disk sync failed');
  expect(within(confirmation).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  expect(screen.getByRole('option', { name: /Landscape/ })).toBeInTheDocument();
});

it('ignores a late download response on unmount and aborts the exact request', async () => {
  let finish!: (value: Response) => void;
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [record], errors: [] })).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetch);
  const createObjectURL = vi.fn(); vi.stubGlobal('URL', { createObjectURL });
  const ui = render(<PresetDialog {...props()} />); await screen.findByRole('option', { name: /Landscape/ });
  fireEvent.click(screen.getByRole('button', { name: 'Export preset' })); const signal = fetch.mock.calls[1][1].signal;
  ui.unmount(); expect(signal.aborted).toBe(true);
  await act(async () => finish(response(portable))); expect(createObjectURL).not.toHaveBeenCalled();
});

it('rejects stale list responses after close even if the parent has not unmounted yet', async () => {
  let finish!: (value: Response) => void;
  const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetch);
  const p = props(); render(<PresetDialog {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(p.onClose).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => finish(response({ presets: [record], errors: [] })));
  expect(screen.queryByRole('option', { name: /Landscape/ })).not.toBeInTheDocument();
});

it('does not send an import after unmount while a local file read is pending', async () => {
  let finish!: (value: string) => void;
  const fetch = vi.fn().mockResolvedValueOnce(response({ presets: [], errors: [] })); vi.stubGlobal('fetch', fetch);
  const ui = render(<PresetDialog {...props()} />);
  await waitFor(() => expect(screen.queryByText('Loading presets…')).not.toBeInTheDocument());
  fireEvent.change(screen.getByLabelText('Import preset'), { target: { files: [{ size: 200, text: () => new Promise(resolve => { finish = resolve; }) }] } });
  ui.unmount(); await act(async () => finish(JSON.stringify(portable))); expect(fetch).toHaveBeenCalledTimes(1);
});
