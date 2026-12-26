import { randomUUID } from 'node:crypto';
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';
import { HistoryImportPage } from '../paper-make/template-import/history-import.page';
import { paperScores } from '../support/paper-scores';
import { downloadTemplates, fillTemplate } from '../question-bank/personnel-bank.templates';
import type { Actor, Actors } from '../support/actors';
import { businessResponse, responseFor } from '../support/api';
import { requirePersonnel, sampleCode } from '../support/personnel';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import {
  assertBlocked, checkImport, createPersonnelTag, saveImport, subjectQuestions,
  type Check, type Destination, type ImportMode, type SubjectPage, type Tag, type Usage,
} from '../question-bank/personnel-dedup.api';

const unique = () => randomUUID().slice(0, 8);
// 每道题独立生成样本，避免上一轮留下的相似题干污染本轮的阴性对照。
const stem = (prompt: string) => `E2E ${prompt}：${sampleCode()}`;

export async function setup(actors: Actors, usageType: Usage, importMode: ImportMode) {
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  const banks = new PersonnelBankPage(admin.page);
  async function create(label: string) {
    const name = `E2E${label}${unique()}`;
    const bankName = `${name}专项`;
    const folderId = await banks.createFolder(name);
    const bankId = await banks.createBank(name, bankName);
    return { folderId, bankId, bankName, paperName: `${name}卷`, paperYear: 2025, usageType, importMode };
  }
  return { admin, create };
}

async function recheckAndSave(admin: Actor, target: Destination, revised: string[]) {
  await checkImport(admin, target, revised, []);
  const ids = await saveImport(admin, target, revised);
  const page = await subjectQuestions(admin, target.folderId);
  expect(page.total).toBe(revised.length);
  expect(page.records.map(row => row.question).sort()).toEqual([...revised].sort());
  if (target.usageType === 'USED_HISTORY') {
    for (const row of page.records) {
      expect(row.historySource).toMatchObject({
        paperId: ids[0], paperYear: target.paperYear, paperName: target.paperName,
      });
    }
  } else {
    expect(page.records.map(row => row.id).sort()).toEqual([...ids].sort());
  }
  return ids;
}

export async function runGlobalDedup(actors: Actors, usage: Usage, mode: ImportMode) {
  const { admin, create } = await setup(actors, usage, mode);
  const source = await create('来源');
  const target = await create('查重');
  expect(target.folderId).not.toBe(source.folderId);
  const items = [stem('列出样品编码'), stem('写出观测序列'), stem('归纳资料要点')];
  const oldTag = `E2E历年${unique()}`;
  const newTag = `E2E储备${unique()}`;
  const [qid] = await saveImport(admin, { ...source, usageType: 'UNUSED' }, [items[0]], [newTag]);
  const [paperId] = await saveImport(admin, { ...source, usageType: 'USED_HISTORY', paperYear: 2018 },
    [items[1]], [oldTag]);

  await test.step('在另一模块预检，两道命中分别指向原专项和 2018 年历史卷，第三道为新题', async () => {
    const result = await checkImport(admin, target, items, [0, 1]);
    expect(result.matches).toMatchObject([
      { index: 0, category: 'exactDuplicate', similarity: 100, sourceType: 'BANK_QUESTION',
        sourceId: qid, sourceName: source.bankName, usageStatus: '未使用', sourceTags: [newTag] },
      { index: 1, category: 'exactDuplicate', similarity: 100, sourceType: 'LIBRARY_PAPER',
        sourceId: paperId, sourceName: source.paperName, usageStatus: '已使用', usageYear: 2018, sourceTags: [oldTag] },
    ]);
  });
  await test.step('保存时再次拦截，连新题也不得部分入库', () => assertBlocked(admin, target, items, [0, 1]));
  await test.step('修改两道重复题，原新题不变，重查后只入库修改后的整份试卷', async () => {
    await recheckAndSave(admin, target, [stem('分析气象图谱'), stem('解释航线代号'), items[2]]);
  });
}

export async function runSameBatchDedup(actors: Actors) {
  const { admin, create } = await setup(actors, 'USED_HISTORY', 'template');
  const target = await create('批内');
  const repeated = stem('复述出土文献序号');
  const items = [repeated, repeated, stem('说明潮汐表')];
  await test.step('同卷第 1、2 题双向命中，排除自身和无关题', async () => {
    const result = await checkImport(admin, target, items, [0, 1]);
    expect(result.matches).toMatchObject([0, 1].map(index => ({
      index, questionLabel: `第${index + 1}题`, sourceType: 'SAME_BATCH',
      sourceName: `本次导入 · 第${2 - index}题`, category: 'exactDuplicate', similarity: 100,
    })));
    await assertBlocked(admin, target, items, [0, 1]);
  });
  await test.step('删除第二题后重查通过，重新导入相同试卷时两题全中并定位原卷', async () => {
    const revised = [repeated, items[2]];
    const [paperId] = await recheckAndSave(admin, target, revised);
    const result = await checkImport(admin, { ...target, paperName: `${target.paperName}副本` }, revised, [0, 1]);
    expect(result.exactPaperSources).toEqual([{ paperId, paperName: target.paperName }]);
    expect(result.matches).toMatchObject([0, 1].map(index => ({
      index, sourceType: 'LIBRARY_PAPER', sourceId: paperId, similarity: 100,
    })));
  });
}

async function pickTag(page: Page, scope: Locator, name: string) {
  const input = scope.getByRole('combobox', { name: '试题标签', exact: true });
  await input.click();
  await input.fill(name);
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content')
    .filter({ hasText: new RegExp(`^${name}$`) }).click();
  if (await input.getAttribute('aria-expanded') === 'true') await input.press('Escape');
}

export async function runBatchTags(actors: Actors) {
  const { admin, create } = await setup(actors, 'UNUSED', 'template');
  const { page } = admin;
  const target = await create('批标');
  const oldTag = await createPersonnelTag(admin, `E2E原有${unique()}`);
  const items = [stem('写出珍稀物种编号'), stem('找出对照样本'), stem('列举史料索引')];
  const [selected, control] = await saveImport(admin, target, items.slice(0, 2), [oldTag.name]);
  const [paperId] = await saveImport(admin, { ...target, usageType: 'USED_HISTORY' }, [items[2]], [oldTag.name]);
  const before = await subjectQuestions(admin, target.folderId);
  expect(before.total).toBe(3);
  const history = before.records.find(row => row.historySource?.paperId === paperId);
  if (!history) throw new Error('未找到本次导入的历史题');
  await page.goto(`/question/course/manage?folderId=${target.folderId}&tab=questions`);
  const reserves = (id: string) => page.getByRole('checkbox', { name: `选择项目题 ${id}`, exact: true });
  const historical = page.getByRole('checkbox', { name: `选择题目 ${target.paperYear} 年第 1 题`, exact: true });
  const toolbar = page.getByTestId('subject-question-toolbar');
  const added = await test.step('从筛选栏打开标签管理，新标签默认启用且关联题数为零', async () => {
    await expect(page.getByText('当前结果 3 道', { exact: true })).toBeVisible({ timeout: 30_000 });
    await toolbar.getByRole('combobox', { name: '试题标签', exact: true }).click();
    await page.getByRole('button', { name: '管理试题标签' }).click();
    const dialog = page.getByRole('dialog', { name: '试题标签管理' });
    const input = dialog.getByPlaceholder(/^输入试题标签名称/);
    await expect(input).toHaveAttribute('maxlength', '30');
    const name = `E2E追加${unique()}`;
    await input.fill(name);
    const [response] = await Promise.all([
      responseFor(page, 'POST', '/personnel/tags'),
      dialog.getByRole('button', { name: '新增标签' }).click(),
    ]);
    const tag = await businessResponse<Tag>(response);
    expect(tag).toMatchObject({ id: expect.stringMatching(/^\d+$/), name, status: 1, questionCount: 0 });
    const row = dialog.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
    await expect(row.getByRole('switch')).toBeChecked();
    const [refreshed] = await Promise.all([
      responseFor(page, 'GET', '/bankFolder/subject-questions'),
      dialog.locator('.ant-modal-close').click(),
    ]);
    await businessResponse<SubjectPage>(refreshed);
    await expect(dialog).toBeHidden();
    return tag;
  });
  await test.step('勾选一道储备题和一道历史题，向两者追加同一标签', async () => {
    await reserves(selected).check();
    await historical.check();
    await expect(reserves(control)).not.toBeChecked();
    await page.getByRole('button', { name: '批量打标签' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: '批量标注试题标签（共 2 题）' });
    await pickTag(page, dialog, added.name);
    const [response] = await Promise.all([
      responseFor(page, 'PUT', '/personnel/questions/tags/batch'),
      dialog.getByRole('button', { name: '确认标注' }).click(),
    ]);
    expect(response.request().postDataJSON()).toMatchObject({
      questionIds: [selected], historyQuestionIds: [history.id], tags: [added.name],
    });
    const data = await businessResponse<{ updatedCount: number }>(response);
    expect(data.updatedCount).toBe(2);
    await expect(dialog).toBeHidden();
  });
  await test.step('回读原标签保留，未勾选题不变；刷新后用新增标签筛选，排除对照题', async () => {
    const after = await subjectQuestions(admin, target.folderId);
    expect(after.total).toBe(3);
    for (const id of [selected, history.id, control]) {
      const tags = after.records.find(record => record.id === id)?.sourceTags;
      expect(tags?.map(tag => tag.id).sort()).toEqual(id === control ? [oldTag.id] : [oldTag.id, added.id].sort());
    }
    await page.reload();
    await expect(reserves(control)).toBeVisible({ timeout: 30_000 });
    const [filtered] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname.endsWith('/bankFolder/subject-questions') &&
          url.searchParams.get('folderId') === target.folderId && url.searchParams.get('tagId') === added.id;
      }),
      pickTag(page, toolbar, added.name),
    ]);
    const { records, total } = await businessResponse<SubjectPage>(filtered);
    expect(total).toBe(2);
    expect(records.map(row => row.id).sort()).toEqual([selected, history.id].sort());
    await expect(page.getByText('当前结果 2 道', { exact: true })).toBeVisible();
    await expect(reserves(selected)).toBeVisible();
    await expect(historical).toBeVisible();
    await expect(reserves(control)).toHaveCount(0);
  });
}

export async function runTemplateBlock(actors: Actors, python: string, info: TestInfo) {
  await runPython(python, 'import openpyxl');
  const { admin, create } = await setup(actors, 'USED_HISTORY', 'template');
  const source = await create('往年');
  const question = stem('解释图例符号');
  const tag = 'E2E来源' + unique();
  const [paperId] = await saveImport(admin, { ...source, paperYear: 2018 }, [question], [tag]);
  const target = await create('复核');
  const { page } = admin;
  await test.step('用通用 Excel 模板向另一个模块导入相同的简答题', async () => {
    const dialog = await new PersonnelBankPage(page).openImport('template');
    const template = await downloadTemplates(page, dialog, info, python);
    const path = info.outputPath(target.paperName + '.xlsx');
    await fillTemplate(python, template, path, question, 'short');
    const imported = await new HistoryImportPage(page).importTemplate(path, target.paperName);
    expect(imported.qrPaperQuestionDTOList).toHaveLength(1);
    expect(imported.qrPaperQuestionDTOList[0].questionContent).toContain(question);
    await paperScores(page, [1]);
  });
  for (const usage of ['历史试题', '储备题']) {
    await test.step(usage + '复核页展示整卷雷同与准确来源，只有返回修改且不落库', async () => {
      await page.getByRole('radio', { name: usage, exact: true }).check();
      if (usage === '储备题') await expect(page.getByText('目标专项题库').locator('..')).toContainText(target.bankName);
      const [checked] = await Promise.all([
        responseFor(page, 'POST', '/paper/import-text-check'),
        page.getByRole('button', { name: '保存试卷', exact: true }).click(),
      ]);
      expect(checked.request().postDataJSON()).toMatchObject({
        folderId: target.folderId, usageType: usage === '储备题' ? 'UNUSED' : 'USED_HISTORY',
      });
      expect(await businessResponse<Check>(checked)).toMatchObject({
        blockedIndexes: [0], exactPaperSources: [{ paperId, paperName: source.paperName }],
      });
      const dialog = page.getByRole('dialog', { name: /发现重复试题，已拦截导入/ });
      await expect(dialog).toContainText('整卷完全雷同');
      await expect(dialog).toContainText(source.paperName);
      await expect(dialog).toContainText('已使用 · 2018年');
      await expect(dialog).toContainText(tag);
      await expect(dialog).toContainText('100%');
      await expect(dialog.getByRole('button', { name: '继续保存' })).toHaveCount(0);
      await dialog.getByRole('button', { name: '返回修改' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByPlaceholder('请输入试卷标题')).toHaveValue(target.paperName);
      expect(await subjectQuestions(admin, target.folderId)).toMatchObject({ total: 0, records: [] });
    });
  }
}
