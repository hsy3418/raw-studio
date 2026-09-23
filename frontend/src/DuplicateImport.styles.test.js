import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
it('keeps duplicate-only reveal on the primary mobile row without shrinking photo or button targets', () => {
  const css = readFileSync('src/LibraryManagement.css', 'utf8');
  const responsive = css.slice(css.indexOf('@layer responsive'));
  expect(responsive).toMatch(/\.library-operation-results\s*\{[^}]*position:\s*static/s);
  expect(responsive).toMatch(/\.library-operation-results\s*\{[^}]*max-height:\s*24svh/s);
  expect(responsive).toMatch(/\.library-result-existing\s*\{[^}]*grid-column:\s*1\s*\/\s*-1[^}]*grid-row:\s*2/s);
  expect(responsive).toMatch(/\.library-result-existing\.library-result-primary\s*\{[^}]*grid-column:\s*2[^}]*grid-row:\s*1/s);
  expect(responsive).toMatch(/\.library-operation-results button\s*\{[^}]*min-height:\s*40px/s);
  expect(css).toMatch(/\.library-import-duplicate\s*\{[^}]*display:\s*grid[^}]*gap:\s*6px/s);
});
