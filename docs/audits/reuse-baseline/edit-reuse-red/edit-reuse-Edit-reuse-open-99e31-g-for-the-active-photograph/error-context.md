# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: edit-reuse.spec.js >> Edit reuse opens the Copy edits dialog for the active photograph
- Location: e2e/edit-reuse.spec.js:8:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('button', { name: 'Edit reuse', exact: true })
Expected: visible
Timeout: 2000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('button', { name: 'Edit reuse', exact: true }) with timeout 2000ms
  - waiting for getByRole('button', { name: 'Edit reuse', exact: true })

```

```yaml
- banner:
  - heading "RAW STUDIO" [level=1]
  - text: LOCAL / 01
  - navigation "Workspace":
    - button "Library"
    - button "Develop" [pressed]
  - button "Import photographs"
  - button "Import"
  - button "Export"
- main:
  - text: DEVELOP
  - strong: edit-reuse-8a0b1a4d-71d4-4545-b5a6-b77b09304404.png
  - status: Saved locally
  - navigation "Outing navigation":
    - button "Previous photograph" [disabled]: ←
    - button "Next photograph" [disabled]: →
  - button "Undo" [disabled]: ↶ Undo
  - button "Redo" [disabled]: ↷ Redo
  - button "Reset edits"
  - button "Frame"
  - button "Before"
  - region "Photograph workspace":
    - img "Edited preview of edit-reuse-8a0b1a4d-71d4-4545-b5a6-b77b09304404.png"
    - button "Zoom out" [disabled]: −
    - status "Preview zoom": Fit
    - button "Zoom in": +
    - button "Fit image": Fit
    - button "100%"
    - text: Preview zoom EDITED
  - text: IMAGE · 2 × 2 px 2 × 2 preview
  - region "Local library":
    - heading "Library 1" [level=2]
    - button "Hide filmstrip" [expanded]
    - button "Refresh library": ↻
    - text: LOCAL COPIES
    - button "Delete selected"
    - button "edit-reuse-8a0b1a4d-71d4-4545-b5a6-b77b09304404.png" [pressed]: IMAGE edit-reuse-8a0b1a4d-71d4-4545-b5a6-b77b09304404.png
- complementary "Develop adjustments":
  - heading "Develop" [level=2]
  - text: NON-DESTRUCTIVE
  - region "Preview histogram":
    - heading "Histogram" [level=3]
    - text: R G B
    - img "Edited preview RGB histogram"
    - text: Shadows
    - strong: 100.0%
    - text: Highlights
    - strong: 0.0%
    - paragraph: Clipped preview pixels · display sRGB
  - group "Image adjustments":
    - group:
      - text: Light Exposure
      - spinbutton "Exposure value": "0"
      - text: EV
      - slider "Exposure": "0"
      - text: Contrast
      - spinbutton "Contrast value": "0"
      - slider "Contrast": "0"
      - text: Highlights
      - spinbutton "Highlights value": "0"
      - slider "Highlights": "0"
      - text: Shadows
      - spinbutton "Shadows value": "0"
      - slider "Shadows": "0"
    - group: Color
    - group: Levels
  - group "Single-frame detail adjustments":
    - group: Noise & sharpening
  - group: Lens corrections
  - group: Curves
- contentinfo: Local processing. Original files untouched. 8-bit sRGB export · No cloud
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | import { randomUUID } from 'node:crypto';
  3  |
  4  | // Synthetic 2x2 PNG: a UI tracer, not RAW or photographic-quality evidence.
  5  | const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  6  | test.use({ actionTimeout: 2000 });
  7  |
  8  | test('Edit reuse opens the Copy edits dialog for the active photograph', async ({ page, request }, testInfo) => {
  9  |   const ids = [];
  10 |   const name = `edit-reuse-${randomUUID()}.png`;
  11 |   let failed = false;
  12 |   try {
  13 |     const response = await request.post('/api/images', {
  14 |       multipart: { file: { name, mimeType: 'image/png', buffer: tiny } },
  15 |       timeout: 30000,
  16 |     });
  17 |     expect(response.status()).toBe(201);
  18 |     ids.push((await response.json()).id);
  19 |     await page.goto('/');
  20 |     await page.getByRole('button', { name: 'Library', exact: true }).click();
  21 |     await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  22 |     await page.getByRole('searchbox', { name: 'Search filenames' }).fill(name);
  23 |     await page.locator('.library-card').filter({ hasText: name }).click();
  24 |     await page.getByRole('button', { name: 'Open in Develop', exact: true }).click();
  25 |     const preview = page.getByTestId('photo-preview');
  26 |     await expect(preview).toHaveAttribute('alt', `Edited preview of ${name}`);
  27 |     await expect.poll(() => preview.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  28 |
  29 |     const reuse = page.getByRole('button', { name: 'Edit reuse', exact: true });
> 30 |     await expect(reuse).toBeVisible({ timeout: 2000 });
     |                         ^ Error: expect(locator).toBeVisible() failed
  31 |     await reuse.click();
  32 |     await page.getByRole('menuitem', { name: 'Copy edits', exact: true }).click();
  33 |     await expect(page.getByRole('dialog', { name: 'Copy edits', exact: true })).toBeVisible({ timeout: 2000 });
  34 |   } catch (error) {
  35 |     failed = true;
  36 |     await testInfo.attach('edit-reuse-failure-before-cleanup', {
  37 |       body: await page.screenshot({ fullPage: true }), contentType: 'image/png',
  38 |     });
  39 |     throw error;
  40 |   } finally {
  41 |     await page.goto('about:blank');
  42 |     const cleanup = await Promise.allSettled(ids.map(async id => {
  43 |       const response = await request.delete(`/api/images/${id}`, { timeout: 10000 });
  44 |       expect(response.status()).toBe(204);
  45 |       return { id, status: response.status() };
  46 |     }));
  47 |     await testInfo.attach('import-cleanup', {
  48 |       body: JSON.stringify(cleanup), contentType: 'application/json',
  49 |     });
  50 |     if (!failed) expect(cleanup.every(result => result.status === 'fulfilled')).toBe(true);
  51 |   }
  52 | });
  53 |
```