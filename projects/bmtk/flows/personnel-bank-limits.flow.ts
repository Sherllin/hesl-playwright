import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page, type Route, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { downloadTemplates, fillLimitTemplate } from '../question-bank/personnel-bank.templates';
import { businessResponse, type Envelope, parseJson } from '../support/api';

const limitWarning = '文档题目数量超出限制（上限 2000 题，已识别 2001 题）';
const counts = [2000, 2001] as const;
const title = (count: number) => 'E2E容量' + count;
const enter = (dialog: Locator) => dialog.getByRole('button', { name: /^导\s*入$/ }).click();

async function start(page: Page, mode: 'ai' | 'template') {
  const bank = new PersonnelBankPage(page);
  const name = 'E2E-容量-' + randomUUID().slice(0, 10);
  await bank.createFolder(name);
  await bank.openFolder(name);
  await page.getByRole('tab', { name: '试卷库', exact: true }).click();
  return bank.openImport(mode);
}

async function fillYears(dialog: Locator) {
  for (const count of counts) {
    await dialog.getByRole('textbox', { name: title(count) + '试卷年份', exact: true }).fill('2026');
  }
}

async function verifyLimit(dialog: Locator) {
  // 同一批的超限文件保留失败记录，不能直接跳转编辑页而丢弃另一份的结果。
  await expect(dialog).toContainText(limitWarning, { timeout: 90_000 });
  await expect(dialog.getByText('导入完成，2000 道题', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByRole('button', { name: '进入编辑' })).toHaveCount(1);
}

export async function templateLimits(page: Page, python: string, info: TestInfo) {
  await runPython(python, 'import openpyxl');
  const dialog = await start(page, 'template');
  const original = await downloadTemplates(page, dialog, info, python);
  const files: string[] = [];
  for (const count of counts) {
    const path = info.outputPath(title(count) + '.xlsx');
    await fillLimitTemplate(python, original, path, count);
    files.push(path);
  }
  await dialog.locator('input[type=file]').setInputFiles(files);
  await fillYears(dialog);
  const [[accepted, rejected]] = await Promise.all([
    Promise.all(counts.map(count => page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname.endsWith('/paper/import-template') &&
        url.searchParams.get('paperName') === title(count);
    }, { timeout: 180_000 }))),
    enter(dialog),
  ] as const);
  expect((await businessResponse<{ qrPaperQuestionDTOList: unknown[] }>(accepted)).qrPaperQuestionDTOList).toHaveLength(2000);
  expect(rejected.ok()).toBe(true);
  expect(parseJson<Envelope<null>>(await rejected.text())).toMatchObject({ code: '10302', message: limitWarning, data: null });
  await verifyLimit(dialog);
}

function taskResult(count: number) {
  return {
    questionCount: count, isComplete: true,
    tree: { questions: [{
      title: '简答题', question_count: count,
      children: Array.from({ length: count }, (_, index) => ({
        content: 'E2E边界样本' + (index + 1) + '的序号是多少？',
        answer_text: String(index + 1), numbering_description: String(index + 1),
      })),
    }] },
  };
}

// 只控制外部解析器的提交和轮询。文件上传、前端归一化、生成草稿及保存都走产品逻辑。
export async function withParser(page: Page, samples: Map<string, 'timeout' | 2000 | 2001>, run: () => Promise<void>) {
  const jobs = new Map<string, { name: string; statusRead: boolean }>();
  const api = /\/external-paper-parse\/(?:parse|tasks\/[^/]+\/status)(?:\?|$)/;
  const respond = async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/parse') && request.method() === 'POST') {
      const body = request.postDataBuffer()?.toString('utf8') ?? '';
      const taskId = body.match(/name="taskId"\r?\n\r?\n(paper-parse-[a-z0-9-]+)/i)?.[1];
      const name = body.match(/filename="([^"]+)"/)?.[1];
      if (!taskId || !name || !samples.has(name) || jobs.has(taskId)) return route.abort();
      jobs.set(taskId, { name, statusRead: false });
      return route.fulfill({ status: 202, json: { taskId, status: 'pending' } });
    }
    const taskId = path.split('/').at(-2)!;
    const job = jobs.get(taskId);
    if (request.method() !== 'GET' || !job) return route.abort();
    job.statusRead = true;
    const count = samples.get(job.name)!;
    const task = count === 'timeout'
      ? { taskId, status: 'failed', error: { code: 'TIMEOUT', message: '解析超时' } }
      : { taskId, status: 'success', result: taskResult(count) };
    return route.fulfill({ json: task });
  };
  await page.route(api, respond);
  try {
    await run();
    expect([...jobs.values()].map(job => job.name).sort()).toEqual([...samples.keys()].sort());
    for (const job of jobs.values()) expect(job.statusRead).toBe(true);
  } finally {
    await page.unroute(api, respond);
  }
}

export async function aiLimits(page: Page) {
  const dialog = await start(page, 'ai');
  const files = dialog.locator('input[type=file]');
  const sample = (name: string, buffer: Buffer) => ({ name: name + '.txt', buffer, mimeType: 'text/plain' });
  await files.setInputFiles(sample('E2E过大', Buffer.alloc(20 * 1024 * 1024 + 1)));
  await expect(page.getByText('上传文件大小超出限制（最大 20 MB）', { exact: true })).toBeVisible();
  await files.setInputFiles(Array.from({ length: 20 }, (_, i) => sample('E2E份数' + i, i === 0 ? Buffer.alloc(20 * 1024 * 1024) : Buffer.from('E2E'))));
  const fields = dialog.getByRole('textbox', { name: /^E2E份数\d+试卷年份$/ });
  await expect(fields).toHaveCount(20);
  await files.setInputFiles(sample('E2E份数20', Buffer.from('E2E')));
  await expect(page.getByText('单次上传文件数量超出限制（最多 20 份）', { exact: true })).toBeVisible();
  await expect(fields).toHaveCount(20);
  for (let i = 19; i >= 0; i--) {
    await dialog.getByRole('button', { name: '移除E2E份数' + i, exact: true }).click();
  }
  await expect(fields).toHaveCount(0);
  const queue = counts.map(count => sample(title(count),
    Buffer.from(taskResult(count).tree.questions[0].children.map(q => q.content).join('\n'))));
  await files.setInputFiles(queue);
  await fillYears(dialog);
  await withParser(page, new Map(counts.map((count, i) => [queue[i].name, count])), async () => {
    await enter(dialog);
    await verifyLimit(dialog);
  });
}
