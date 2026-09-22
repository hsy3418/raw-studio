import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Filmstrip } from './Filmstrip';
import { Library } from './Library';
import { readLibraryView } from './library-state';
import { emptySelection } from './library-selection';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
});
import { defaults, type ImageRecord } from './types';

it.each(['Library', 'Filmstrip'])('%s labels only linked thumbnails as cached derivatives without claiming current availability', surface => {
  const base: ImageRecord = { id: 'local', filename: 'local.CR2', width: 100, height: 80, is_raw: true, created_at: '', adjustments: defaults() };
  const images: ImageRecord[] = [base, { ...base, id: 'linked', filename: 'linked.CR2', source: { kind: 'linked', folder_id: 'disk', relative_path: 'linked.CR2' } }];
  if (surface === 'Library') render(<Library autoAdvance={false} onAutoAdvance={vi.fn()} focusId={null} onFocusHandled={vi.fn()} onClassify={vi.fn()} classificationBusy={false} images={images} totalCount={2} selection={emptySelection} onClear={vi.fn()} onSelectAll={vi.fn()} onSelect={vi.fn()} onOpen={vi.fn()} busy={false} view={readLibraryView()} onViewChange={vi.fn()} />);
  else render(<Filmstrip images={images} selectedId={null} disabled={false} onSelect={vi.fn()} />);
  const card = screen.getByRole('button', { name: /linked.CR2/ });
  fireEvent.load(card.querySelector('img')!);
  expect(card).toHaveAccessibleDescription('Cached derivative · source checked on open');
  expect(within(card).getByText('Cached derivative · source checked on open')).toBeVisible();
  expect(screen.getAllByText('Cached derivative · source checked on open')).toHaveLength(1);
  expect(card.querySelector('img')).toHaveAttribute('loading', 'lazy');
});
