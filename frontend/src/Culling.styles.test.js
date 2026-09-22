import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
const css = readFileSync('src/Library.css', 'utf8');
it('keeps Compare beside Merge in the existing mobile action row without shrinking photo cards', () => {
  expect(css).toMatch(/\.library-comparison-actions\s*\{[^}]*display:\s*flex[^}]*min-width:\s*0/s);
  expect(css).toMatch(/\.library-selection \.library-comparison-actions \.merge-launcher\s*\{[^}]*flex:\s*1[^}]*flex-wrap:\s*nowrap/s);
  const mobile = css.slice(css.indexOf('@media (max-width: 760px)'));
  expect(mobile).toMatch(/\.library-comparison-actions\s*\{[^}]*flex-basis:\s*100%/s);
});
it('wraps compact classification controls and reserves a bounded normal-flow results row', () => {
  expect(css).toMatch(/\.library-culling\s*\{[^}]*flex-wrap:\s*wrap[^}]*flex-shrink:\s*0/s);
  expect(css).toMatch(/\.review-results\s*\{[^}]*max-height:\s*20vh[^}]*overflow:\s*auto/s);
  expect(css).toMatch(/\.app-shell\.has-review-batch\s*\{[^}]*grid-template-rows:\s*56px minmax\(0, 1fr\) auto 24px/s);
  expect(css).toMatch(/\.app-shell\.has-folder-batch\.has-review-batch\s*\{[^}]*grid-template-rows:\s*56px auto minmax\(0, 1fr\) auto 24px/s);
});
it('keeps badges inside thumbnails without increasing card height and constrains narrow query controls', () => {
  expect(css).toMatch(/\.review-badges\s*\{[^}]*position:\s*absolute/s);
  expect(css).toMatch(/\.library-query-controls\s*>\s*label:not\(\.library-edited\)\s*\{[^}]*min-width:\s*0/s);
  expect(css).toMatch(/\.library-culling\s+select\s*\{[^}]*max-width:\s*100%/s);
});
it('reserves initial mobile photo space with compact tool grids, not smaller photos or hidden controls', () => {
  const mobile = css.slice(css.indexOf('@media (max-width: 760px)'));
  expect(mobile).toMatch(/\.library-toolbar\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto auto/s);
  expect(mobile).toMatch(/\.library-query-controls\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
  expect(mobile).toMatch(/\.library-query-controls\s*>\s*\.library-search[^}]*grid-column:\s*1\s*\/\s*-1/s);
  expect(mobile).toMatch(/label:not\(\.library-search\):not\(\.library-edited\)\s*\{[^}]*grid-template-columns:\s*56px minmax\(0, 1fr\)/s);
  expect(mobile).toMatch(/\.photo-library\s*>\s*#library-export-help\s*\{[^}]*order:\s*1/s);
  expect(mobile).toMatch(/\.library-pagination\s*\{[^}]*order:\s*2/s);
  expect(mobile).toMatch(/\.library-culling button,\s*\.library-culling select\s*\{[^}]*min-height:\s*40px/s);
  expect(mobile).toMatch(/\.photo-library \.library-grid\s*\{[^}]*height:\s*65svh;[^}]*min-height:\s*380px/s);
  expect(css).toMatch(/\.library-thumbnail\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3/s);
});
