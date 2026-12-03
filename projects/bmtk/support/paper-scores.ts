import { expect, type Locator, type Page } from '@playwright/test';

export async function paperScores(page: Page, scores?: readonly number[]): Promise<number[]> {
  await page.getByText('设置分值', { exact: true }).click();
  const drawer = page.locator('.ant-drawer-content').filter({ hasText: '设置分值' });
  await expect(drawer).toBeVisible();

  const values: number[] = [];
  const visitInputs = async (inputs: Locator) => {
    for (const input of await inputs.all()) {
      if (scores) {
        const score = scores[values.length];
        expect(score, '试卷中出现超出预期数量的分值输入框').toBeDefined();
        await input.fill(String(score));
        await input.blur();
      }
      values.push(Number(await input.inputValue()));
    }
  };

  const picker = page.getByRole('combobox', { name: '选择大题', exact: true });
  if (await drawer.locator(picker).isVisible()) {
    const selector = drawer.locator('.ant-select').filter({ has: picker }).locator('.ant-select-selector');
    const dropdown = page.locator('.ant-select-dropdown:visible');
    await selector.click();
    const options = dropdown.getByRole('option');
    let sections: string[] = [];
    await expect.poll(async () => {
      sections = await options.allTextContents();
      return sections.length;
    }, { message: '设置分值抽屉必须列出至少一个大题' }).toBeGreaterThan(0);
    for (const [index, section] of sections.entries()) {
      if (index > 0) await selector.click();
      await dropdown.getByTitle(section, { exact: true }).click();
      const group = drawer.getByRole('group', { name: `${section}逐题分值`, exact: true });
      await expect(group).toBeVisible();
      // 组合题的分值取自可编辑小问，父题合计字段为只读。
      await visitInputs(group.locator('input[id$="-score"]:not([readonly]):not([disabled])'));
    }
  } else {
    await visitInputs(drawer.locator('.score-table tbody .ant-input-number-input'));
  }

  if (scores) expect(values, '逐题分值及题数必须与输入一致').toEqual(scores);
  await drawer.getByRole('button', { name: /^确\s*定$/ }).click();
  await expect(drawer).toBeHidden();
  return values;
}
