import { render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { PresetDialog } from './PresetDialog';
import './test/dialog';

const css = readFileSync('src/EditReuse.css', 'utf8');
it('anchors the left-edge menu without clipping its labels', () => {
  expect(css).toMatch(/\[role="menu"\]\s*\{[^}]*left:\s*0/);
});
it('keeps foreground reuse controls outside the scrolling results list and page flow', () => {
  expect(css).toMatch(/\.edit-reuse-results\s*\{[^}]*position:\s*fixed/);
  expect(css).toMatch(/\.edit-reuse-results > ul\s*\{[^}]*overflow-y:\s*auto/);
  expect(css).toMatch(/\.edit-reuse-reopen\s*\{[^}]*position:\s*fixed/);
});
it('compacts only the visual history labels on mobile, retaining the named buttons', () => {
  expect(css).toMatch(/@media\s*\(max-width:\s*520px\)[\s\S]*?\[aria-label="Undo"\] > span[\s\S]*?display:\s*none/);
});
it('keeps one Cancel-focused action area outside the independently scrolling preset body', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ presets: [], errors: [] }))));
  render(<PresetDialog sourceTransfer={null} sourceLabel="No source" canApply={false} onApply={vi.fn()} onClose={vi.fn()} />);
  const dialog = screen.getByRole('dialog', { name: 'Presets' });
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
  expect(cancel).toHaveFocus();
  expect(within(dialog).getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
  const body = dialog.querySelector('.preset-dialog-body');
  expect(body).not.toBeNull();
  expect(body).toContainElement(within(dialog).getByRole('textbox', { name: 'Preset name' }));
  expect(body).not.toContainElement(cancel);
  await screen.findByRole('button', { name: 'Reload presets' });
});
