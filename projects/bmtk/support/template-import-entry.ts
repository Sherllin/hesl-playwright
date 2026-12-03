import { expect, type Locator, type Page } from '@playwright/test';

export async function openTemplateImport(page: Page, entryName: string, dialog: Locator) {
  await page.getByRole('button', { name: entryName, exact: true }).click();
  const templateMenu = page.getByRole('menuitem', { name: '模板导入', exact: true });
  const entry = await Promise.race([
    templateMenu.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'menu'),
    dialog.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'dialog'),
  ]);
  if (entry === 'menu') await templateMenu.click();
  await expect(dialog).toBeVisible();
}
