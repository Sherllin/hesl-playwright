import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';
import type { Actors } from '../support/actors';
import { businessResponse, parseJson } from '../support/api';
import { paperScores } from '../support/paper-scores';
import { HistoryImportPage } from '../paper-make/template-import/history-import.page';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { downloadTemplates, fillTemplate } from '../question-bank/personnel-bank.templates';
import { saveImport, subjectQuestions, type Check, type Destination } from '../question-bank/personnel-dedup.api';
import { setup } from './personnel-dedup.flow';

type Scenario = 'full' | 'partial' | 'sameFile';
type Source = { paperId: string; paperName: string; tag: string };
const questionCards = (page: Page) => page.locator('[data-ai-review-numbering-path]');
const postResponse = (page: Page, path: string) => page.waitForResponse(response =>
  response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(path), { timeout: 180_000 });

async function uploadSix(page: Page, python: string, info: TestInfo, name: string, stems: string[]) {
  const dialog = await new PersonnelBankPage(page).openImport('template');
  const template = await downloadTemplates(page, dialog, info, python);
  const file = info.outputPath(name + '.xlsx');
  await fillTemplate(python, template, file, stems[0], 'short');
  await runPython(python, `
import sys, openpyxl
book = openpyxl.load_workbook(sys.argv[1])
sheet = book['简答题']
headers = [c.value for c in sheet[1]]
for stem in sys.argv[2:]:
    row = [c.value for c in sheet[2]]
    row[headers.index('题干')] = stem
    sheet.append(row)
assert sheet.max_row == 7
book.save(sys.argv[1])
`, [file, ...stems.slice(1)]);
  const parsed = await new HistoryImportPage(page).importTemplate(file, name);
  expect(parsed.qrPaperQuestionDTOList).toHaveLength(6);
  const cards = questionCards(page);
  await expect(cards).toHaveCount(6);
  for (const [index, text] of stems.entries()) {
    expect(parsed.qrPaperQuestionDTOList[index].questionContent).toContain(text);
    await expect(cards.nth(index)).toContainText(text);
  }
  await paperScores(page, [1, 1, 1, 1, 1, 1]);
}

async function checkDraft(page: Page, target: Destination, stems: string[]) {
  const [response] = await Promise.all([
    postResponse(page, '/paper/import-text-check'),
    page.getByRole('button', { name: '保存试卷', exact: true }).click(),
  ]);
  const sent = parseJson<{ qrPaperQuestionDTOList: { questionContent: string }[] }>(response.request().postData()!);
  expect(sent).toMatchObject({ folderId: target.folderId, usageType: target.usageType, importMode: 'template' });
  expect(sent.qrPaperQuestionDTOList).toHaveLength(stems.length);
  for (const [index, text] of stems.entries()) {
    expect(sent.qrPaperQuestionDTOList[index].questionContent).toContain(text);
  }
  const result = await businessResponse<Check>(response);
  expect(result).toMatchObject({
    scope: 'GLOBAL_ALL_QUESTIONS', questionCount: stems.length, skippedQuestionLabels: [], approxQuestionCount: 0,
  });
  return result;
}

async function compareHit(dialog: Locator, position: number, text: string, source?: Source) {
  const label = '第' + position + '题';
  const card = dialog.getByText(label, { exact: true }).locator('../..');
  await expect(card.getByText('完全雷同', { exact: true })).toBeVisible();
  await expect(card.getByText('100%', { exact: true })).toBeVisible();
  for (const side of ['本题', '原题']) {
    const snippet = card.getByText(side, { exact: true }).locator('xpath=following-sibling::span[1]');
    await expect(snippet).toHaveText(text);
  }
  const origin = card.getByText('来源', { exact: true }).locator('xpath=following-sibling::span[1]');
  if (source) {
    await expect(origin).toContainText(source.paperName);
    await expect(origin).toContainText(label);
    await expect(card).toContainText('已使用 · 2018年');
    await expect(card).toContainText(source.tag);
  } else {
    await expect(origin).toHaveText('本次导入 · 第' + (3 - position) + '题');
  }
}

async function saveRemaining(page: Page, target: Destination, remaining: string[]) {
  const reserve = target.usageType === 'UNUSED';
  const [response] = await Promise.all([
    postResponse(page, reserve ? '/personnel/import/questions' : '/qrepo/paper'),
    (async () => {
      const clean = await checkDraft(page, target, remaining);
      expect(clean).toMatchObject({
        matches: [], blockedCount: 0, passCount: remaining.length, exactQuestionCount: 0,
      });
      if (clean.skippedSourceQuestionCount > 0) {
        const note = page.getByRole('dialog', { name: '历史试卷查重提示' });
        await expect(note).toContainText('无可比较文字');
        await note.getByRole('button', { name: '继续保存' }).click();
      }
    })(),
  ]);
  if (reserve) {
    expect(response.request().postDataJSON()).toMatchObject({ bankId: target.bankId, folderId: target.folderId });
    const result = await businessResponse<{ importedQuestionIds: string[] }>(response);
    expect(result).toMatchObject({ importedCount: 1, blockedCount: 0 });
    expect(result.importedQuestionIds).toEqual([expect.stringMatching(/^\d+$/)]);
    return result.importedQuestionIds[0];
  }
  const { paperId } = await businessResponse<{ paperId: string }>(response);
  expect(paperId).toMatch(/^\d+$/);
  return paperId;
}

export async function runSixQuestionImport(actors: Actors, python: string, info: TestInfo, scenario: Scenario) {
  await runPython(python, 'import openpyxl');
  const { admin, create } = await setup(actors, 'USED_HISTORY', 'template');
  const { page } = admin;
  const stems = ['矿物', '水文', '候鸟', '林业', '古籍', '工程'].map(kind =>
    'E2E' + kind + randomUUID().slice(0, 8) + '样本' + randomUUID().slice(0, 8) + '编码' + randomUUID().slice(0, 8));
  const count = scenario === 'sameFile' ? 2 : scenario === 'full' ? 6 : 5;
  let source: Source | undefined;
  if (scenario === 'sameFile') {
    stems[1] = stems[0];
  } else {
    const history = await create('历年试题');
    const tag = 'E2E真题' + randomUUID().slice(0, 8);
    const [paperId] = await saveImport(admin, { ...history, paperYear: 2018 }, stems.slice(0, count), [tag]);
    source = { paperId, paperName: history.paperName, tag };
  }
  const target = await create('六题复核');
  if (scenario === 'partial') target.usageType = 'UNUSED';
  await test.step('下载通用 Excel 模板，填入六道简答题并上传，核对六道题干与顺序', async () => {
    await uploadSix(page, python, info, target.paperName, stems);
    const reserve = target.usageType === 'UNUSED';
    await page.getByRole('radio', { name: reserve ? '储备题' : '历史试题', exact: true }).check();
    if (reserve) await expect(page.getByText('目标专项题库').locator('..')).toContainText(target.bankName);
  });

  await test.step('逐题核对本题、原题、来源及雷同比例，只能返回修改，目标模块仍为空', async () => {
    const result = await checkDraft(page, target, stems);
    expect(result).toMatchObject({
      exactQuestionCount: count, blockedCount: count, passCount: 6 - count,
      blockedIndexes: stems.slice(0, count).map((_, i) => i),
      passIndexes: stems.slice(count).map((_, i) => i + count),
      exactPaperSources: scenario === 'full' ? [{ paperId: source!.paperId, paperName: source!.paperName }] : [],
    });
    expect(result.matches).toHaveLength(count);
    const dialog = page.getByRole('dialog', { name: '发现重复试题，已拦截导入' });
    await expect(dialog).toContainText('完全雷同 ' + count + ' 道，相似 0 道。');
    await expect(dialog).toContainText('本次导入未保存任何题目，请返回修改后重新查重。');
    await expect(dialog.getByText('整卷完全雷同', { exact: true })).toHaveCount(scenario === 'full' ? 1 : 0);
    await expect(dialog.getByRole('button', { name: '继续保存' })).toHaveCount(0);
    for (let index = 0; index < count; index++) {
      expect(result.matches[index]).toMatchObject({
        index, category: 'exactDuplicate', similarity: 100, currentSnippet: stems[index], matchedSnippet: stems[index],
        ...(source ? { sourceType: 'LIBRARY_PAPER', sourceId: source.paperId } : { sourceType: 'SAME_BATCH' }),
      });
      await compareHit(dialog, index + 1, stems[index], source);
    }
    await dialog.getByRole('button', { name: '返回修改' }).click();
    await expect(dialog).toBeHidden();
    await expect(questionCards(page)).toHaveCount(6);
    expect(await subjectQuestions(admin, target.folderId)).toMatchObject({ totalCount: 0, records: [] });
  });
  if (scenario === 'full') return;

  await test.step('在复核页删除重复行，重查后仅保留未删试题，回读目标模块核对入库身份', async () => {
    // 同一文件只删第 2 题。跨库命中时从后向前删，防止行号变化导致误删。
    const removed = scenario === 'partial' ? [4, 3, 2, 1, 0] : [1];
    const cards = questionCards(page);
    for (const [step, index] of removed.entries()) {
      const card = cards.nth(index);
      await expect(card).toContainText(stems[index]);
      await card.hover();
      await card.getByText('删除', { exact: true }).click();
      await expect(cards).toHaveCount(5 - step);
    }
    const remaining = stems.filter((_, index) => !removed.includes(index));
    for (const [index, text] of remaining.entries()) await expect(cards.nth(index)).toContainText(text);
    const id = await saveRemaining(page, target, remaining);
    const saved = await subjectQuestions(admin, target.folderId);
    expect(saved.totalCount).toBe(remaining.length);
    expect(saved.records.map(record => record.question).sort()).toEqual([...remaining].sort());
    if (scenario === 'partial') {
      expect(saved.records).toMatchObject([{ id }]);
    } else {
      for (const record of saved.records) {
        expect(record.historySource).toMatchObject({ paperId: id, paperName: target.paperName, paperYear: 2026 });
      }
    }
  });
}
