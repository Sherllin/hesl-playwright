import { randomUUID } from 'node:crypto';
import { sampleCode } from '../support/personnel';
import { expect, test } from '@playwright/test';
import type { Actors } from '../support/actors';
import { businessResponse, readApi, responseFor } from '../support/api';
import { openTemplateImport } from '../support/template-import-entry';
import { BankPage } from '../question-bank/bank.page';
import { assertRejectedSave, previewImport, saveImport, subjectQuestions, type Destination } from '../question-bank/personnel-dedup.api';

export async function runNormalComparison(actors: Actors, baseURL: string) {
  const admin = await actors.get('admin');
  const { page, token } = admin;
  expect(new URL(page.url()).origin, '当前登录站点必须是高校站点').toBe(baseURL);
  const capabilities = await readApi<{ examScene: string }>(page.request, token, '/system/capabilities');
  expect(capabilities.examScene, '高校版对照只允许在 normal 测试环境创建数据').toBe('normal');

  const bank = new BankPage(page);
  const run = randomUUID().slice(0, 8);
  async function createSubject(label: string) {
    const name = 'E2E学科' + label + run;
    const [created] = await Promise.all([
      responseFor(page, 'POST', '/bankFolder/add'), bank.createFolder(name),
    ]);
    const folderId = await businessResponse<string>(created);
    expect(folderId).toMatch(/^\d+$/);
    return { name, folderId };
  }
  async function createBank(subject: { name: string; folderId: string }, label: string) {
    const name = 'E2E项目库' + label + run;
    await bank.createProjectBank(subject.name, name);
    expect(new URL(page.url()).searchParams.get('folderId')).toBe(subject.folderId);
    const row = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
    await expect(row).toHaveCount(1);
    const bankId = await row.getAttribute('data-row-key');
    expect(bankId).toMatch(/^\d+$/);
    const destination: Destination = {
      folderId: subject.folderId, bankId: bankId!, paperName: name + '卷', paperYear: 2025,
      usageType: 'UNUSED', importMode: 'template',
    };
    return { ...destination, name };
  }
  const { source, same, other } = await test.step('学科题库下创建项目题库，确认模板导入入口，详情页无直接新建题目入口', async () => {
    const first = await createSubject('甲');
    const source = await createBank(first, '来源');
    const dialog = page.getByRole('dialog', { name: '模板导入', exact: true });
    await openTemplateImport(page, '试卷导入', dialog);
    for (const format of ['Word', 'Excel']) {
      await expect(dialog.getByRole('button', { name: new RegExp('下载 ' + format + ' 模板$') })).toBeVisible();
    }
    await dialog.locator('.ant-modal-close').click();
    await expect(dialog).toBeHidden();
    await bank.openProjectBank(source.name);
    expect(new URL(page.url()).pathname).toBe('/question/course/manage/' + source.bankId);
    await expect(page.getByTestId('subject-question-toolbar')).toBeVisible();
    await expect(page.getByRole('button', { name: '新建题目', exact: true })).toHaveCount(0);
    const same = await createBank(first, '同科');
    const other = await createBank(await createSubject('乙'), '跨科');
    expect(other.folderId).not.toBe(first.folderId);
    expect(new Set([source.bankId, same.bankId, other.bankId]).size).toBe(3);
    return { source, same, other };
  });

  const stems = ['E2E储备档案' + sampleCode(), 'E2E往年索引' + sampleCode()];
  const [questionId] = await saveImport(admin, source, [stems[0]]);
  const [paperId] = await saveImport(admin, { ...source, usageType: 'USED_HISTORY', paperYear: 2018 }, [stems[1]]);
  for (const usageType of ['UNUSED', 'USED_HISTORY'] as const) {
    await test.step((usageType === 'UNUSED' ? '储备题' : '历史试卷') + '预检同学科命中来源题库和旧卷，另一学科两题均通过', async () => {
      expect(await previewImport(admin, { ...same, usageType }, stems)).toMatchObject({
        scope: 'SUBJECT_ALL_QUESTIONS', blockedIndexes: [0, 1], passCount: 0, exactQuestionCount: 2,
        matches: [
          { index: 0, sourceType: 'BANK_QUESTION', sourceId: questionId, sourceName: source.name, similarity: 100 },
          { index: 1, sourceType: 'LIBRARY_PAPER', sourceId: paperId, usageYear: 2018, similarity: 100 },
        ],
      });
      // 预检只有学科 ID。再向同学科第二个项目库正式提交储备题，历史卷按学科保存。
      await assertRejectedSave(admin, { ...same, usageType }, stems, [0, 1]);
      const unchanged = await subjectQuestions(admin, same.folderId);
      expect(unchanged.totalCount).toBe(2);
      expect(unchanged.records).toHaveLength(2);
      expect(unchanged.records).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: questionId, projectBankId: source.bankId, question: stems[0] }),
        expect.objectContaining({ historySource: expect.objectContaining({ paperId }), question: stems[1] }),
      ]));
      expect(await previewImport(admin, { ...other, usageType }, stems)).toMatchObject({
        scope: 'SUBJECT_ALL_QUESTIONS', blockedCount: 0, matches: [], passIndexes: [0, 1], skippedQuestionLabels: [],
      });
    });
  }
  await test.step('跨学科正式保存，核对两科题量和试题归属', async () => {
    const [otherQuestionId] = await saveImport(admin, other, [stems[0]]);
    const [otherPaperId] = await saveImport(admin, { ...other, usageType: 'USED_HISTORY' }, [stems[1]]);
    expect(otherQuestionId).not.toBe(questionId);
    expect(otherPaperId).not.toBe(paperId);
    for (const [target, id, historyId] of [[source, questionId, paperId], [other, otherQuestionId, otherPaperId]] as const) {
      const questions = await subjectQuestions(admin, target.folderId);
      expect(questions.totalCount).toBe(2);
      expect(questions.records).toEqual(expect.arrayContaining([
        expect.objectContaining({ id, projectBankId: target.bankId, question: stems[0] }),
        expect.objectContaining({ historySource: expect.objectContaining({ paperId: historyId }), question: stems[1] }),
      ]));
    }
  });
}
