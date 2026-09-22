import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
const css = readFileSync('src/Comparison.css', 'utf8');

it('contains comparison pixels locally, reserves a useful laptop viewport, and stacks reachable mobile controls without document-width expansion', () => {
  expect(css).toMatch(/\.comparison-panes\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  expect(css).toMatch(/\.comparison-viewport\s*\{[^}]*min-height:\s*240px/);
  expect(css).toMatch(/\.comparison-viewport\s*\{[^}]*overflow:\s*hidden/);
  expect(css).toMatch(/\.comparison-detail\s*\{[^}]*max-width:\s*none/);
  expect(css).toMatch(/\.comparison-controls\s*\{[^}]*flex-wrap:\s*wrap/);
  expect(css).toMatch(/@media\s*\(max-width:\s*760px\)/);
  expect(css).toMatch(/\.comparison-panes\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  expect(css).not.toMatch(/(?:body|\.photo|\.stage|\.library-grid)\s*\{/);
});
