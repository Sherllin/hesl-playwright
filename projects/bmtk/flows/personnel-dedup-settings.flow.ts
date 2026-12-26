import { randomUUID } from 'node:crypto';
import { sampleCode } from '../support/personnel';
import { expect, test } from '@playwright/test';
import type { Actors } from '../support/actors';
import { businessResponse, readApi, responseFor } from '../support/api';
import {
  assertBlocked, createPersonnelTag, previewImport, saveImport, subjectQuestions, type Tag,
} from '../question-bank/personnel-dedup.api';
import { setup } from './personnel-dedup.flow';

export async function runTagLifecycle(actors: Actors) {
  const { admin, create } = await setup(actors, 'UNUSED', 'template');
  const { page, token } = admin;
  const target = await create('标签管理');
  const run = randomUUID().slice(0, 8);
  const tag = await createPersonnelTag(admin, 'E2E征集' + run);
  const renamed = 'E2E复选' + run;
  const [questionId] = await saveImport(admin, target, ['E2E标注样本' + sampleCode()], [tag.name]);
  const list = (includeDisabled: boolean) =>
    readApi<Tag[]>(page.request, token, '/qrepo/personnel/tags?includeDisabled=' + includeDisabled);
  const tagPath = '/personnel/tags/' + tag.id;
  const checkQuestion = async (tags: Tag[]) => {
    const { records } = await subjectQuestions(admin, target.folderId);
    expect(records).toMatchObject([{ id: questionId, sourceTags: tags }]);
  };
  await page.goto('/question/course/manage?folderId=' + target.folderId + '&tab=questions');
  await page.getByTestId('subject-question-toolbar').getByRole('combobox', { name: '试题标签' }).click();
  await page.getByRole('button', { name: '管理试题标签' }).click();
  const dialog = page.getByRole('dialog', { name: '试题标签管理' });
  // 管理列表最多每页八条。若其他标签排在前面，逐页查找本次创建的 ID。
  const row = dialog.locator(`tr[data-row-key="${tag.id}"]`);
  await expect(dialog.getByRole('cell').filter({ hasText: /重命名/ }).first()).toBeVisible();
  while (await row.count() === 0) {
    const current = dialog.locator('.ant-pagination-item-active');
    const number = Number(await current.textContent());
    await dialog.locator('.ant-pagination-next:not(.ant-pagination-disabled)').click();
    await expect(current).toHaveText(String(number + 1));
  }
  await expect(row.getByText(tag.name, { exact: true })).toBeVisible();
  await expect(row.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  const toggle = row.getByRole('switch');
  await expect(toggle).toBeChecked();
  const changed = async (action: () => Promise<void>, status: 1 | 2) => {
    const [response] = await Promise.all([responseFor(page, 'PUT', tagPath), action()]);
    expect(await businessResponse(response)).toMatchObject({ id: tag.id, name: renamed, status });
    await expect(row.getByText(renamed, { exact: true })).toBeVisible();
    await expect(toggle).toBeChecked({ checked: status === 1 });
    await checkQuestion([{ id: tag.id, name: renamed }]);
  };
  await test.step('重命名保持标签 ID 和题目关联，停用后旧题保留显示且不可新选，再启用恢复', async () => {
    await row.getByRole('button', { name: '重命名' }).click();
    await row.getByRole('textbox').fill(renamed);
    await changed(() => row.getByRole('button', { name: /^保\s*存$/ }).click(), 1);
    await changed(() => toggle.click(), 2);
    expect((await list(false)).map(item => item.id)).not.toContain(tag.id);
    expect((await list(true)).find(item => item.id === tag.id)).toMatchObject({ name: renamed, status: 2, questionCount: 1 });
    await changed(() => toggle.click(), 1);
    expect((await list(false)).find(item => item.id === tag.id)).toMatchObject({ name: renamed, status: 1 });
  });
  await test.step('取消删除时保留绑定，确认删除时只解绑本轮试题并保留题目', async () => {
    const prompt = page.getByRole('dialog').filter({ hasText: '删除试题标签「' + renamed + '」？' });
    const remove = row.getByRole('button', { name: /^删\s*除$/ });
    await remove.click();
    await expect(prompt).toContainText('该标签已关联 1 道试题，确认删除后将自动解绑关联关系。');
    await prompt.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(prompt).toBeHidden();
    await checkQuestion([{ id: tag.id, name: renamed }]);
    await remove.click();
    await expect(prompt).toContainText('该标签已关联 1 道试题');
    const [deleted] = await Promise.all([
      responseFor(page, 'DELETE', tagPath), prompt.getByRole('button', { name: '确认删除' }).click(),
    ]);
    expect(new URL(deleted.url()).searchParams.get('force')).toBe('true');
    expect(await businessResponse(deleted)).toEqual({ deleted: true, unboundCount: 1 });
    await expect(row).toHaveCount(0);
    expect((await list(true)).map(item => item.id)).not.toContain(tag.id);
    await checkQuestion([]);
  });
}

// 独立编码与单个汉字交替，避免同一词多次出现改变余弦权重，也避免上一次运行的样本互相命中。
// 业务分词器对两组分别产生 19 / 20 个词，替换末尾三个词后四舍五入得到 84 / 85 分。
export function boundarySample(length: 19 | 20) {
  const code = () => 'E2E' + randomUUID().slice(0, 8);
  const tokens = [...'春夏秋冬东西南北上下'].flatMap(word => [code(), word]).slice(0, length);
  const suffix = length === 19 ? [code(), '火', code()] : ['海', code(), '浪'];
  return { original: tokens.join(''), changed: tokens.slice(0, -3).concat(suffix).join('') };
}

export async function runThresholdBoundary(actors: Actors) {
  const { admin, create } = await setup(actors, 'UNUSED', 'template');
  const { page } = admin;
  await test.step('只读核对全局阈值，环境不符时在新建测试数据前报错', async () => {
    const [config] = await Promise.all([
      responseFor(page, 'GET', '/ai-review/global-config'), page.goto('/review/settings'),
    ]);
    const { plagiarismConfig } = await businessResponse<{
      plagiarismConfig: { similarityThreshold: number; enableLlmVerification: boolean };
    }>(config);
    expect(plagiarismConfig.similarityThreshold, '边界用例需要查重阈值为 85% 的测试环境').toBe(85);
    await expect(page.getByText('使用 AI 辅助查重判断', { exact: true })).toBeVisible();
    if (plagiarismConfig.enableLlmVerification) {
      await expect(page.getByRole('slider', { name: '相似度判定阈值' })).toHaveValue('85');
    } else {
      await expect(page.getByTestId('admin-ai-review-threshold-panel')).toHaveCount(0);
    }
  });
  const source = await create('阈值来源');
  const target = await create('阈值复核');
  const below = boundarySample(19);
  const equal = boundarySample(20);
  const [, matched] = await saveImport(admin, source, [below.original, equal.original]);
  const items = [below.changed, equal.changed];
  await test.step('84% 题通过，85% 题按相似拦截，整单零入库', async () => {
    expect(await previewImport(admin, target, items)).toMatchObject({
      scope: 'GLOBAL_ALL_QUESTIONS', threshold: 85, passIndexes: [0], blockedIndexes: [1],
      exactQuestionCount: 0, approxQuestionCount: 1, skippedQuestionLabels: [],
      matches: [{ index: 1, category: 'textApprox', similarity: 85, sourceType: 'BANK_QUESTION', sourceId: matched }],
    });
    await assertBlocked(admin, target, items, [1]);
  });
  await test.step('单独保存阈值前一分的题，回读核对题干和唯一 ID', async () => {
    const [id] = await saveImport(admin, target, [below.changed]);
    expect(await subjectQuestions(admin, target.folderId)).toMatchObject({
      total: 1, records: [{ id, question: below.changed }],
    });
  });
}
