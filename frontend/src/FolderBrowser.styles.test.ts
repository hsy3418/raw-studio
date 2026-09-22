import { expect, it } from 'vitest';
import css from './FolderBrowser.css?raw';
it('keeps chooser directories bounded and batch progress in its own normal-flow workspace row', () => {
  expect(css).toMatch(/\.chooser-entries\s*\{[^}]*max-height:\s*35vh[^}]*overflow:\s*auto/s);
  expect(css).toMatch(/\.app-shell\.has-folder-batch\s*\{[^}]*grid-template-rows:\s*56px auto minmax\(0, 1fr\) 24px/s);
  expect(css).toMatch(/\.folder-batch\s*\{[^}]*max-height:\s*25vh[^}]*overflow:\s*auto/s);
  expect(css).toMatch(/\.folder-selection[^}]*flex-wrap:\s*wrap/s);
});
it('reserves an independent bounded grid with normal-flow controls at narrow heights', () => {
  expect(css).toMatch(/\.library-workspace\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/s);
  expect(css).toMatch(/\.library-workspace\s*>\s*\.photo-library\s*\{[^}]*min-height:\s*360px/s);
  expect(css).toMatch(/\.library-workspace\s+\.library-grid\s*\{[^}]*min-height:\s*340px/s);
  expect(css).toMatch(/\.library-workspace\s+\.library-pagination\s*\{[^}]*flex-shrink:\s*0/s);
  expect(css).toMatch(/\.library-workspace\s*>\s*\.photo-library\s*\{[^}]*flex:\s*1 0 auto/s);
  expect(css).toMatch(/\.library-workspace\s+\.library-grid\s*\{[^}]*height:\s*340px/s);
  expect(css).not.toMatch(/position:\s*(fixed|absolute|sticky)/);
});
