import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { EditTransferDialog } from './EditTransferDialog';
import type { EditTransfer } from './edit-transfer';
import './test/dialog';

const transfer: EditTransfer = { format: 'raw-studio-edit-transfer', version: 1, categories: { exposure: { exposure: 1 }, light: { contrast: 12, highlights: 0, shadows: 0 }, white_balance: { white_balance_red: 1.2, white_balance_blue: 1.1 }, frame: { frame: { rotation: 0, straighten: 0, flip_horizontal: false, flip_vertical: false, crop: { x: 0, y: 0, width: 1, height: 1 }, aspect: 'free' } }, lens: { lens: { profile: null, distortion: false, vignetting: false, tca: false } }, hdr: { tone_mapping: 'reinhard', hdr_white_point: 4 } } };
const props = () => ({ mode: 'copy' as const, sourceLabel: 'source.CR2 — unsaved edits', transfer, targets: [], busy: false, onConfirm: vi.fn(), onClose: vi.fn() });

it('copies only explicitly selected available categories from a labelled unsaved source', () => {
  const p = props(); render(<EditTransferDialog {...p} />);
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(screen.getByText(p.sourceLabel)).toBeVisible();
  for (const name of ['Exposure', 'White balance', 'Frame', 'Lens', 'HDR tone mapping']) expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Color' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Light' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Exposure' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy selected categories' }));
  expect(p.onConfirm).toHaveBeenCalledExactlyOnceWith({ ...transfer, categories: { light: transfer.categories.light, exposure: transfer.categories.exposure } });
  expect(p.onConfirm.mock.calls[0][0].categories.light).not.toBe(transfer.categories.light);
});

it('names paste targets, disables empty choices and surfaces failed writes without discarding selection', () => {
  const p = { ...props(), mode: 'paste' as const, targets: [{ id: 'a', filename: 'a.CR2' }, { id: 'b', filename: 'b.CR2' }] };
  const ui = render(<EditTransferDialog {...p} />);
  expect(screen.getByText('2 target photos')).toBeVisible(); expect(screen.getByText('a.CR2')).toBeVisible(); expect(screen.getByText('b.CR2')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Light' })); expect(screen.getByRole('button', { name: 'Apply edits' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'White balance' }));
  ui.rerender(<EditTransferDialog {...p} busy error="Save failed; unsaved edits retained" />);
  expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
  expect(screen.getByRole('checkbox', { name: 'White balance' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'Apply edits' })).toBeDisabled(); expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); expect(p.onClose).not.toHaveBeenCalled();
  ui.rerender(<EditTransferDialog {...p} sourceLabel="other.CR2 — saved edits" />);
  expect(screen.getByRole('checkbox', { name: 'White balance' })).not.toBeChecked();
});
