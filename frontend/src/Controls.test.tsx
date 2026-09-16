import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Controls } from './Controls';
import { defaults } from './types';

it('progressively discloses Light, Color and Levels with native summaries', () => {
  const { container, rerender } = render(<Controls adjustments={defaults()} disabled={false} onChange={vi.fn()} />);
  expect(container.querySelectorAll('details')).toHaveLength(3);
  const light = screen.getByText('Light', { selector: 'summary' }).parentElement!;
  const color = screen.getByText('Color', { selector: 'summary' }).parentElement!;
  const levels = screen.getByText('Levels', { selector: 'summary' }).parentElement!;
  expect(light.tagName).toBe('DETAILS');
  expect(light).toHaveAttribute('open');
  expect(color).not.toHaveAttribute('open');
  expect(levels).not.toHaveAttribute('open');
  expect(screen.getByLabelText('Exposure')).toBeVisible();
  expect(screen.getByLabelText('Tint')).not.toBeVisible();
  expect(screen.getByLabelText('Gamma')).not.toBeVisible();
  const picker = screen.getByText('Pick white balance');
  expect(color).toContainElement(picker);
  expect(picker).not.toBeVisible();
  fireEvent.click(screen.getByText('Color', { selector: 'summary' }));
  fireEvent.click(screen.getByText('Levels', { selector: 'summary' }));
  fireEvent.click(screen.getByText('Light', { selector: 'summary' }));
  expect(screen.getByLabelText('Tint')).toBeVisible();
  expect(screen.getByLabelText('Gamma')).toBeVisible();
  expect(picker).toBeVisible();
  rerender(<Controls adjustments={{ ...defaults(), exposure: 1, tint: 12 }} disabled={false} onChange={vi.fn()} />);
  expect(screen.getByText('Color', { selector: 'summary' }).parentElement).toBe(color);
  expect(color).toHaveAttribute('open');
  expect(levels).toHaveAttribute('open');
  expect(light).not.toHaveAttribute('open');
  expect(screen.getByLabelText('Tint')).toHaveValue('12');
});

it('names relative temperature Warmth while retaining its numeric range and API key', () => {
  const change = vi.fn();
  render(<Controls adjustments={{ ...defaults(), temperature: 17 }} disabled={false} onChange={change} />);
  fireEvent.click(screen.getByText('Color', { selector: 'summary' }));
  const slider = screen.getByRole('slider', { name: 'Warmth' });
  const numeric = screen.getByRole('spinbutton', { name: 'Warmth value' });
  expect(slider).toHaveValue('17');
  expect(numeric).toHaveValue(17);
  for (const control of [slider, numeric]) {
    expect(control).toHaveAttribute('min', '-100');
    expect(control).toHaveAttribute('max', '100');
    expect(control).toHaveAttribute('step', '1');
  }
  fireEvent.change(slider, { target: { value: '-30' } });
  expect(change).toHaveBeenLastCalledWith({ temperature: -30 });
  fireEvent.change(numeric, { target: { value: '45' } });
  expect(change).toHaveBeenCalledTimes(1);
  fireEvent.blur(numeric);
  expect(change).toHaveBeenCalledTimes(2);
  expect(change).toHaveBeenLastCalledWith({ temperature: 45 });
  expect(screen.queryByText(/Temperature/)).not.toBeInTheDocument();
  expect(screen.getByText(/Relative warmth.*not Kelvin/)).toBeVisible();
});

it('keeps white-balance picking and isolated reset inside Color', () => {
  const change = vi.fn();
  const pick = vi.fn();
  render(<Controls adjustments={{ ...defaults(), white_balance_red: 1.25, white_balance_blue: 0.8, temperature: 20, tint: -10 }} disabled={false} onChange={change} onPickWhiteBalance={pick} />);
  fireEvent.click(screen.getByText('Color', { selector: 'summary' }));
  expect(screen.getByLabelText('White balance correction')).toHaveTextContent('Red 1.250 · Green 1.000 · Blue 0.800');
  fireEvent.click(screen.getByRole('button', { name: 'Pick white balance' }));
  expect(pick).toHaveBeenCalledTimes(1);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reset white balance' }));
  expect(change).toHaveBeenCalledExactlyOnceWith({ white_balance_red: 1, white_balance_blue: 1 });
  expect(screen.getByRole('spinbutton', { name: 'Warmth value' })).toHaveValue(20);
  expect(screen.getByRole('spinbutton', { name: 'Tint value' })).toHaveValue(-10);
});

it('preserves Levels ranges and disabled editing after opening disclosures', () => {
  const change = vi.fn();
  const { rerender } = render(<Controls adjustments={null} disabled={false} onChange={change} />);
  fireEvent.click(screen.getByText('Levels', { selector: 'summary' }));
  for (const [name, key, min, max, step, value] of [
    ['Black point', 'black_point', '0', '0.49', '0.005', '0.125'],
    ['White point', 'white_point', '0.51', '1', '0.005', '0.875'],
    ['Gamma', 'gamma', '0.2', '3', '0.01', '1.25'],
  ]) {
    const slider = screen.getByRole('slider', { name });
    expect(slider).toHaveAttribute('min', min);
    expect(slider).toHaveAttribute('max', max);
    expect(slider).toHaveAttribute('step', step);
    fireEvent.change(slider, { target: { value } });
    expect(change).toHaveBeenLastCalledWith({ [key]: Number(value) });
  }
  rerender(<Controls adjustments={null} disabled onChange={change} onPickWhiteBalance={vi.fn()} />);
  fireEvent.click(screen.getByText('Color', { selector: 'summary' }));
  for (const control of [...screen.getAllByRole('slider'), ...screen.getAllByRole('spinbutton'), ...screen.getAllByRole('button')]) {
    expect(control).toBeDisabled();
  }
});

it('exposes Highlights and Shadows sliders and numeric controls with signed tonal ranges', () => {
  const change = vi.fn();
  render(<Controls adjustments={defaults()} disabled={false} onChange={change} />);
  for (const name of ['Highlights', 'Shadows']) {
    const slider = screen.getByRole('slider', { name });
    expect(slider).toHaveValue('0'); expect(slider).toHaveAttribute('min', '-100'); expect(slider).toHaveAttribute('max', '100');
    fireEvent.change(slider, { target: { value: '-30' } });
    expect(change).toHaveBeenLastCalledWith({ [name.toLowerCase()]: -30 });
    const input = screen.getByRole('spinbutton', { name: `${name} value` });
    fireEvent.change(input, { target: { value: '45' } }); fireEvent.blur(input);
    expect(change).toHaveBeenLastCalledWith({ [name.toLowerCase()]: 45 });
  }
  fireEvent.click(screen.getByText('Color', { selector: 'summary' }));
  expect(screen.getByRole('slider', { name: 'Warmth' })).toBeEnabled();
  expect(screen.getByText(/not Kelvin/)).toBeVisible();
});
