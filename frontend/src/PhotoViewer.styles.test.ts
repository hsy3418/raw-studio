/// <reference types="vite/client" />
import { expect, it } from 'vitest';
import css from './PhotoViewer.css?raw';

// jsdom does not support cascade layers. Apply the production declarations
// for these isolated selectors; production browser tests exercise the layout.
function styled(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declarations = css.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? '';
  const element = document.createElement('div');
  element.style.cssText = declarations;
  return element.style;
}

it('bounds the inspection viewport independently of the stage and clips panned pixels', () => {
  const style = styled('.detail-viewport');
  expect(style.position).toBe('absolute');
  expect(style.maxWidth).toBe('1024px');
  expect(style.maxHeight).toBe('1024px');
  expect(style.overflow).toBe('hidden');
  expect(style.width).toContain('100%');
  expect(style.height).toContain('100%');
  // jsdom's CSSOM does not implement touch-action.
  expect(css).toMatch(/\.detail-viewport\s*\{[^}]*touch-action:\s*none/);
});

it('keeps the error and Retry control within the bounded viewport', () => {
  const style = styled('.detail-error');
  expect(style.position).toBe('absolute');
  expect(style.inset).toBe('0');
  expect(style.display).toBe('grid');
});

it('never shrinks the genuine detail PNG through generic responsive image limits', () => {
  const style = styled('.detail-region');
  expect(style.position).toBe('absolute');
  expect(style.maxWidth).toBe('none');
  expect(style.maxHeight).toBe('none');
  expect(style.left).toBe('0px');
  expect(style.top).toBe('0px');
});
