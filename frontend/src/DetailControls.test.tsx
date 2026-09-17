import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { DetailControls } from './DetailControls';

const controls = [['luminance', 'Luminance noise reduction'], ['color', 'Color noise reduction'], ['sharpening', 'Sharpening']] as const;

it('discloses single-photo limitations and full-resolution judging guidance with native keyboard interaction', async () => {
  const user = userEvent.setup();
  render(<DetailControls disabled={false} onChange={vi.fn()} />);
  const summary = screen.getByText('Noise & sharpening', { selector: 'summary' });
  expect(summary.parentElement).not.toHaveAttribute('open');
  expect(screen.getByLabelText('Sharpening')).not.toBeVisible();
  await user.tab(); expect(summary).toHaveFocus();
  // jsdom does not implement native summary Enter activation; browser coverage owns that behavior.
  await user.click(summary);
  expect(summary.parentElement).toHaveAttribute('open');
  expect(screen.getByText(/single.photo.*not.*multi.frame stacking/i)).toBeVisible();
  expect(screen.getByText(/Fit.*reduced.*approximate.*100%/i)).toBeVisible();
  expect(screen.getByText(/texture.*halos/i)).toBeVisible();
});

it.each(controls)('changes only %s with accessible bounded slider and numeric controls', (key, label) => {
  const onChange = vi.fn();
  const detail = Object.freeze({ luminance: 12, color: 23, sharpening: 34 });
  render(<DetailControls detail={detail} disabled={false} onChange={onChange} />);
  fireEvent.click(screen.getByText('Noise & sharpening'));
  const slider = screen.getByRole('slider', { name: label });
  const number = screen.getByRole('spinbutton', { name: `${label} value` });
  expect(slider).toHaveValue(String(detail[key])); expect(number).toHaveValue(detail[key]);
  for (const input of [slider, number]) {
    expect(input).toHaveAttribute('min', '0'); expect(input).toHaveAttribute('max', '100'); expect(input).toHaveAttribute('step', '1');
  }
  fireEvent.change(slider, { target: { value: '56' } });
  expect(onChange).toHaveBeenLastCalledWith({ ...detail, [key]: 56 });
  for (const [draft, value] of [['101', 100], ['-1', 0], ['45', 45]] as const) {
    fireEvent.change(number, { target: { value: draft } }); fireEvent.blur(number);
    expect(onChange).toHaveBeenLastCalledWith({ ...detail, [key]: value });
  }
  onChange.mockClear();
  for (const draft of ['', 'not-a-number', '1e999']) {
    fireEvent.change(number, { target: { value: draft } }); fireEvent.blur(number);
    expect(number).toHaveValue(detail[key]);
  }
  expect(onChange).not.toHaveBeenCalled();
  expect(detail).toEqual({ luminance: 12, color: 23, sharpening: 34 });
});

it('does not commit a numeric draft if editing becomes disabled before blur', () => {
  const onChange = vi.fn();
  const ui = render(<DetailControls disabled={false} onChange={onChange} />);
  fireEvent.click(screen.getByText('Noise & sharpening'));
  const number = screen.getByRole('spinbutton', { name: 'Sharpening value' });
  fireEvent.change(number, { target: { value: '70' } });
  ui.rerender(<DetailControls disabled onChange={onChange} />);
  fireEvent.blur(number);
  expect(onChange).not.toHaveBeenCalled();
  expect(number).toHaveValue(0);
});

it('hydrates missing legacy detail and resets only the nested detail values', () => {
  const onChange = vi.fn();
  const ui = render(<DetailControls disabled={false} onChange={onChange} />);
  fireEvent.click(screen.getByText('Noise & sharpening'));
  for (const [, label] of controls) expect(screen.getByRole('slider', { name: label })).toHaveValue('0');
  ui.rerender(<DetailControls detail={{ luminance: 50, color: 60, sharpening: 70 }} disabled={false} onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reset detail' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ luminance: 0, color: 0, sharpening: 0 });
});

it('disables all detail editors and reset while retaining the open disclosure', async () => {
  const user = userEvent.setup(); const onChange = vi.fn();
  const ui = render(<DetailControls disabled={false} onChange={onChange} />);
  fireEvent.click(screen.getByText('Noise & sharpening'));
  ui.rerender(<DetailControls disabled onChange={onChange} />);
  for (const input of [...screen.getAllByRole('slider'), ...screen.getAllByRole('spinbutton')]) expect(input).toBeDisabled();
  const reset = screen.getByRole('button', { name: 'Reset detail' }); expect(reset).toBeDisabled();
  await user.click(reset); expect(onChange).not.toHaveBeenCalled();
});
