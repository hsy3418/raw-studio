import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LensControls } from './LensControls';
import { identityLens, type LensProfiles } from './types';

const profiles = (id = 'p'): LensProfiles => ({ status: 'ready', reason: null, camera: 'Canon EOS 5D Mark III', lens: '24–105', focal_length: 50, aperture: 8, matched_profile: id, profiles: [{ id, label: `Profile ${id}`, distortion: true, vignetting: true, tca: true }] });
const response = (data: unknown) => new Response(JSON.stringify(data));
async function open() { fireEvent.click(screen.getByText('Lens corrections')); await waitFor(() => expect(fetch).toHaveBeenCalled()); }

it.each([['Distortion', 'distortion'], ['Vignetting', 'vignetting'], ['Color fringing (TCA)', 'tca']] as const)('changes only %s for an all-capable profile', async (label, key) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(profiles())));
  const onChange = vi.fn(); const lens = { ...identityLens(), profile: 'p' };
  render(<LensControls imageId="a" lens={lens} disabled={false} onChange={onChange} />);
  await open(); await screen.findByRole('option', { name: 'Profile p' });
  fireEvent.click(screen.getByRole('checkbox', { name: label }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...lens, [key]: true });
});

it.each(['success', 'error'] as const)('ignores stale lookup %s even when fetch ignores abort', async outcome => {
  let resolve!: (value: Response) => void; let reject!: (error: Error) => void;
  const fetchMock = vi.fn().mockImplementationOnce(() => new Promise<Response>((yes, no) => { resolve = yes; reject = no; })).mockResolvedValueOnce(response(profiles('b')));
  vi.stubGlobal('fetch', fetchMock); const onChange = vi.fn();
  const ui = render(<LensControls imageId="a" lens={identityLens()} disabled={false} onChange={onChange} />);
  await open();
  ui.rerender(<LensControls imageId="b" lens={identityLens()} disabled={false} onChange={onChange} />);
  await screen.findByRole('option', { name: 'Profile b' });
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => { if (outcome === 'success') resolve(response(profiles('a'))); else reject(new Error('Old failure')); });
  expect(screen.queryByRole('option', { name: 'Profile a' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Profile b' })).toBeInTheDocument();
  expect(onChange).not.toHaveBeenCalled();
});

it('keeps unsupported saved selections visible and resettable without choosing a substitute', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...profiles(), status: 'unsupported', reason: 'Merged masters have no optical coordinates.', profiles: [], matched_profile: null })));
  const onChange = vi.fn();
  render(<LensControls imageId="master" lens={{ ...identityLens(), profile: 'gone', tca: true }} disabled={false} onChange={onChange} />);
  await open(); await screen.findByText('Merged masters have no optical coordinates.');
  expect(screen.getByRole('combobox', { name: 'Lens profile' })).toHaveValue('gone');
  expect(screen.getByText(/saved profile is unavailable.*Reset lens/i)).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Lens profile' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Color fringing (TCA)' })).toBeChecked();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reset lens' })); expect(onChange).toHaveBeenCalledExactlyOnceWith(identityLens());
});

it.each([true, false])('clears unsupported corrections on profile change without enabling off flags (distortion %s)', async distortion => {
  const data = profiles('24-105');
  data.profiles.push({ id: '17-40', label: '17–40 distortion only', distortion: true, vignetting: false, tca: false });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(data)));
  const onChange = vi.fn();
  const ui = render(<LensControls imageId="a" lens={{ profile: '24-105', distortion, vignetting: true, tca: true }} disabled={false} onChange={onChange} />);
  await open(); await screen.findByRole('option', { name: '17–40 distortion only' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Lens profile' }), { target: { value: '17-40' } });
  const changed = { profile: '17-40', distortion, vignetting: false, tca: false };
  expect(onChange).toHaveBeenCalledExactlyOnceWith(changed);
  ui.rerender(<LensControls imageId="a" lens={changed} disabled={false} onChange={onChange} />);
  for (const label of ['Vignetting', 'Color fringing (TCA)']) {
    expect(screen.getByRole('checkbox', { name: label })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: label })).toBeDisabled();
  }
  expect(screen.getByRole('checkbox', { name: 'Distortion' }).matches(':checked')).toBe(distortion);
  expect(screen.getByRole('status')).toHaveTextContent('Turned off Vignetting and Color fringing (TCA): calibration unavailable for the selected profile.');
  fireEvent.change(screen.getByRole('combobox', { name: 'Lens profile' }), { target: { value: '24-105' } });
  const restored = { ...changed, profile: '24-105' };
  expect(onChange).toHaveBeenLastCalledWith(restored);
  ui.rerender(<LensControls imageId="a" lens={restored} disabled={false} onChange={onChange} />);
  expect(screen.queryByText(/Turned off/)).not.toBeInTheDocument();
});

it('makes Off / no profile an explicit all-off edit', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(profiles())));
  const onChange = vi.fn();
  render(<LensControls imageId="a" lens={{ profile: 'p', distortion: true, vignetting: true, tca: true }} disabled={false} onChange={onChange} />);
  await open(); await screen.findByRole('option', { name: 'Profile p' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Lens profile' }), { target: { value: '' } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(identityLens());
});

it('disables stale capabilities while refreshing and after a refresh failure', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(profiles())).mockRejectedValueOnce(new Error('Database unavailable')));
  render(<LensControls imageId="a" lens={{ ...identityLens(), profile: 'p' }} disabled={false} onChange={vi.fn()} />);
  await open(); await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Distortion' })).toBeEnabled());
  fireEvent.click(screen.getByText('Lens corrections'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  fireEvent.click(screen.getByText('Lens corrections'));
  await screen.findByRole('alert');
  expect(screen.getByRole('checkbox', { name: 'Distortion' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: 'Lens profile' })).toHaveValue('p');
});

it('retains an unavailable saved ID and operations after lookup failure, then retries without changing edits', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('Profile service offline')).mockResolvedValueOnce(response(profiles('saved'))));
  const onChange = vi.fn();
  render(<LensControls imageId="a" lens={{ ...identityLens(), profile: 'saved', distortion: true }} disabled={false} onChange={onChange} />);
  await open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Profile service offline');
  expect(screen.getByRole('combobox', { name: 'Lens profile' })).toHaveValue('saved');
  expect(screen.getByRole('checkbox', { name: 'Distortion' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Distortion' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reset lens' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry lens profiles' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Distortion' })).toBeEnabled());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument(); expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reset lens' })); expect(onChange).toHaveBeenCalledExactlyOnceWith(identityLens());
});
