import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Editor } from './editor';
import { mergeAdmissionBlocked, useMergeSeed, type MergeSeedProps } from './merge-seed';
import { defaults, type ImageRecord } from './types';

const photo = (id: string): ImageRecord => ({ id, filename: `${id}.png`, width: 100, height: 80, is_raw: false, created_at: '', adjustments: defaults() });
const images = [photo('a'), photo('b'), photo('hidden'), { ...photo('derived'), kind: 'hdr' as const }];

describe('merge action snapshots', () => {
  it('copies ordered IDs, reference and scope once rather than tracking mutable props', () => {
    const seed: MergeSeedProps = { initialIds: ['b', 'a'], initialReferenceId: 'a', candidateIds: ['a', 'b'] };
    const { result, rerender } = renderHook(({ props }) => useMergeSeed(images, props), { initialProps: { props: seed } });
    seed.initialIds!.splice(0, 2, 'hidden');
    seed.candidateIds!.push('hidden');
    seed.initialReferenceId = 'hidden';
    rerender({ props: seed });
    expect(result.current.ids).toEqual(['b', 'a']);
    expect(result.current.reference).toBe('a');
    expect(result.current.originals.map(image => image.id)).toEqual(['a', 'b']);
    act(() => { result.current.setIds(['a']); result.current.setReference('a'); });
    rerender({ props: { initialIds: ['b'], initialReferenceId: 'b', candidateIds: ['b'] } });
    expect(result.current.ids).toEqual(['a']);
    expect(result.current.reference).toBe('a');
  });

  it('preserves invalid and oversized source IDs verbatim for dialog validation', () => {
    const ids = ['missing', 'derived', 'hidden', 'a', 'a', ...Array.from({ length: 13 }, (_, index) => `extra-${index}`)];
    const { result } = renderHook(() => useMergeSeed(images, { initialIds: ids, candidateIds: ['a'] }));
    expect(result.current.ids).toEqual(ids);
    expect(result.current.reference).toBe('missing');
    expect(result.current.originals.map(image => image.id)).toEqual(['a']);
  });

  it('never expands an explicitly empty scope on rerender', () => {
    const { result, rerender } = renderHook(({ props }) => useMergeSeed(images, props), { initialProps: { props: { candidateIds: [] } as MergeSeedProps } });
    expect(result.current.originals).toEqual([]);
    rerender({ props: {} });
    expect(result.current.originals).toEqual([]);
  });

  it('retains legacy empty selection and all originals without seed props', () => {
    const { result } = renderHook(() => useMergeSeed(images, {}));
    expect(result.current.ids).toEqual([]);
    expect(result.current.reference).toBe('');
    expect(result.current.originals.map(image => image.id)).toEqual(['a', 'b', 'hidden']);
  });

  it.each([undefined, null, 'missing'])('falls back to first ordered ID for reference %s', initialReferenceId => {
    const { result } = renderHook(() => useMergeSeed(images, { initialIds: ['b', 'a'], initialReferenceId }));
    expect(result.current.reference).toBe('b');
  });

  it('refreshes catalog availability without dropping IDs or changing the reference', () => {
    const { result, rerender } = renderHook(({ catalog }) => useMergeSeed(catalog, { initialIds: ['b', 'a'], initialReferenceId: 'b', candidateIds: ['a', 'b'] }), { initialProps: { catalog: images } });
    rerender({ catalog: images.filter(image => image.id !== 'b') });
    expect(result.current.originals.map(image => image.id)).toEqual(['a']);
    expect(result.current.ids).toEqual(['b', 'a']);
    expect(result.current.reference).toBe('b');
    rerender({ catalog: images });
    expect(result.current.originals.map(image => image.id)).toEqual(['a', 'b']);
    expect(result.current.ids).toEqual(['b', 'a']);
  });
});

describe('merge admission', () => {
  it.each(['hdr', 'focus', 'noise'] as const)('blocks %s queued/running status but releases terminal jobs', mode => {
    const state = { ...new Editor().getSnapshot(), loading: false };
    for (const status of ['queued', 'running', 'failed', 'cancelled', 'succeeded'] as const) {
      const job = { id: 'job', status, progress: 0, stage: 'Processing', result_id: null, error: null };
      expect(mergeAdmissionBlocked({ ...state, [`${mode}Job`]: job })).toBe(status === 'queued' || status === 'running');
    }
  });

  it.each(['loading', 'hdrBusy', 'focusBusy', 'noiseBusy'] as const)('blocks %s before a job exists', flag => {
    const state = { ...new Editor().getSnapshot(), loading: false };
    expect(mergeAdmissionBlocked(state)).toBe(false);
    expect(mergeAdmissionBlocked({ ...state, [flag]: true })).toBe(true);
  });
});
