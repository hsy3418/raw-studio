import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

it('reserves compact mobile feedback space instead of covering photograph hit targets', () => {
  const css = readFileSync('src/LibraryManagement.css', 'utf8');
  const responsive = css.slice(css.indexOf('@layer responsive'));
  expect(responsive).toMatch(/\.library-operation-results\s*\{[^}]*position:\s*static/s);
  expect(responsive).toMatch(/\.library-operation-results\s*\{[^}]*width:\s*100%/s);
  expect(responsive).toMatch(/\.library-operation-results\s*\{[^}]*max-height:\s*24svh/s);
  expect(responsive).toMatch(/\.library-result-heading\s*\{[^}]*display:\s*contents/s);
  expect(responsive).toMatch(/\.library-result-show\s*\{[^}]*grid-row:\s*1/s);
});

it('keeps collapsed advanced filters hidden even when the responsive layer declares a grid', () => {
  const css = readFileSync('src/Library.css', 'utf8');
  const responsive = css.slice(css.indexOf('@layer responsive'));
  expect(responsive).toMatch(/\.library-query-controls\[hidden\]\s*\{\s*display:\s*none/);
  expect(responsive).toMatch(/\.library-search-row\s*\{[^}]*padding:\s*4px 12px/s);
  expect(responsive).toMatch(/\.library-toolbar button, \.library-toolbar select\s*\{[^}]*min-height:\s*40px/s);
  expect(css).toMatch(/\.library-grid\s*\{\s*--card-size:\s*180px/);
  expect(css).toMatch(/\.library-grid\[data-size="medium"\]\s*\{\s*--card-size:\s*160px/);
  expect(css).toMatch(/\.library-thumbnail\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3/s);
});
