import { expect, type Locator, type Page } from '@playwright/test';
import { businessResponse, responseFor } from '../support/api';

export class PersonnelBankPage {
  constructor(private readonly page: Page) {}

  private async root() {
    await this.page.goto('/question/course/manage', { waitUntil: 'domcontentloaded' });
    await expect(this.page.getByRole('button', { name: '新建试题模块' })).toBeVisible();
  }

  private async findFolder(name: string): Promise<Locator> {
    await this.root();
    await this.page.getByPlaceholder('请输入搜索', { exact: true }).fill(name);
    // 卡片列表按可视范围渲染。筛选后仍要求完整名称唯一，不能取第一张。
    const card = this.page.getByText(name, { exact: true }).locator('xpath=ancestor::div[@role="button"][1]');
    await expect(card).toHaveCount(1);
    await expect(card).toBeVisible();
    return card;
  }

  async createFolder(name: string): Promise<string> {
    expect(name).toMatch(/^E2E/);
    await this.root();
    await this.page.getByRole('button', { name: '新建试题模块' }).click();
    await this.page.getByRole('menuitem', { name: /单个创建/ }).click();
    const dialog = this.page.getByRole('dialog', { name: '新建试题模块' });
    await dialog.getByPlaceholder('请输入试题模块名称').fill(name);
    const [created] = await Promise.all([
      responseFor(this.page, 'POST', '/bankFolder/add'),
      dialog.getByRole('button', { name: /^确\s*定$/ }).click(),
    ]);
    const id = await businessResponse<string>(created);
    expect(id).toMatch(/^\d+$/);
    await expect(dialog).toBeHidden();
    return id;
  }

  async openFolder(name: string): Promise<void> {
    await (await this.findFolder(name)).click();
    await expect(this.page).toHaveURL(/folderId=\d+/);
    await expect(this.page.getByRole('tab', { name: '专项题库', exact: true })).toBeVisible();
  }

  async createBank(folderName: string, bankName: string): Promise<string> {
    expect(folderName).toMatch(/^E2E/);
    expect(bankName).toMatch(/^E2E/);
    await this.openFolder(folderName);
    await this.page.getByRole('button', { name: '新建专项题库' }).click();
    const drawer = this.page.getByRole('dialog').filter({
      has: this.page.getByPlaceholder('请输入专项题库名称'),
    });
    await drawer.getByPlaceholder('请输入专项题库名称').fill(bankName);
    const [created] = await Promise.all([
      responseFor(this.page, 'POST', '/qrCourseBank/add'),
      drawer.getByRole('button', { name: /^确\s*认$/ }).click(),
    ]);
    expect(await businessResponse<boolean>(created)).toBe(true);
    const row = this.page.getByRole('row').filter({ has: this.page.getByText(bankName, { exact: true }) });
    await expect(row).toBeVisible();
    const id = await row.getAttribute('data-row-key');
    expect(id).toMatch(/^\d+$/);
    return id!;
  }

  async openManagement(name: string, builtin: boolean) {
    const card = await this.findFolder(name);
    await card.getByRole('button', { name: /管\s*理/ }).hover();
    const menu = this.page.locator('.ant-dropdown:visible').getByRole('menuitem');
    if (builtin) {
      await expect(menu).toHaveText(['题型设置', '重命名']);
    } else {
      // 普通模块可有独立的合并入口。按业务名称核对管理操作，内置模块仍严格禁止删除与合并。
      await expect(menu.filter({ hasNotText: /^合并题库$/ })).toHaveText(['题型设置', '重命名', '删除']);
    }
  }

  async checkSettings(name: string, types: string[], builtin: boolean) {
    await this.openManagement(name, builtin);
    await this.page.getByRole('menuitem', { name: '题型设置' }).click();
    const dialog = this.page.getByRole('dialog', { name: /题型设置/ });
    await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(types.length);
    for (const type of types) {
      await expect(dialog.getByRole('checkbox', { name: type, exact: true })).toBeChecked();
    }
    await dialog.getByRole('button', { name: '返回' }).click();
    await expect(dialog).toBeHidden();
  }

  async openImport(mode: 'template' | 'ai') {
    await this.page.getByRole('button', { name: '试卷导入', exact: true }).click();
    const options = ['模板导入', 'AI 解析导入'];
    const name = mode === 'template' ? options[0] : options[1];
    await expect(this.page.locator('.ant-dropdown:visible').getByRole('menuitem')).toHaveText(options);
    await this.page.getByRole('menuitem', { name, exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toContainText(/单份不超过\s*20\s*MB、2000\s*题，最多上传\s*20\s*份/);
    await expect(dialog).toContainText(mode === 'ai' ? '支持 PDF、Word、TXT、Markdown 文件' : '支持 Word、Excel 模板');
    return dialog;
  }
}
