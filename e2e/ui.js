export async function openGroup(page, name) {
  const summary = page.locator('summary').filter({ hasText: new RegExp(`^${name}$`) });
  if (!(await summary.locator('..').evaluate(element => element.open))) await summary.click();
}
export async function openMerge(page, name) {
  const trigger = page.getByRole('button', { name: 'Merge', exact: true });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
