# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: comparison.spec.js >> two explicit Catalog selections open labeled comparison and return to browsing
- Location: e2e/comparison.spec.js:7:1

# Error details

```
Error: expect(locator).toBeEnabled() failed

Locator: getByRole('button', { name: 'Compare selected', exact: true })
Expected: enabled
Timeout: 1500ms
Error: element(s) not found

Call log:
  - Expect "toBeEnabled" getByRole('button', { name: 'Compare selected', exact: true }) with timeout 1500ms
  - waiting for getByRole('button', { name: 'Compare selected', exact: true })

```

```yaml
- banner:
  - heading "RAW STUDIO" [level=1]
  - text: LOCAL / 01
  - navigation "Workspace":
    - button "Library" [pressed]
    - button "Develop"
  - button "Import photographs"
  - button "Import"
  - button "Export" [disabled]
- navigation "Library source":
  - button "Catalog" [pressed]
  - button "Browse folders"
- region "Photo library":
  - heading "Library 2 photographs" [level=2]
  - text: Thumbnail size
  - combobox "Thumbnail size":
    - option "Small"
    - option "Medium" [selected]
    - option "Large"
  - button "Open in Develop"
  - button "Merge"
  - text: 2 selected
  - button "Select all results"
  - button "Clear selection"
  - text: Selection can span result pages.
  - button "Pick"
  - button "Reject"
  - button "Clear flag"
  - combobox "Set rating":
    - option "Set rating (optional)" [selected]
    - option "Clear stars"
    - option "1 stars"
    - option "2 stars"
    - option "3 stars"
    - option "4 stars"
    - option "5 stars"
  - text: Reject never deletes photographs
  - checkbox "Auto-advance"
  - text: Auto-advance
  - group: Culling keyboard help
  - paragraph: To export, open a photograph in Develop.
  - text: Search filenames
  - searchbox "Search filenames": comparison-7bce3144-7ff9-4ff2-bdba-56edef8b5f17
  - text: Sort by
  - combobox "Sort by":
    - option "Import date"
    - option "Capture date"
    - option "Filename" [selected]
    - option "Rating"
    - option "Flag"
  - text: Sort direction
  - combobox "Sort direction":
    - option "Descending"
    - option "Ascending" [selected]
  - text: Flag filter
  - combobox "Flag filter":
    - option "All flags" [selected]
    - option "Unflagged"
    - option "Picked"
    - option "Rejected"
  - text: Rating filter
  - combobox "Rating filter":
    - option "All ratings" [selected]
    - option "Unrated"
    - option "1+ stars"
    - option "2+ stars"
    - option "3+ stars"
    - option "4+ stars"
    - option "5+ stars"
  - group "Type filters":
    - text: Type filters
    - checkbox "Originals"
    - text: Originals
    - checkbox "HDR"
    - text: HDR
    - checkbox "Focus"
    - text: Focus
    - checkbox "Noise"
    - text: Noise
  - checkbox "Edited only"
  - text: Edited only
  - paragraph: Selected types match any; none selected shows all. Search and Edited only narrow these results. Only saved edits count.
  - button "Clear search and filters"
  - button "IMAGE comparison-7bce3144-7ff9-4ff2-bdba-56edef8b5f17-0.png" [pressed]
  - button "IMAGE comparison-7bce3144-7ff9-4ff2-bdba-56edef8b5f17-1.png" [pressed]
  - button "Previous page" [disabled]
  - status: Page 1 of 1 · 2 of 2 photographs
  - button "Next page" [disabled]
- contentinfo: Local processing. Original files untouched. 8-bit sRGB export · No cloud
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | import { randomUUID } from 'node:crypto';
  3  |
  4  | const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  5  | test.use({ actionTimeout: 5000 });
  6  |
  7  | test('two explicit Catalog selections open labeled comparison and return to browsing', async ({ page, request }) => {
  8  |   const ids = [], names = [];
  9  |   const prefix = `comparison-${randomUUID()}`;
  10 |   try {
  11 |     for (let n = 0; n < 2; n++) {
  12 |       const name = `${prefix}-${n}.png`;
  13 |       const response = await request.post('/api/images', { multipart: { file: { name, mimeType: 'image/png', buffer: tiny } } });
  14 |       expect(response.status()).toBe(201);
  15 |       ids.push((await response.json()).id); names.push(name);
  16 |     }
  17 |     await page.goto('/');
  18 |     await page.getByRole('button', { name: 'Library', exact: true }).click();
  19 |     await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  20 |     await page.getByRole('searchbox', { name: 'Search filenames' }).fill(prefix);
  21 |     await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
  22 |     await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
  23 |     const cards = page.locator('.library-card');
  24 |     await cards.filter({ hasText: names[0] }).click();
  25 |     await cards.filter({ hasText: names[1] }).click({ modifiers: ['Control'] });
> 26 |     await expect(page.getByRole('button', { name: 'Compare selected', exact: true })).toBeEnabled({ timeout: 1500 });
     |                                                                                       ^ Error: expect(locator).toBeEnabled() failed
  27 |     await page.getByRole('button', { name: 'Compare selected', exact: true }).click();
  28 |     const comparison = page.getByRole('region', { name: 'Photo comparison', exact: true });
  29 |     await expect(comparison).toBeVisible();
  30 |     await expect(comparison.getByRole('region', { name: 'Left photograph', exact: true })).toContainText(names[0]);
  31 |     await expect(comparison.getByRole('region', { name: 'Right photograph', exact: true })).toContainText(names[1]);
  32 |     await comparison.getByRole('button', { name: 'Back to Library', exact: true }).click();
  33 |     await expect(comparison).toHaveCount(0);
  34 |     await expect(page.getByRole('searchbox', { name: 'Search filenames' })).toHaveValue(prefix);
  35 |     await expect(page.getByLabel('Selected photographs', { exact: true })).toHaveText('2 selected');
  36 |   } finally {
  37 |     await page.goto('about:blank');
  38 |     for (const id of ids) expect((await request.delete(`/api/images/${id}`, { timeout: 120000 })).status()).toBe(204);
  39 |   }
  40 | });
  41 |
```