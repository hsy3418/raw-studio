import { expect, it } from 'vitest';
import { reconcileSelection, selectPhotograph } from './library-selection';

it('keeps primary and anchor distinct while toggling and extending ordered ranges', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  let state = selectPhotograph({ ids: [], primaryId: null, anchorId: null }, ids, 'b');
  expect(state).toEqual({ ids: ['b'], primaryId: 'b', anchorId: 'b' });
  state = selectPhotograph(state, ids, 'd', { toggle: true });
  expect(state).toEqual({ ids: ['b', 'd'], primaryId: 'd', anchorId: 'd' });
  state = selectPhotograph(state, ids, 'a', { range: true });
  expect(state).toEqual({ ids: ['a', 'b', 'c', 'd'], primaryId: 'a', anchorId: 'd' });
  state = selectPhotograph(state, ids, 'e', { focusOnly: true });
  expect(state).toEqual({ ids: ['a', 'b', 'c', 'd'], primaryId: 'e', anchorId: 'd' });
  state = selectPhotograph(state, ids, 'b', { range: true });
  expect(state.ids).toEqual(['b', 'c', 'd']);
});

it('synchronously excludes hidden or deleted IDs, orders actions, and resets query range anchors', () => {
  const state = { ids: ['a', 'b', 'c', 'deleted'], primaryId: 'a', anchorId: 'b' };
  expect(reconcileSelection(state, ['c', 'b'], true)).toEqual({ ids: ['c', 'b'], primaryId: null, anchorId: null });
  expect(reconcileSelection(state, ['c', 'b'], false)).toEqual({ ids: ['c', 'b'], primaryId: null, anchorId: 'b' });
  expect(state.ids).toEqual(['a', 'b', 'c', 'deleted']);
});
