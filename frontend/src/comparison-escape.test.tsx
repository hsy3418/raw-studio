import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { Editor } from './editor';
import { api } from './api';
import { defaults, type ImageRecord } from './types';
import './test/dialog';

// Keep App, Comparison, and both document listeners real. Only I/O is stubbed.
const photo = (id: string): ImageRecord => ({ id, filename: `${id}.CR2`, width: 100, height: 80,
  is_raw: true, created_at: '2026-01-01', adjustments: defaults() });
let editor: Editor;
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value) });
  localStorage.setItem('raw-studio.library-view', JSON.stringify({ workspace: 'library', sort: 'filename', direction: 'asc' }));
  const load = Editor.prototype.load;
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor) { editor = this; return load.call(this); });
  vi.spyOn(api, 'list').mockResolvedValue([photo('a'), photo('b')]);
  vi.spyOn(api, 'health').mockResolvedValue({ status: 'ok', raw_supported: true, version: 'test' });
  vi.spyOn(api, 'preview').mockResolvedValue({ image: 'data:image/jpeg;base64,YQ==', width: 100, height: 80,
    histogram: { red: [], green: [], blue: [], luminance: [] }, clipping: { shadows: 0, highlights: 0 } });
  vi.spyOn(api, 'save').mockImplementation(async (id, adjustments) => ({ ...photo(id), adjustments: structuredClone(adjustments) }));
});
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function comparePair(dirty = false) {
  render(<App />);
  await screen.findByText('a.CR2');
  if (dirty) act(() => editor.change({ exposure: 2 }));
  fireEvent.click(screen.getByRole('button', { name: /a\.CR2/ }));
  fireEvent.click(screen.getByRole('button', { name: /b\.CR2/ }), { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Compare selected' }));
  // These controls/viewports belong to the real Comparison, not a boundary mock.
  expect(screen.getByRole('checkbox', { name: 'Link pan and zoom' })).toBeChecked();
  expect(screen.getAllByTestId('comparison-viewport')).toHaveLength(2);
  return screen.getByRole('region', { name: 'Photo comparison' });
}
function escape(target: EventTarget, init: KeyboardEventInit = {}, prevented = false) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
  if (prevented) event.preventDefault();
  act(() => { target.dispatchEvent(event); });
  return event;
}

it.each(['repeat', 'isComposing', 'shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const)(
  'neither real document listener closes comparison for %s Escape', async flag => {
    const region = await comparePair();
    const event = escape(screen.getAllByTestId('comparison-viewport')[0], { [flag]: true });
    expect(region).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(false);
  },
);

it.each(['input', 'textarea', 'select', 'contenteditable', 'inherited contenteditable'])(
  'neither real document listener closes comparison while typing in %s', async kind => {
    const region = await comparePair();
    const control = document.createElement(kind.includes('contenteditable') ? 'div' : kind);
    if (kind.includes('contenteditable')) control.setAttribute('contenteditable', 'true');
    const target = kind === 'inherited contenteditable' ? control.appendChild(document.createElement('span')) : control;
    region.append(control);
    const event = escape(target);
    expect(region).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(false);
  },
);

it.each(['native', 'role', 'aria-modal'])(
  'neither real document listener consumes a nested %s dialog Escape', async kind => {
    const region = await comparePair();
    const dialog = document.createElement(kind === 'native' ? 'dialog' : 'div');
    if (kind === 'native') dialog.setAttribute('open', '');
    if (kind === 'role') dialog.setAttribute('role', 'dialog');
    if (kind === 'aria-modal') dialog.setAttribute('aria-modal', 'true');
    const target = dialog.appendChild(document.createElement('button'));
    region.append(dialog);
    const event = escape(target);
    expect(region).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(false);
    const outside = escape(region);
    expect(region).toBeInTheDocument();
    expect(outside.defaultPrevented).toBe(false);
  },
);

it('neither real document listener closes comparison for an already prevented Escape', async () => {
  const region = await comparePair();
  const event = escape(region, {}, true);
  expect(region).toBeInTheDocument();
  expect(event.defaultPrevented).toBe(true);
});

it('ordinary Escape is consumed once and restores focus to Compare selected', async () => {
  const region = await comparePair();
  const viewport = screen.getAllByTestId('comparison-viewport')[0];
  viewport.focus();
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  const consume = vi.spyOn(event, 'preventDefault');
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  act(() => { viewport.dispatchEvent(event); });
  expect(region).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Photo library' })).toBeVisible();
  expect(event.defaultPrevented).toBe(true);
  expect(consume).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Compare selected' })).toHaveFocus();
});

it('App cannot bypass the disabled close during a real Comparison Edit awaiting save', async () => {
  const region = await comparePair(true);
  let fail!: (error: Error) => void;
  vi.mocked(api.save).mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit right' }));
  const back = screen.getByRole('button', { name: 'Back to Library' });
  expect(api.save).toHaveBeenCalledOnce();
  expect(back).toBeDisabled();
  fireEvent.click(back);
  const event = escape(region);
  // Settle the real Editor operation even if a guard assertion fails below.
  const remainedOpen = region.isConnected;
  await act(async () => { fail(new Error('Disk full')); });
  expect(remainedOpen).toBe(true);
  expect(event.defaultPrevented).toBe(false);
  expect(region).toBeInTheDocument();
  expect(back).toBeEnabled();
  expect(editor.getSnapshot().selectedId).toBe('a');
  expect(editor.getSnapshot().adjustments!.exposure).toBe(2);
  expect(escape(region).defaultPrevented).toBe(true);
  expect(region).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compare selected' })).toHaveFocus();
});
