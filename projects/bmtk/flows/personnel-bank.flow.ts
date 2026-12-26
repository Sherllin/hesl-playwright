import { randomUUID } from 'node:crypto';
import { sampleCode } from '../support/personnel';
import { expect, test, type Page, type Route, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';
import { HistoryImportPage } from '../paper-make/template-import/history-import.page';
import { BankPage } from '../question-bank/bank.page';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { baseTypes } from '../question-bank/personnel-bank.presets';
import { downloadTemplates, fillTemplate } from '../question-bank/personnel-bank.templates';
import type { Actor } from '../support/actors';
import { businessResponse, parseJson, readApi, responseFor } from '../support/api';
import { paperScores } from '../support/paper-scores';

const runName = () => 'E2E-录题-' + randomUUID().slice(0, 12);
const confirmButton = /^确\s*定$/;

export async function checkedSave(page: Page, path: '/personnel/import/questions' | '/qrepo/paper') {
  const [saved] = await Promise.all([
    responseFor(page, 'POST', path),
    (async () => {
      const [checked] = await Promise.all([
        responseFor(page, 'POST', '/paper/import-text-check'),
        page.getByRole('button', { name: '保存试卷', exact: true }).click(),
      ]);
      const result = await businessResponse<{
        blockedCount: number; skippedQuestionLabels: string[]; skippedSourceQuestionCount: number;
      }>(checked);
      expect(result).toMatchObject({ blockedCount: 0, skippedQuestionLabels: [] });
      // 全库存在纯媒体来源时需要确认提示，本次导入的文字题必须已参加查重。
      if (result.skippedSourceQuestionCount > 0) {
        const note = page.getByRole('dialog', { name: '历史试卷查重提示' });
        await expect(note).toContainText('无可比较文字');
        await note.getByRole('button', { name: '继续保存' }).click();
      }
    })(),
  ]);
  return saved;
}

export async function reserveJourney(page: Page, python: string, info: TestInfo) {
  await runPython(python, 'import openpyxl');
  const bank = new PersonnelBankPage(page);
  const name = runName();
  const bankName = name + '-专项';
  const paperName = name + '-储备';
  const stem = 'E2E 编号' + sampleCode() + '立春属于哪个季节？';
  const bankId = await test.step('普通模块默认六种题型、允许删除，专项题库详情已撤下直接录题入口', async () => {
    await bank.createFolder(name);
    await bank.checkSettings(name, baseTypes, false);
    const id = await bank.createBank(name, bankName);
    await new BankPage(page).openProjectBank(bankName);
    await expect(page.getByRole('button', { name: '新建题目' })).toHaveCount(0);
    await bank.openFolder(name);
    return id;
  });

  const questionId = await test.step('专项题库下载通用模板、复核单选题并将历史试题切换为储备题', async () => {
    const dialog = await bank.openImport('template');
    const source = await downloadTemplates(page, dialog, info, python);
    const fixture = info.outputPath(paperName + '.xlsx');
    await fillTemplate(python, source, fixture, stem, 'reserve');
    const draft = await new HistoryImportPage(page).importTemplate(fixture, paperName);
    expect(draft.qrPaperQuestionDTOList).toHaveLength(1);
    expect(draft.qrPaperQuestionDTOList[0].questionContent).toContain(stem);
    await expect(page.getByRole('radio', { name: '历史试题' })).toBeChecked();
    const target = page.getByText('目标专项题库', { exact: true }).locator('..');
    await expect(target).toHaveCount(0);
    await page.getByRole('radio', { name: '储备题' }).check();
    await expect(target).toContainText(bankName);
    await paperScores(page, [2]);
    await expect(page.getByText(/总共\s*1\s*题，\s*2\s*分/)).toBeVisible();
    const saved = await checkedSave(page, '/personnel/import/questions');
    expect(parseJson(saved.request().postData()!)).toMatchObject({ bankId, usageType: 'UNUSED', importMode: 'template' });
    const result = await businessResponse<{ importedQuestionIds: string[]; importedCount: number; blockedCount: number }>(saved);
    expect(result).toMatchObject({ importedCount: 1, blockedCount: 0 });
    expect(result.importedQuestionIds).toHaveLength(1);
    const id = result.importedQuestionIds[0];
    expect(id).toMatch(/^\d+$/);
    await expect(page).toHaveURL(/tab=questions/);
    return id;
  });

  await test.step('只对本轮唯一题目核验展开、收起、设为不可用、恢复可用及手工已用', async () => {
    const owned = page.getByRole('checkbox', { name: '选择项目题 ' + questionId, exact: true });
    await expect(owned).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^选择项目题 / })).toHaveCount(1);
    await expect(page.getByText(stem, { exact: false })).toBeVisible();
    await expect(page.getByText('可用', { exact: true })).toBeVisible();
    await owned.check();
    await page.getByRole('button', { name: '批量设为不可用', exact: true }).click();
    const batch = page.getByRole('dialog', { name: /设为不可用（共\s*1\s*题）/ });
    await expect(batch).toBeVisible();
    await batch.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(batch).toBeHidden();
    await owned.uncheck();
    for (const action of [/^展\s*开$/, /^收\s*起$/]) {
      await expect(page.locator('body')).not.toContainText(/入库方式|储备题未使用|\.xlsx/);
      await page.getByRole('button', { name: action }).click();
    }
    for (const status of ['不可用', '可用']) {
      const action = '设为' + status;
      await page.getByRole('button', { name: action, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: new RegExp('^' + action) });
      const [saved] = await Promise.all([
        responseFor(page, 'PUT', '/bankFolder/project-question-availability'),
        dialog.getByRole('button', { name: confirmButton }).click(),
      ]);
      expect(await businessResponse(saved)).toMatchObject({
        questionId, availabilityStatus: status === '可用' ? 'AVAILABLE' : 'UNAVAILABLE',
      });
      await expect(page.getByText(status, { exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '标记已用', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /手工标记为已使用/ });
    const submit = dialog.getByRole('button', { name: confirmButton });
    const year = dialog.getByRole('textbox', { name: '使用年份' });
    for (const invalid of ['', '1899', '2100']) {
      await year.fill(invalid);
      await expect(submit).toBeDisabled();
    }
    await year.fill('2026');
    await dialog.getByLabel('使用考试说明（选填）').fill(name);
    const [saved] = await Promise.all([responseFor(page, 'PUT', '/bankFolder/questions/mark-used'), submit.click()]);
    expect(await businessResponse(saved)).toMatchObject({ successCount: 1, failureCount: 0 });
    await expect(page.getByText('手工已用 · 2026年', { exact: true })).toBeVisible();
    await page.reload();
    await expect(owned).toBeVisible();
    await expect(page.getByText('手工已用 · 2026年', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '标记已用', exact: true })).toHaveCount(0);
  });
}

export async function aiFallback(admin: Actor) {
  const { page } = admin;
  const bank = new PersonnelBankPage(page);
  const name = runName();
  await bank.createFolder(name);
  await bank.openFolder(name);
  await page.getByRole('tab', { name: '试卷库', exact: true }).click();
  await test.step('模板导入拒绝大于 20 MB 的文件和第 21 份试卷，保留已选文件', async () => {
    const template = await bank.openImport('template');
    const input = template.locator('input[type=file]');
    const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    // 只经过文件选择校验，不提交占位文件。模板文件与 AI 文件分别维护队列。
    await input.setInputFiles({ name: name + '-过大.xlsx', mimeType, buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
    await expect(page.getByText('上传文件大小超出限制（最大 20 MB）', { exact: true })).toBeVisible();
    await expect(template.getByRole('button', { name: /^导\s*入$/ })).toBeDisabled();
    await input.setInputFiles(Array.from({ length: 20 }, (_, index) => ({
      name: name + '-' + index + '.xlsx', mimeType, buffer: index === 0 ? Buffer.alloc(20 * 1024 * 1024) : Buffer.from('E2E'),
    })));
    const years = template.getByRole('textbox', { name: /^E2E-.*试卷年份$/ });
    await expect(years).toHaveCount(20);
    await input.setInputFiles({ name: name + '-超量.xlsx', mimeType, buffer: Buffer.from('E2E') });
    await expect(page.getByText('单次上传文件数量超出限制（最多 20 份）', { exact: true })).toBeVisible();
    await expect(years).toHaveCount(20);
    await expect(template.getByText(name + '-超量.xlsx', { exact: true })).toHaveCount(0);
    await template.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(template).toBeHidden();
  });
  const dialog = await bank.openImport('ai');
  const { aiReviewEnabled } = await readApi<{ aiReviewEnabled: boolean }>(page.request, admin.token, '/system/capabilities');
  expect(typeof aiReviewEnabled).toBe('boolean');
  await dialog.locator('input[type=file]').setInputFiles({
    name: name + '.txt', mimeType: 'text/plain', buffer: Buffer.from('E2E 合成空白卷'),
  });
  await dialog.getByRole('textbox', { name: name + '试卷年份', exact: true }).fill('2026');
  // 仅此页本次合成卷的上传失败，不上传到 AI 服务，不伪造解析结果。
  let aborted = false;
  const upload = /\/qrepo\/upload(?:\?|$)/;
  const failUpload = async (route: Route) => { aborted = true; await route.abort('internetdisconnected'); };
  await page.route(upload, failUpload);
  try {
    await dialog.getByRole('button', { name: /^导\s*入$/ }).click();
    const skipParse = dialog.getByRole('button', { name: '跳过解析，直接进入内容页' });
    await expect(skipParse).toBeEnabled();
    expect(aborted).toBe(aiReviewEnabled);
    if (!aiReviewEnabled) await expect(dialog).toContainText('自动解析未开启');
    await skipParse.click();
  } finally {
    await page.unroute(upload, failUpload);
  }
  await expect(page).toHaveURL(/\/create\/paper\?.*draftId=/);
  await expect(page.getByRole('textbox', { name: '请输入试卷标题', exact: true })).toHaveValue(name);
  await expect(page.getByText(/总共\s*0\s*题，\s*0\s*分/)).toBeVisible();
  await expect(page.getByRole('radio', { name: '历史试题' })).toBeChecked();
}

export async function compositeJourney(page: Page, python: string, info: TestInfo) {
  await runPython(python, 'import openpyxl');
  const bank = new PersonnelBankPage(page);
  const name = runName();
  await bank.createFolder(name);
  await bank.openFolder(name);
  await page.getByRole('tab', { name: '试卷库', exact: true }).click();
  const dialog = await bank.openImport('template');
  const source = await downloadTemplates(page, dialog, info, python);
  const paper = name + '-组合';
  const fixture = info.outputPath(paper + '.xlsx');
  await fillTemplate(python, source, fixture, paper, 'composite');
  const draft = await new HistoryImportPage(page).importTemplate(fixture, paper);
  expect(draft.qrPaperQuestionDTOList).toHaveLength(6);
  const composite = draft.qrPaperQuestionDTOList.find(row => row.questionContent.includes('甲组3人'));
  expect(composite, '复核页必须保留组合题').toBeDefined();
  expect(parseJson<{ subQuestions: unknown[] }>(composite!.questionContent).subQuestions).toHaveLength(2);
  // 五道简答加一道组合，组合题两小问各1分，父题不能再计一次。
  await paperScores(page, [1, 1, 1, 1, 1, 1, 1]);
  await expect(page.getByText(/总共\s*6\s*题，\s*7\s*分/)).toBeVisible();
  expect(await paperScores(page)).toEqual([1, 1, 1, 1, 1, 1, 1]);
}
