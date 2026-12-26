import { readFile } from 'node:fs/promises';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';
import { HistoryImportPage } from '../paper-make/template-import/history-import.page';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { businessResponse, parseJson } from '../support/api';
import { paperScores } from '../support/paper-scores';
import { chooseTag } from './personnel-bank-targets.flow';
import { checkedSave } from './personnel-bank.flow';

export async function importDottedQuestion(
  page: Page, info: TestInfo, python: string, name: string, stem: string, bankId: string, tag: string,
) {
  const dialog = await new PersonnelBankPage(page).openImport('template');
  const [download] = await Promise.all([
    page.waitForEvent('download'), dialog.getByRole('button', { name: /下载 Word 模板$/ }).click(),
  ]);
  const source = info.outputPath('common.docx');
  const target = info.outputPath(name + '.docx');
  await download.saveAs(source);
  const code = await readFile(new URL('../paper-make/python/personnel-emphasis.py', import.meta.url), 'utf8');
  await runPython(python, code, [source, target, stem]);
  const draft = await new HistoryImportPage(page).importTemplate(target, name);
  expect(draft.qrPaperQuestionDTOList).toHaveLength(1);
  const item = parseJson<{ question: string }>(draft.qrPaperQuestionDTOList[0].questionContent);
  expect(item.question).toContain(stem);
  expect(item.question).toMatch(/<span[^>]*data-emphasis-dot="true"[^>]*>蓦然<\/span>/);
  const marked = page.locator('#question-stem-0 [data-emphasis-dot="true"]');
  await expect(marked).toHaveText('蓦然');
  await expect(marked).toHaveCSS('text-emphasis-style', /dot/);
  await expect(marked).toHaveCSS('text-emphasis-position', /under/);
  await page.getByRole('radio', { name: '储备题' }).check();
  await chooseTag(page, tag);
  await paperScores(page, [2.5]);
  const response = await checkedSave(page, '/personnel/import/questions');
  expect(parseJson(response.request().postData()!)).toMatchObject({
    bankId, sourceTags: [tag], usageType: 'UNUSED', importMode: 'template',
  });
  const result = await businessResponse<{ importedQuestionIds: string[] }>(response);
  expect(result.importedQuestionIds).toEqual([expect.stringMatching(/^\d+$/)]);
  await expect(page).toHaveURL(/tab=questions/);
  return result.importedQuestionIds[0];
}
