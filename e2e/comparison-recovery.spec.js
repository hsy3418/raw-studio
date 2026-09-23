import { openLibraryFilters } from './ui.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
test.use({ actionTimeout: 5000 });
async function setup(page, request, owned) {
  const prefix = `comparison-recovery-${randomUUID()}`, rows = [];
  const png = execFileSync(python, ['-c', `import sys,numpy as np
from PIL import Image
y,x=np.indices((1000,1600));a=np.stack([x%256,y%256,(x+y)%256],axis=-1).astype('uint8');Image.fromarray(a).save(sys.stdout.buffer,format='PNG')`], { timeout: 15000, maxBuffer: 8*1024*1024 });
  for (let n = 0; n < 2; n++) {
    const response = await request.post('/api/images', { multipart: { file: { name: `${prefix}-${n}.png`, mimeType: 'image/png', buffer: png } } });
    expect(response.status()).toBe(201); const row = await response.json(); rows.push(row); owned.push(row.id);
  }
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
  return { prefix, rows };
}
async function compare(page, rows) {
  const cards = page.locator('.library-card');
  await cards.filter({ hasText: rows[0].filename }).click();
  await cards.filter({ hasText: rows[1].filename }).click({ modifiers: ['Control'] });
  await page.getByRole('button', { name: 'Compare selected', exact: true }).click();
  return page.getByRole('region', { name: 'Photo comparison', exact: true });
}
async function cleanup(page, request, owned) {
  await page.goto('about:blank');
  for (const id of owned) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
}

test('comparison snapshots unsaved edits, keeps swapped targets explicit and respects failed-save recovery', async ({ page, request }) => {
  const owned = [];
  try {
    const { rows } = await setup(page, request, owned);
    await page.locator('.library-card').filter({ hasText: rows[0].filename }).dblclick();
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[0].filename}`);
    await page.route(`**/api/images/${rows[0].id}/adjustments`, route => route.fulfill({ status: 503, json: { detail: 'Intentional comparison save failure' } }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('0.7');
    await expect(page.getByTestId('save-status')).toHaveText('Save failed');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    const comparison = await compare(page, rows);
    const left = comparison.getByRole('region', { name: 'Left photograph', exact: true });
    const right = comparison.getByRole('region', { name: 'Right photograph', exact: true });
    await expect(left).toContainText('Current edits (unsaved)');
    await expect(right).toContainText('Saved edits');
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await comparison.getByRole('button', { name: 'Swap sides', exact: true }).click();
    await expect(left).toContainText(rows[1].filename); await expect(right).toContainText(rows[0].filename);
    await comparison.getByRole('button', { name: 'Edit left', exact: true }).click();
    await expect(comparison.getByRole('alert')).toBeVisible();
    await expect(comparison).toBeVisible();
    await expect(right).toContainText('Current edits (unsaved)');
    await page.unroute(`**/api/images/${rows[0].id}/adjustments`);
    await comparison.getByRole('button', { name: 'Edit left', exact: true }).click();
    // Navigation is not consent to retry a write with an uncertain outcome.
    await expect(comparison).toBeVisible();
    expect((await (await request.get(`/api/images/${rows[0].id}`)).json()).adjustments.exposure).toBe(0);
    await page.getByRole('button', { name: 'Save recovery', exact: true }).click();
    const recovery = page.getByRole('dialog', { name: 'Recover saved edits', exact: true });
    await expect(recovery).toContainText(rows[0].filename);
    await recovery.getByRole('button', { name: 'Save my draft', exact: true }).click();
    await expect(recovery).toHaveCount(0);
    await compare(page, rows);
    await comparison.getByRole('button', { name: 'Swap sides', exact: true }).click();
    await expect(left).toContainText(rows[1].filename);
    await comparison.getByRole('button', { name: 'Edit left', exact: true }).click();
    await expect(comparison).toHaveCount(0);
    await expect(page.getByTestId('photo-preview')).toHaveAttribute('alt', `Edited preview of ${rows[1].filename}`);
    await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toHaveValue('0');
    const saved = await (await request.get('/api/images')).json();
    expect(saved.find(row => row.id === rows[0].id).adjustments.exposure).toBe(.7);
    expect(saved.find(row => row.id === rows[1].id).adjustments.exposure).toBe(0);
  } finally { await page.unrouteAll({ behavior: 'wait' }); await cleanup(page, request, owned); }
});

test('busy comparison pane retries finitely while its partner progresses and exit discards delayed detail', async ({ page, request }) => {
  test.setTimeout(90000);
  const owned = []; let release;
  try {
    const { prefix, rows } = await setup(page, request, owned);
    const comparison = await compare(page, rows);
    const left = comparison.getByRole('region', { name: 'Left photograph', exact: true });
    const right = comparison.getByRole('region', { name: 'Right photograph', exact: true });
    let calls = 0;
    await page.route(`**/api/images/${rows[0].id}/detail`, route => { calls++; return route.fulfill({ status: 409, json: { detail: 'Intentional comparison busy response' } }); });
    await left.getByRole('button', { name: '100%', exact: true }).click();
    await expect(left.getByRole('button', { name: 'Retry detail', exact: true })).toBeVisible({ timeout: 15000 });
    await expect(right.getByTestId('comparison-detail')).toBeVisible({ timeout: 15000 });
    expect(calls).toBe(4);
    await page.waitForTimeout(700);
    expect(calls).toBe(4);
    await page.unroute(`**/api/images/${rows[0].id}/detail`);
    await left.getByRole('button', { name: 'Retry detail', exact: true }).click();
    await expect(left.getByTestId('comparison-detail')).toBeVisible({ timeout: 15000 });
    await comparison.getByRole('checkbox', { name: 'Link pan and zoom', exact: true }).uncheck();
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(`**/api/images/${rows[0].id}/detail`, async route => {
      const response = await route.fetch(); entered(); await gate;
      await route.fulfill({ response }).catch(() => {});
    });
    await left.getByTestId('comparison-viewport').press('ArrowRight');
    await started;
    await comparison.getByRole('button', { name: 'Back to Library', exact: true }).click();
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await expect(comparison).toHaveCount(0);
    await expect(page.getByTestId('comparison-detail')).toHaveCount(0);
    await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue(prefix);
    await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
  } finally { release?.(); await page.unrouteAll({ behavior: 'wait' }); await cleanup(page, request, owned); }
});
