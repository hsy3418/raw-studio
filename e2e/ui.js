export async function openLibraryFilters(page) {
  const button = page.getByRole('button', { name: 'Filters', exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}
export async function openGroup(page, name) {
  const summary = page.locator('summary').filter({ hasText: new RegExp(`^${name}$`) });
  if (!(await summary.locator('..').evaluate(element => element.open))) await summary.click();
}
export async function selectMergeSources(page, originals) {
  await page.getByRole('button', { name: 'Library', exact: true }).click({ timeout: 5000 });
  await page.getByRole('button', { name: 'Catalog', exact: true }).click({ timeout: 5000 });
  let prefix = originals[0].filename;
  for (const row of originals) while (!row.filename.startsWith(prefix)) prefix = prefix.slice(0, -1);
  await page.getByRole('searchbox', { name: 'Search filenames', exact: true }).fill(prefix);
  await openLibraryFilters(page);
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('filename');
  await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
  // The first plain click replaces any selection; Clear is disabled when empty.
  for (let i=0;i<originals.length;i++) await page.locator('.library-card').filter({hasText: originals[i].filename}).click({modifiers:i?['Control']:[], timeout:5000});
}
export async function openMerge(page, name, originals) {
  if (originals) await selectMergeSources(page, originals);
  const trigger = page.getByRole('button', { name: 'Merge', exact: true });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
