import { randomUUID } from 'node:crypto';
import { sampleCode } from '../support/personnel';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';
import { HistoryImportPage } from '../paper-make/template-import/history-import.page';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { downloadTemplates } from '../question-bank/personnel-bank.templates';
import { createPersonnelTag, subjectQuestions } from '../question-bank/personnel-dedup.api';
import type { Actor } from '../support/actors';
import { businessResponse, parseJson } from '../support/api';
import { paperScores } from '../support/paper-scores';
import { withParser } from './personnel-bank-limits.flow';
import { checkedSave } from './personnel-bank.flow';

export async function failedTaskRecovery(admin: Actor) {
  const { page } = admin;
  const bank = new PersonnelBankPage(page);
  const name = 'E2E补题' + randomUUID().slice(0, 10);
  const folderId = await bank.createFolder(name);
  await bank.openFolder(name);
  await page.getByRole('tab', { name: '试卷库', exact: true }).click();
  const dialog = await bank.openImport('ai');
  const file = name + '.txt';
  await dialog.locator('input[type=file]').setInputFiles({
    name: file, mimeType: 'text/plain', buffer: Buffer.from('E2E 一、简答题，写出样品的编号。'),
  });
  await dialog.getByRole('textbox', { name: name + '试卷年份', exact: true }).fill('2026');
  await withParser(page, new Map([[file, 'timeout']]), async () => {
    await dialog.getByRole('button', { name: /^导\s*入$/ }).click();
    await expect(dialog).toContainText('解析服务响应超时。请稍后重新解析。');
    await expect(dialog.getByRole('button', { name: '重试' + name })).toBeEnabled();
    await dialog.getByRole('button', { name: '跳过解析，直接进入内容页' }).click();
  });
  await expect(page.getByRole('textbox', { name: '请输入试卷标题' })).toHaveValue(name);
  await expect(page.getByText(/总共\s*0\s*题，\s*0\s*分/)).toBeVisible();
  await expect(page.getByRole('radio', { name: '历史试题' })).toBeChecked();
  const text = 'E2E记录样品编号' + sampleCode();
  await page.getByText('新建题目', { exact: true }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: '添加题目' });
  await drawer.getByRole('tab', { name: '简答题', exact: true }).click();
  const stem = drawer.locator('.question-label').filter({ hasText: /^题干$/ }).locator('..').locator('[contenteditable="true"]');
  await stem.click();
  await page.keyboard.insertText(text);
  await expect(stem).toContainText(text);
  const answer = drawer.locator('.question-label').filter({ hasText: /^答案$/ }).locator('..');
  await answer.locator('[data-confidential-content="readonly"]').click();
  const content = answer.locator('[contenteditable="true"]');
  await content.click();
  await page.keyboard.insertText(name);
  await expect(content).toHaveText(name);
  await drawer.getByRole('button', { name: /^确\s*定$/ }).click();
  await expect(drawer).toBeHidden();
  await paperScores(page, [5]);
  const result = await checkedSave(page, '/qrepo/paper');
  expect(parseJson(result.request().postData()!)).toMatchObject({ usageType: 'USED_HISTORY', importMode: 'whole_paper' });
  const { paperId } = await businessResponse<{ paperId: string }>(result);
  expect(paperId).toMatch(/^\d+$/);
  await expect(new HistoryImportPage(page).row(name)).toBeVisible();
  const saved = await subjectQuestions(admin, folderId);
  expect(saved.total).toEqual(1);
  expect(saved.records[0].question).toContain(text);
  expect(saved.records[0].historySource).toMatchObject({ paperId, paperName: name, paperYear: 2026 });
}

export async function chooseTag(page: Page, name: string) {
  const input = page.getByRole('combobox', { name: '试题标签', exact: true });
  await input.click();
  await input.fill(name);
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option')
    .filter({ has: page.getByText(name, { exact: true }) }).click();
  await input.press('Escape');
  await expect(page.locator('.ant-select-selection-item').filter({ hasText: name })).toBeVisible();
}

export async function taggedTargets(admin: Actor, python: string, info: TestInfo) {
  await runPython(python, 'import openpyxl');
  const { page } = admin;
  const bank = new PersonnelBankPage(page);
  const name = 'E2E分流' + randomUUID().slice(0, 9);
  const folderId = await bank.createFolder(name);
  const first = name + '甲';
  const second = name + '乙';
  const firstId = await bank.createBank(name, first);
  const secondId = await bank.createBank(name, second);
  const history = new HistoryImportPage(page);
  const tag = await createPersonnelTag(admin, name + '整卷');
  let source = '';
  for (const reserve of [true, false]) {
    const paper = name + (reserve ? '储备' : '历史');
    await test.step(paper + '复核页切换用途，整卷标注后回读每题标签和入库归属', async () => {
      await bank.openFolder(name);
      const modal = await bank.openImport('template');
      if (!source) source = await downloadTemplates(page, modal, info, python);
      const path = info.outputPath(paper + '.xlsx');
      // 复用同一套模板。两次提交分别生成独立题干，避免全库查重拦截第二卷。
      const stems = ['E2E甲' + randomUUID(), 'E2E乙' + randomUUID()];
      await runPython(python, `
import openpyxl, sys
book = openpyxl.load_workbook(sys.argv[1])
for sheet in book:
    if sheet.max_row > 1:
        sheet.delete_rows(2, sheet.max_row - 1)
sheet = book['简答题']
for stem in sys.argv[3:]:
    fields = {'题干': stem, '答案': '样品', '难度': 0.5}
    sheet.append([fields.get(header.value) for header in sheet[1]])
book.save(sys.argv[2])
`, [source, path, ...stems]);
      const draft = await history.importTemplate(path, paper);
      expect(draft.qrPaperQuestionDTOList).toHaveLength(2);
      const target = page.getByText('目标专项题库', { exact: true }).locator('..');
      await expect(page.getByRole('radio', { name: '历史试题' })).toBeChecked();
      await page.getByRole('radio', { name: '储备题' }).check();
      const selection = target.locator('.ant-select-selection-item');
      await expect(selection).toHaveText(new RegExp('^' + name + '[甲乙]$'));
      const changeTo = await selection.textContent() === first ? second : first;
      const targetId = changeTo === first ? firstId : secondId;
      await target.locator('.ant-select-selector').click();
      await page.locator('.ant-select-dropdown:visible').getByTitle(changeTo, { exact: true }).click();
      await expect(selection).toHaveText(changeTo);
      if (!reserve) {
        await page.getByRole('radio', { name: '历史试题' }).check();
        await expect(target).toHaveCount(0);
      }
      await chooseTag(page, tag.name);
      await paperScores(page, [1, 1]);
      const saved = await checkedSave(page, reserve ? '/personnel/import/questions' : '/qrepo/paper');
      expect(parseJson(saved.request().postData()!)).toMatchObject({
        folderId, sourceTags: [tag.name], usageType: reserve ? 'UNUSED' : 'USED_HISTORY',
        ...(reserve ? { bankId: targetId } : {}),
      });
      const result = await businessResponse<{ paperId: string; importedQuestionIds: string[] }>(saved);
      if (reserve) {
        expect(result.importedQuestionIds).toHaveLength(2);
        await expect(page).toHaveURL(/tab=questions/);
      } else {
        expect(result.paperId).toMatch(/^\d+$/);
        await expect(history.row(paper)).toBeVisible();
      }
      const all = await subjectQuestions(admin, folderId);
      expect(all.total).toBe(reserve ? 2 : 4);
      for (const text of stems) {
        const matches = all.records.filter(row => row.question.includes(text));
        expect(matches).toHaveLength(1);
        const [row] = matches;
        expect(row.sourceTags).toEqual([expect.objectContaining({ id: tag.id, name: tag.name })]);
        if (reserve) {
          expect(result.importedQuestionIds).toContain(row.id);
          expect(row).toMatchObject({ projectBankId: targetId, projectBankName: changeTo, usageStatus: 'UNUSED' });
          expect(row.historySource).toBeFalsy();
        } else {
          expect(row.historySource).toMatchObject({ paperId: result.paperId, paperName: paper, paperYear: 2026 });
        }
      }
    });
  }
}
