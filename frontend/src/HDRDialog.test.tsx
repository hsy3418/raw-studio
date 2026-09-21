// Direct dialog contract tests: no App lifecycle or API mocks.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HDRDialog } from './HDRDialog';
import { Editor, type EditorState } from './editor';
import { defaults, type ImageRecord } from './types';
import './test/dialog';

const photo = (id: string, exposure_ev = 0): ImageRecord => ({ id, filename: `${id}.png`, width: 100, height: 80, is_raw: false, created_at: '', adjustments: defaults(), exposure_ev });
const images = [photo('a', -2), photo('b', 0), photo('c', 2), photo('hidden', 3), { ...photo('derived'), kind: 'hdr' as const }];
const state = (patch: Partial<EditorState> = {}): EditorState => ({ ...new Editor().getSnapshot(), loading: false, images, ...patch });
const modes = [{ name: 'HDR', Component: HDRDialog, action: 'Merge HDR', mode: 'hdr', max: 7 }] as const;

describe.each(modes)('$name seed contract', ({ Component, action, mode, max }) => {
  it.each(['failed', 'cancelled', 'succeeded'] as const)('admits a fresh explicit action after a previous %s job', status => {
    const submit = vi.fn();
    render(<Component state={state({ [`${mode}Job`]: { id: 'old', status, stage: 'Finished', progress: 1, result_id: null, error: null } })} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} initialReferenceId="a" />);
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ image_ids: ['c', 'a'], reference_id: 'a' }));
  });

  it('clears the reference with the last deselection and uses the next chosen frame', () => {
    render(<Component state={state()} onMerge={vi.fn()} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} initialReferenceId="a" />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png' }));
    expect(screen.getByLabelText('Reference frame')).toHaveValue('c');
    fireEvent.click(screen.getByRole('checkbox', { name: 'c.png' }));
    expect(screen.getByLabelText('Reference frame')).toHaveValue('');
    expect(screen.getByRole('button', { name: action })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'b.png' }));
    expect(screen.getByLabelText('Reference frame')).toHaveValue('b');
    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png' }));
    expect(screen.getByLabelText('Reference frame')).toHaveValue('b');
    expect(screen.getByRole('button', { name: action })).toBeEnabled();
  });

  it('opens preparing progress without a catalog and waits for a cancellable job', () => {
    const submit = vi.fn();
    const cancel = vi.fn();
    const close = vi.fn();
    const props = { onMerge: submit, onCancel: cancel, onClose: close, initialIds: ['missing', 'derived'], candidateIds: [] };
    const view = render(<Component {...props} state={state({ images: [], [`${mode}Busy`]: true })} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent(/Preparing/i);
    expect(screen.getByRole('button', { name: /cancel/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Hide progress' }));
    expect(close).toHaveBeenCalledOnce();
    view.rerender(<Component {...props} state={state({ [`${mode}Busy`]: true, [`${mode}Job`]: { id: 'active', status: 'running', stage: 'Processing', progress: .4, result_id: null, error: null } })} />);
    expect(screen.getByRole('button', { name: /cancel/i })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([null, undefined, NaN, Infinity])('requires all EVs manually when selected metadata is %s', exposure_ev => {
    const submit = vi.fn();
    render(<Component state={state({ images: [photo('a', -2), { ...photo('c'), exposure_ev }] })} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} initialReferenceId="a" />);
    expect(screen.getByLabelText('Exposure EV for a.png')).toHaveValue(null);
    expect(screen.getByLabelText('Exposure EV for c.png')).toHaveValue(null);
    expect(screen.getByText(/Enter every EV manually/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Exposure EV for c.png'), { target: { value: '2' } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Exposure EV for a.png'), { target: { value: '-1' } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledExactlyOnceWith({ image_ids: ['c', 'a'], exposure_evs: [2, -1], reference_id: 'a', align: true, deghost: 'off' });
  });

  it('keeps explicitly cleared EV invalid rather than restoring metadata on polling', () => {
    const submit = vi.fn();
    const props = { onMerge: submit, onCancel: vi.fn(), onClose: vi.fn(), initialIds: ['c', 'a'] };
    const view = render(<Component {...props} state={state()} />);
    fireEvent.change(screen.getByLabelText('Exposure EV for a.png'), { target: { value: '' } });
    view.rerender(<Component {...props} state={state({ images: images.map(image => ({ ...image })) })} />);
    expect(screen.getByLabelText('Exposure EV for a.png')).toHaveValue(null);
    expect(screen.getByRole('button', { name: action })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['31', '-31', '-2', '20'])('retains seeded EV range and span rejection for manual value %s', value => {
    const submit = vi.fn();
    render(<Component state={state()} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} />);
    fireEvent.change(screen.getByLabelText('Exposure EV for c.png'), { target: { value } });
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/between/);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([{ initialIds: [] }, { initialIds: ['a'] }, { initialIds: ['a', 'a'] }])('rejects invalid count or duplicate IDs $initialIds without repairing the seed', ({ initialIds }) => {
    const submit = vi.fn();
    render(<Component state={state()} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={initialIds} />);
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(`Choose 2–${max} unique imported originals.`);
    const reference = screen.getByLabelText('Reference frame') as HTMLSelectElement;
    expect(Array.from(reference.options, option => option.value)).toEqual(['', ...new Set(initialIds)]);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['failed', 'cancelled', 'succeeded'] as const)('opens terminal %s progress without manufacturing a new action', status => {
    const submit = vi.fn();
    const close = vi.fn();
    render(<Component state={state({ [`${mode}Job`]: { id: 'finished', status, stage: 'Finished', progress: 1, result_id: null, error: status === 'failed' ? 'Source unavailable' : null }, [`${mode}Error`]: status === 'failed' ? 'Source unavailable' : null })} onMerge={submit} onCancel={vi.fn()} onClose={close} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(status === 'succeeded' ? /complete/i : new RegExp(`${status}.*Originals are unchanged`, 'i'));
    if (status === 'failed') expect(screen.getByRole('alert')).toHaveTextContent('Source unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['hdr', 'focus', 'noise'] as const)('blocks admission when a %s job becomes active before its busy flag', activeMode => {
    const submit = vi.fn();
    const props = { onMerge: submit, onCancel: vi.fn(), onClose: vi.fn(), initialIds: ['a', 'c'] };
    const view = render(<Component {...props} state={state()} />);
    expect(screen.getByRole('button', { name: action })).toBeEnabled();
    for (const status of ['queued', 'running'] as const) {
      view.rerender(<Component {...props} state={state({ [`${activeMode}Job`]: { id: 'active', status, stage: 'Processing', progress: .2, result_id: null, error: null } })} />);
      const button = screen.getByRole('button', { name: action });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([{ width: 80, height: 100 }, { width: 120, height: 80 }])('rejects oriented dimension mismatch %s without dropping sources', dimensions => {
    const submit = vi.fn();
    render(<Component state={state({ images: [photo('a', -2), { ...photo('c', 2), ...dimensions }] })} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} />);
    expect(screen.getByRole('checkbox', { name: 'a.png' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'c.png' })).toBeChecked();
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/matching oriented dimensions/i);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it('preserves manual selection, reference and options across rerenders and polling; remount seeds afresh', () => {
    const submit = vi.fn();
    const props = { onMerge: submit, onCancel: vi.fn(), onClose: vi.fn(), initialIds: ['c', 'a'], initialReferenceId: 'c', candidateIds: ['a', 'b', 'c'] };
    const view = render(<Component {...props} state={state()} />);
    fireEvent.change(screen.getByLabelText('Reference frame'), { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Align frames' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'b.png' }));
    if (mode === 'hdr') {
      fireEvent.change(screen.getByLabelText('Exposure EV for a.png'), { target: { value: '-3' } });
      fireEvent.change(screen.getByLabelText('Deghost'), { target: { value: 'reference' } });
    }
    props.initialIds.splice(0, 2, 'hidden', 'b');
    props.candidateIds.push('hidden');
    const changed = { ...props, initialReferenceId: 'b' };
    view.rerender(<Component {...changed} state={state({ [`${mode}Busy`]: true })} />);
    view.rerender(<Component {...changed} state={state()} />);
    expect(screen.queryByRole('checkbox', { name: 'hidden.png' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Reference frame')).toHaveValue('a');
    expect(screen.getByRole('checkbox', { name: 'Align frames' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'c.png' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'c.png' }));
    expect(screen.getByLabelText('Reference frame')).toHaveValue('a');
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ image_ids: ['a', 'b', 'c'], reference_id: 'a', align: false, ...(mode === 'hdr' ? { exposure_evs: [-3, 0, 2], deghost: 'reference' } : {}) }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png' }));
    expect(screen.getByLabelText('Reference frame')).toHaveValue('b');
    view.unmount();
    render(<Component {...changed} state={state()} />);
    expect(screen.getByLabelText('Reference frame')).toHaveValue('b');
    expect(screen.getByRole('checkbox', { name: 'hidden.png' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Align frames' })).toBeChecked();
  });

  it.each([undefined, null, 'not-selected'])('falls back to first ordered seed when reference is %s', initialReferenceId => {
    render(<Component state={state()} onMerge={vi.fn()} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} initialReferenceId={initialReferenceId} />);
    expect(screen.getByLabelText('Reference frame')).toHaveValue('c');
  });

  it('retains legacy empty selection and full originals when seed props are absent', () => {
    render(<Component state={state()} onMerge={vi.fn()} onCancel={vi.fn()} onClose={vi.fn()} />);
    for (const id of ['a', 'b', 'c', 'hidden']) expect(screen.getByRole('checkbox', { name: `${id}.png` })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'derived.png' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: action })).toBeDisabled();
  });

  it('never falls back to the catalog for an explicitly empty candidate scope', () => {
    render(<Component state={state()} onMerge={vi.fn()} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['a', 'c']} candidateIds={[]} />);
    expect(screen.queryByRole('checkbox', { name: 'a.png' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: action })).toBeDisabled();
    expect(screen.getByRole('button', { name: action })).toHaveAccessibleDescription(/only available imported originals/i);
  });

  it('shows an oversized seed in full and rejects it instead of clamping', () => {
    const oversized = Array.from({ length: max + 1 }, (_, i) => photo(`frame-${i}`, i));
    const submit = vi.fn();
    render(<Component state={state({ images: oversized })} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={oversized.map(image => image.id)} />);
    for (const image of oversized) expect(screen.getByRole('checkbox', { name: image.filename })).toBeChecked();
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(`Choose 2–${max} unique imported originals.`);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each((['loading', 'hdrBusy', 'focusBusy', 'noiseBusy'] as const).filter(flag => flag !== `${mode}Busy`))('blocks submission while %s', flag => {
    const submit = vi.fn();
    render(<Component state={state({ [flag]: true })} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['a', 'c']} />);
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([true, false].flatMap(busy => (['queued', 'running'] as const).flatMap(status => (['failed', 'cancelled', 'succeeded'] as const).map(terminal => ({ busy, status, terminal })))))('keeps $status progress-only through $terminal (busy=$busy)', ({ busy, status, terminal }) => {
    const submit = vi.fn();
    const cancel = vi.fn();
    const job = { id: 'job', status, progress: .4, stage: 'Processing', result_id: null, error: null };
    const props = { onMerge: submit, onCancel: cancel, onClose: vi.fn(), initialIds: ['a', 'c'], candidateIds: ['a', 'c'] };
    const view = render(<Component {...props} state={state({ [`${mode}Busy`]: busy, [`${mode}Job`]: job })} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Processing');
    if (busy) {
      fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
      expect(cancel).toHaveBeenCalledOnce();
    }
    view.rerender(<Component {...props} state={state({ [`${mode}Job`]: { ...job, status: terminal } })} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(terminal === 'succeeded' ? /complete/i : new RegExp(`${terminal}.*Originals are unchanged`, 'i'));
    expect(submit).not.toHaveBeenCalled();
  });
  it.each(['missing', 'hidden', 'derived', 'constructor'])('rejects a %s seed without silently submitting a valid subset', bad => {
    const submit = vi.fn();
    render(<Component state={state()} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a', bad]} candidateIds={['a', 'b', 'c', 'derived']} />);
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/only available imported originals/i);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects catalog removal immediately without crashing or dropping sources', () => {
    const submit = vi.fn();
    const props = { onMerge: submit, onCancel: vi.fn(), onClose: vi.fn(), initialIds: ['a', 'c'], initialReferenceId: 'c' };
    const view = render(<Component {...props} state={state()} />);
    view.rerender(<Component {...props} state={state({ images: images.filter(image => image.id !== 'c') })} />);
    const button = screen.getByRole('button', { name: action });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/only available imported originals/i);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });
  it('submits the ordered selection and primary reference within the explicit candidate scope', () => {
    const submit = vi.fn();
    const view = render(<Component state={state()} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['c', 'a']} initialReferenceId="a" candidateIds={['a', 'b', 'c', 'derived']} />);
    view.rerender(<Component state={state()} onMerge={submit} onCancel={vi.fn()} onClose={vi.fn()} initialIds={['hidden', 'b']} initialReferenceId="b" candidateIds={['hidden', 'b']} />);
    expect(screen.getByRole('checkbox', { name: 'c.png' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'a.png' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'b.png' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'hidden.png' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'derived.png' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Reference frame')).toHaveValue('a');
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ image_ids: ['c', 'a'], reference_id: 'a', align: true, exposure_evs: [2, -2] }));
  });
});
