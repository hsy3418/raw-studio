import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { CurveEditor } from './CurveEditor';
import { defaults, type Point } from './types';

function Harness({ initial = defaults().curve }: { initial?: Point[] }) {
  const [points, setPoints] = useState(initial);
  return <><CurveEditor points={points} disabled={false} onChange={setPoints} /><output data-testid="points">{JSON.stringify(points)}</output></>;
}
it('adds an editable master point, plots its value, and removes only interior points', async () => {
  const user = userEvent.setup(); render(<Harness />);
  const panel = screen.getByTestId('curve-editor');
  expect(within(panel).getByText('Master tone curve')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Add point' }));
  expect(screen.getByLabelText('Point 2 input')).toHaveValue(0.5);
  const output = screen.getByLabelText('Point 2 output');
  fireEvent.change(output, { target: { value: '0.8' } }); fireEvent.blur(output);
  expect(screen.getByTestId('points')).toHaveTextContent('"x":0.5,"y":0.8');
  expect(screen.getByRole('img', { name: 'Master tone curve graph' }).querySelector('polyline')).toHaveAttribute('points', '0,256 128,51.19999999999999 256,0');
  expect(screen.getByLabelText('Point 1 input')).toBeDisabled();
  expect(screen.getByLabelText('Point 3 input')).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Remove point 2' }));
  expect(screen.getByTestId('points')).toHaveTextContent(JSON.stringify(defaults().curve));
});
it('keeps points finite, bounded, and in strictly increasing input order', () => {
  render(<Harness initial={[{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]} />);
  const input = screen.getByLabelText('Point 2 input');
  fireEvent.change(input, { target: { value: '2' } }); fireEvent.blur(input);
  const output = screen.getByLabelText('Point 2 output');
  fireEvent.change(output, { target: { value: '' } }); fireEvent.blur(output);
  const points = JSON.parse(screen.getByTestId('points').textContent!);
  expect(points[1].x).toBeLessThan(1); expect(points[1].x).toBeGreaterThan(0);
  expect(points[1].y).toBe(0.5); expect(output).toHaveValue(0.5);
});
