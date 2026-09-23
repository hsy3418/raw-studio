import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { ExportDialog } from './ExportDialog';
import { defaultExportSettings } from './export-settings';
import type { ExportTarget } from './export-types';
import { defaults } from './types';
import './test/dialog';

const target = (filename = 'Landscape.CR2', image_id = filename): ExportTarget => ({ image_id, filename, expected_generation: null, width: 6000, height: 4000, current_adjustments: defaults(), saved_adjustments: defaults(), current_unsaved: true });
const props = (targets = [target()]) => ({ targets, busy: false, error: null, onPrepare: vi.fn(), onClose: vi.fn() });
beforeEach(() => localStorage.clear());

it('applies visible output presets while saved/current source changes recalculate every captured target', async () => {
  const a = target(); a.current_adjustments.frame!.rotation = 90;
  a.current_adjustments.frame!.crop = { x: 0, y: 0, width: .5, height: .5 };
  const p = props([a, { ...target('landscape.png'), current_unsaved: false }]);
  render(<ExportDialog {...p} />);
  expect(screen.getByText('2 photographs')).toBeVisible();
  expect(screen.getByText('2000 × 3000 px')).toBeVisible();
  const user = userEvent.setup();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Output preset' }), 'web-jpeg');
  expect(screen.getByRole('combobox', { name: 'File format' })).toHaveValue('jpeg');
  expect(screen.getByRole('spinbutton', { name: 'JPEG quality' })).toHaveValue(85);
  expect(screen.getByRole('combobox', { name: 'Resize' })).toHaveValue('long_edge');
  expect(screen.getByRole('spinbutton', { name: 'Long edge' })).toHaveValue(2048);
  expect(screen.getByText('1365 × 2048 px')).toBeVisible();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Edits to export' }), 'saved');
  expect(screen.getAllByText('2048 × 1365 px')).toHaveLength(2);
  expect(screen.queryByText('Current unsaved edits')).not.toBeInTheDocument();
  expect(screen.getByText('landscape-edited-2.jpg')).toBeVisible();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Output preset' }), 'full-png');
  expect(screen.getByRole('combobox', { name: 'File format' })).toHaveValue('png');
  expect(screen.getByRole('spinbutton', { name: 'JPEG quality' })).toBeDisabled();
  expect(screen.getAllByText('6000 × 4000 px')).toHaveLength(2);
  expect(screen.getByText('landscape-edited-2.png')).toBeVisible();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Output preset' }), 'full-jpeg');
  expect(screen.getByRole('spinbutton', { name: 'JPEG quality' })).toHaveValue(95);
  await user.click(screen.getByRole('button', { name: 'Prepare export' }));
  expect(p.onPrepare).toHaveBeenCalledExactlyOnceWith(defaultExportSettings(), 'saved');
  expect(a.current_adjustments.frame!.rotation).toBe(90);
});

it('blocks invalid numeric drafts and empty targets without crashing or preparing, and submits only once', async () => {
  const p = props(); const ui = render(<ExportDialog {...p} />); const user = userEvent.setup();
  const quality = screen.getByRole('spinbutton', { name: 'JPEG quality' });
  for (const value of ['', '0', '101', '1.5']) {
    fireEvent.change(quality, { target: { value } });
    expect(quality).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
  }
  fireEvent.change(quality, { target: { value: '92' } });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Resize' }), 'fit_box');
  const width = screen.getByRole('spinbutton', { name: 'Maximum width' });
  fireEvent.change(width, { target: { value: '' } });
  expect(width).toHaveValue(null);
  expect(screen.getByText(/Enter whole numbers/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
  fireEvent.change(width, { target: { value: '1500' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum height' }), { target: { value: '500' } });
  expect(screen.getByText('750 × 500 px')).toBeVisible();
  expect(p.onPrepare).not.toHaveBeenCalled();
  const prepare = screen.getByRole('button', { name: 'Prepare export' });
  fireEvent.click(prepare); fireEvent.click(prepare);
  expect(p.onPrepare).toHaveBeenCalledExactlyOnceWith({ ...defaultExportSettings(), quality: 92, resize: { mode: 'fit_box', width: 1500, height: 500 } }, 'current');
  ui.unmount();
  render(<ExportDialog {...props([])} />);
  expect(screen.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
});

it('keeps all 200 names keyboard-scrollable beneath the safe header and allows Escape during capture', async () => {
  const p = props(Array.from({ length: 200 }, (_, index) => target(`photo-${index}.CR2`)));
  const ui = render(<ExportDialog {...p} busy />);
  const list = screen.getByRole('list', { name: 'Export photographs' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(200);
  expect(within(list).getByText('photo-199.CR2')).toBeInTheDocument();
  expect(list).toHaveAttribute('tabindex', '0');
  expect(screen.getByRole('button', { name: 'Cancel' }).closest('.export-body')).toBeNull();
  expect(screen.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
  await userEvent.setup().tab(); expect(list).toHaveFocus();
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(p.onClose).toHaveBeenCalledOnce(); expect(p.onPrepare).not.toHaveBeenCalled();
  ui.unmount();
  render(<ExportDialog {...props([...p.targets, target('too-many.CR2')])} />);
  expect(screen.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
  expect(screen.getByText(/Choose 1–200 photographs/)).toBeVisible();
});

it('labels default and remembered presets accurately, allows ordinary edits, and never remembers targets or edit source', async () => {
  const p = props(); const ui = render(<ExportDialog {...p} />); const user = userEvent.setup();
  expect(screen.getByRole('combobox', { name: 'Output preset' })).toHaveValue('full-jpeg');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Output preset' }), 'web-jpeg');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Edits to export' }), 'saved');
  await user.click(screen.getByRole('button', { name: 'Prepare export' }));
  ui.unmount();
  render(<ExportDialog {...props([target('New.CR2')])} />);
  expect(screen.getByRole('combobox', { name: 'Output preset' })).toHaveValue('web-jpeg');
  expect(screen.getByRole('combobox', { name: 'Edits to export' })).toHaveValue('current');
  expect(screen.getByText('New.CR2')).toBeVisible(); expect(screen.queryByText('Landscape.CR2')).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'JPEG quality' }), { target: { value: '80' } });
  expect(screen.getByRole('combobox', { name: 'Output preset' })).toHaveValue('');
  expect(screen.getByRole('spinbutton', { name: 'Long edge' })).toHaveValue(2048);
});

it('recovers a disabled JPEG-quality draft when choosing PNG and keeps export errors explicit', async () => {
  const p = props(); const ui = render(<ExportDialog {...p} />); const user = userEvent.setup();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'JPEG quality' }), { target: { value: '' } });
  await user.selectOptions(screen.getByRole('combobox', { name: 'File format' }), 'png');
  expect(screen.getByRole('spinbutton', { name: 'JPEG quality' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Prepare export' })).toBeEnabled();
  expect(screen.getByText('Landscape-edited.png')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export' }));
  ui.rerender(<ExportDialog {...p} busy />);
  ui.rerender(<ExportDialog {...p} error="Service rejected export; unsaved edits remain" />);
  expect(screen.getByRole('alert')).toHaveTextContent('Service rejected export; unsaved edits remain');
  expect(screen.getByRole('button', { name: 'Prepare export' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'File format' })).toHaveValue('png');
  expect(screen.getByText('Current unsaved edits')).toBeVisible();
  expect(p.onPrepare).toHaveBeenCalledExactlyOnceWith({ ...defaultExportSettings(), format: 'png' }, 'current');
});

it('prepares one explicitly named current-unsaved photo with visible defaults and safe initial Cancel', () => {
  const p = props(); Object.freeze(p.targets); Object.freeze(p.targets[0]);
  render(<ExportDialog {...p} />);
  expect(screen.getByRole('dialog', { name: 'Export photographs' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(screen.getByText('1 photograph')).toBeVisible();
  const list = screen.getByRole('list', { name: 'Export photographs' });
  expect(within(list).getByText('Landscape.CR2')).toBeVisible();
  expect(within(list).getByText('Landscape-edited.jpg')).toBeVisible();
  expect(within(list).getByText('6000 × 4000 px')).toBeVisible();
  expect(within(list).getByText('Current unsaved edits')).toBeVisible();
  expect(screen.getByText(/8-bit sRGB/)).toHaveTextContent(/embedded profile.*EXIF.*GPS.*stripped/);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export' }));
  expect(p.onPrepare).toHaveBeenCalledExactlyOnceWith(defaultExportSettings(), 'current');
});
