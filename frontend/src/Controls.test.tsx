import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Controls } from './Controls';
import { defaults } from './types';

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
  expect(screen.getByRole('slider', { name: 'Temperature' })).toBeEnabled();
  expect(screen.getByText(/not Kelvin/)).toBeVisible();
});
