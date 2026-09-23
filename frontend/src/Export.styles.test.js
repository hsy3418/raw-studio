import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const css = readFileSync('src/Export.css', 'utf8');

it('contains export dialogs at mobile and short-laptop heights with independent body/list scroll and fixed actions', () => {
  expect(css).toMatch(/\.dialog\[open\]:has\([^}]+display:\s*flex/);
  expect(css).toMatch(/\.dialog\[open\]:has\([^}]+max-height:\s*calc\(100dvh - 32px\)/);
  expect(css).toMatch(/\.dialog\[open\]:has\([^}]+overflow:\s*hidden/);
  expect(css).toMatch(/\.export-body\s*\{[^}]+min-height:\s*0[^}]+overflow-y:\s*auto/);
  expect(css).toMatch(/\.export-targets\s*\{[^}]+max-height:[^}]+overflow-y:\s*auto/);
  expect(css).toMatch(/\.export-actions\s*\{[^}]+flex-shrink:\s*0/);
  expect(css).toMatch(/> \.dialog-header\s*\{[^}]+flex-shrink:\s*0/);
  expect(css).toMatch(/\.export-fields select[^}]+max-width:\s*100%/);
  expect(css).toMatch(/overflow-wrap:\s*anywhere/);
});
