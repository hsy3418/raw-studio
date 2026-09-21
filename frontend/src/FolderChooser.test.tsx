import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FolderChooser } from './FolderChooser';
import { api } from './api';
import type { FolderBrowserListing, FolderPlace, FolderRoot } from './types';
import './test/dialog';

const home: FolderPlace = { id: 'home', name: 'Home', path: '/home/user' };
const pictures: FolderPlace = { id: 'pictures', name: 'Pictures', path: '/home/user/Pictures' };
const drives: FolderPlace = { id: 'drives', name: 'Drives', path: '/Volumes' };
const root: FolderRoot = { id: 'disk', name: 'Shoot', path: '/home/user/Pictures/Shoot', status: 'online' };
const listing = (place = home, directory = '', total = 1): FolderBrowserListing => ({ place, directory, total, entries: [{ name: 'Shoot', directory: directory ? `${directory}/Shoot` : 'Shoot' }], truncated: false, skipped_unsupported_names: 0 });
function setup() {
  vi.spyOn(api, 'folderPlaces').mockResolvedValue({ places: [home, pictures, drives] });
  vi.spyOn(api, 'folderBrowserEntries').mockImplementation(async (id, directory) => listing([home, pictures, drives].find(place => place.id === id), directory));
  const register = vi.spyOn(api, 'registerFolder').mockResolvedValue(root);
  const onRegistered = vi.fn(); const onClose = vi.fn();
  const mounted = render(<FolderChooser onRegistered={onRegistered} onClose={onClose} />);
  return { register, onRegistered, onClose, mounted };
}
it('clamps a shortened directory pagination response and only registers the currently displayed directory', async () => {
  const { register, onRegistered } = setup();
  let total = 49;
  vi.mocked(api.folderBrowserEntries).mockImplementation(async (id, directory) => listing(home, directory, total));
  await screen.findByRole('button', { name: 'Open folder Shoot' });
  total = 1;
  fireEvent.click(screen.getByRole('button', { name: 'Next folders' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Previous folders' })).toBeDisabled());
  expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
  expect(api.folderBrowserEntries).toHaveBeenLastCalledWith('home', '', 0, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
  await waitFor(() => expect(onRegistered).toHaveBeenCalledWith(root));
  expect(register).toHaveBeenCalledWith('home', '', expect.any(AbortSignal));
});
it.each(['Cancel', 'Escape', 'Close dialog'])('ignores stale place and directory responses that ignore abort and allows %s before registration', async action => {
  const { register, onClose } = setup();
  await screen.findByRole('button', { name: 'Open folder Shoot' });
  let finish!: (value: FolderBrowserListing) => void;
  vi.mocked(api.folderBrowserEntries).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Folder places' })).getByRole('button', { name: 'Pictures' }));
  const signal = vi.mocked(api.folderBrowserEntries).mock.calls.at(-1)![3]!;
  fireEvent.click(screen.getByRole('button', { name: 'Drives' }));
  await screen.findByRole('button', { name: 'Open folder Shoot' });
  await act(async () => { finish({ ...listing(pictures), entries: [{ name: 'Obsolete', directory: 'Obsolete' }] }); });
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole('button', { name: 'Open folder Obsolete' })).not.toBeInTheDocument();
  const manual = vi.spyOn(api, 'addFolder');
  fireEvent.click(screen.getByText('Advanced path'));
  fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Volumes/Drive/Shoot' } });
  if (action === 'Escape') fireEvent(screen.getByRole('dialog'), new Event('cancel', { bubbles: true, cancelable: true }));
  else fireEvent.click(screen.getByRole('button', { name: action }));
  expect(onClose).toHaveBeenCalledOnce(); expect(register).not.toHaveBeenCalled(); expect(manual).not.toHaveBeenCalled();
});
it.each(['chooser', 'manual'])('ignores late %s registration after genuine unmount', async mode => {
  const { onRegistered, onClose, mounted } = setup();
  await screen.findByRole('button', { name: 'Open folder Shoot' });
  let finish!: (root: FolderRoot) => void;
  const pending = new Promise<FolderRoot>(resolve => { finish = resolve; });
  vi.mocked(api.registerFolder).mockReturnValue(pending);
  const manual = vi.spyOn(api, 'addFolder').mockReturnValue(pending);
  if (mode === 'manual') {
    fireEvent.click(screen.getByText('Advanced path'));
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Volumes/Drive/街 #1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    expect(manual).toHaveBeenCalledWith('/Volumes/Drive/街 #1', expect.any(AbortSignal));
  } else fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
  const signal = mode === 'manual' ? manual.mock.calls[0][1]! : vi.mocked(api.registerFolder).mock.calls[0][2]!;
  mounted.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { finish(root); });
  expect(onClose).not.toHaveBeenCalled(); expect(onRegistered).not.toHaveBeenCalled();
});

it.each([
  ['chooser', 'Cancel'], ['chooser', 'Escape'], ['chooser', 'Close dialog'],
  ['manual', 'Cancel'], ['manual', 'Escape'], ['manual', 'Close dialog'],
])('locks %s registration against %s while its nonrollbackable POST is in flight', async (mode, action) => {
  const { onRegistered, onClose, register } = setup();
  await screen.findByRole('button', { name: 'Open folder Shoot' });
  let finish!: (root: FolderRoot) => void;
  const pending = new Promise<FolderRoot>(resolve => { finish = resolve; });
  register.mockReturnValue(pending);
  const manual = vi.spyOn(api, 'addFolder').mockReturnValue(pending);
  if (mode === 'manual') {
    fireEvent.click(screen.getByText('Advanced path'));
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Volumes/Drive/Shoot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    expect(manual).toHaveBeenCalledOnce();
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    expect(register).toHaveBeenCalledOnce();
  }
  const signal = mode === 'manual' ? manual.mock.calls[0][1]! : register.mock.calls[0][2]!;
  const dialog = screen.getByRole('dialog', { name: 'Choose disk folder' });
  if (action === 'Escape') {
    // Native Escape dispatches cancel; jsdom does not implement that default action.
    const cancel = new Event('cancel', { bubbles: true, cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
  } else {
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    fireEvent.click(button);
  }
  expect(onClose).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  expect(dialog).toHaveAttribute('open');
  expect(onRegistered).not.toHaveBeenCalled();
  await act(async () => { finish(root); });
  expect(onRegistered).toHaveBeenCalledExactlyOnceWith(root);
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Close dialog' })).toBeEnabled();
});
it('retries directory permission errors without implicitly authorizing any directory', async () => {
  const { register } = setup();
  // The first request was already sent; fail its directory listing instead.
  vi.mocked(api.folderBrowserEntries).mockRejectedValueOnce(new Error('Permission denied. Choose another folder.'));
  await screen.findByText('Permission denied. Choose another folder.');
  expect(screen.getByRole('button', { name: 'Use this folder' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry folder chooser' }));
  await screen.findByRole('button', { name: 'Open folder Shoot' });
  expect(register).not.toHaveBeenCalled();
});
