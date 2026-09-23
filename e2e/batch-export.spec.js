import { test, expect } from '@playwright/test';
import { reuseRows, browse, card, cleanReuse } from './reuse-helpers.js';

test.use({ actionTimeout: 3000 });

test('explicit Library selection opens the unified export dialog with both target filenames', async ({ page, request }) => {
  const owned = [];
  try {
    const { prefix, rows } = await reuseRows(request, owned, 2);
    await browse(page, prefix);
    await card(page, rows[0]).click();
    await card(page, rows[1]).click({ modifiers: ['Control'] });
    const trigger = page.getByRole('button', { name: 'Export', exact: true });
    await expect(trigger).toBeEnabled({ timeout: 2000 });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Export photographs', exact: true });
    await expect(dialog).toBeVisible({ timeout: 2000 });
    for (const row of rows) await expect(dialog).toContainText(row.filename);
    await expect(dialog.getByRole('button', { name: 'Prepare export', exact: true })).toBeEnabled();
  } finally { await cleanReuse(page, request, owned); }
});
