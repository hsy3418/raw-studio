import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const css = readFileSync('src/EditReuse.css', 'utf8');
it('bounds dialogs and target lists without creating a permanent toolbar row', () => {
  expect(css).toMatch(/\.dialog:has\([\s\S]*?max-height:\s*calc\(100dvh/);
  expect(css).toMatch(/\.reuse-targets\s*\{[^}]*max-height:[^}]*overflow-y:\s*auto/);
  expect(css).toMatch(/\.reuse-categories\s*\{[^}]*grid-template-columns:/);
  expect(css).toMatch(/@media\s*\(max-width:\s*520px\)/);
});
