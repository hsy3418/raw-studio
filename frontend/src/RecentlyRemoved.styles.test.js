import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
it('uses real design tokens and keeps mobile recovery targets usable in normal flow', () => {
  const css = readFileSync('src/RecentlyRemoved.css', 'utf8');
  expect(css).toContain('var(--line-strong)'); expect(css).toContain('var(--secondary)');
  expect(css).not.toMatch(/position:\s*(fixed|absolute)/);
  expect(css).toMatch(/\.recently-removed button\s*\{[^}]*min-height:\s*40px/s);
  expect(css).toMatch(/\.removed-results details[^}]*max-height:/s);
});
