import { expect, it } from 'vitest';
import css from './FolderBrowser.css?raw';
it('reserves an independent bounded grid with normal-flow controls at narrow heights', () => {
  expect(css).toMatch(/\.library-workspace\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/s);
  expect(css).toMatch(/\.library-workspace\s*>\s*\.photo-library\s*\{[^}]*min-height:\s*360px/s);
  expect(css).toMatch(/\.library-workspace\s+\.library-grid\s*\{[^}]*min-height:\s*340px/s);
  expect(css).toMatch(/\.library-workspace\s+\.library-pagination\s*\{[^}]*flex-shrink:\s*0/s);
  expect(css).toMatch(/\.library-workspace\s*>\s*\.photo-library\s*\{[^}]*flex:\s*1 0 auto/s);
  expect(css).toMatch(/\.library-workspace\s+\.library-grid\s*\{[^}]*height:\s*340px/s);
  expect(css).not.toMatch(/position:\s*(fixed|absolute|sticky)/);
});
