import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { parseJson, readApi, responseFor, type Envelope } from '../support/api';
import type { Actor, Actors } from '../support/actors';
import { requirePersonnel } from '../support/personnel';
import { TaskPage } from '../support/task.page';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { savePersonnelSingleChoice } from '../question-bank/personnel-dedup.api';
import { ProjectPage } from '../project-management/project.page';
import { ActivitiesPage } from '../project-management/activities.page';
import { ComposePage } from '../compose/compose.page';
import { openProjectQuestionPicker } from '../compose/project-question-picker';
import type { SavedPaper } from '../compose/matching.assertions';
import { PaperReviewPage } from '../paper-review/paper-review.page';
import { PaperMakePage } from '../paper-make/paper-make.page';
import { checkMakeRetry, checkReviewRetry } from './personnel-retry';

interface Draft extends SavedPaper { qrProjectId: string; qrTaskId: string; composeRevision: string }
interface ReviewTask { id: string; localDedupStatus?: string }
interface Finding { source: string; section: string; questionJson: string }
interface Evidence {
  dedupSnapshot: { threshold: number; folderIds: string[] };
  dedupMatch: { sourceKey: string; similarity: number };
}

// 只改试卷副本的题干，保留组卷任务、原题身份、分值和选项。两个版本都基于同一个已保存草稿。
export function withQuestion(draft: SavedPaper, question: string) {
  expect(draft.qrPaperQuestionDTOList).toHaveLength(1);
  const row = draft.qrPaperQuestionDTOList[0];
  const tree = parseJson<{ question: string }>(row.questionContent);
  const questionContent = JSON.stringify({ ...tree, question, questionContent: question });
  return { ...draft, qrPaperQuestionDTOList: [{ ...row, questionContent }] };
}

async function submitCopy(composer: Actor, draft: Draft, question: string) {
  const response = await composer.page.request.post('/api/qrProject/paper-compose/save', {
    headers: { Authorization: composer.token }, timeout: 180_000, data: withQuestion(draft, question),
  });
  expect(response.ok()).toBe(true);
  return parseJson<Envelope<SavedPaper> & { composeDuplicate?: { matches: unknown[] } }>(await response.text());
}

async function reviewFindings(reviewer: Actor, paperId: string, projectId: string) {
  const params = new URL(reviewer.page.url()).searchParams;
  expect(params.get('projectId')).toBe(projectId);
  const resourceTaskId = params.get('taskId');
  expect(resourceTaskId).toMatch(/^\d+$/);
  const query = new URLSearchParams({ projectId, resourceTaskId: resourceTaskId! });
  const read = <T>(path: string) =>
    readApi<T>(reviewer.page.request, reviewer.token, `/qrepo/ai-review/${path}?${query}`);
  let taskId = '';
  await expect.poll(async () => {
    const [task] = await read<ReviewTask[]>(`papers/${paperId}/tasks`);
    if (!task) return 'pending';
    taskId = task.id;
    expect(taskId).toMatch(/^\d+$/);
    const status = await read<ReviewTask>(`tasks/${taskId}/status`);
    expect(status.localDedupStatus, '本轮审卷查重失败').not.toBe('failed');
    return status.localDedupStatus;
  }, { timeout: 180_000, intervals: [1_000, 3_000, 5_000] }).toBe('success');
  query.set('scope', 'plagiarism');
  return (await read<{ records: Finding[] }>(`tasks/${taskId}/findings`)).records;
}

export async function runPersonnelReviewDedup(actors: Actors) {
  const admin = await actors.get('admin');
  const capabilities = await requirePersonnel(admin);
  const read = <T>(path: string) => readApi<T>(admin.page.request, admin.token, path);
  expect(capabilities.aiReviewEnabled, '审卷查重用例需在开启 AI 审卷的测试环境运行').toBe(true);
  const global = await read<{ plagiarismConfig: { similarityThreshold: number } }>('/qrepo/ai-review/global-config');
  const threshold = global.plagiarismConfig.similarityThreshold;
  expect(Number.isInteger(threshold)).toBe(true);
  expect(threshold).toBeGreaterThanOrEqual(50);
  expect(threshold).toBeLessThanOrEqual(100);
  const styles = await read<{ id: string; name: string }[]>('/qrepo/paperStyle/list');
  const presets = styles.filter(style => style.name === '笔试试卷标准样式');
  expect(presets).toHaveLength(1);
  const leader = await actors.get('leader');
  const composer = await actors.get('composer');
  const reviewer = await actors.get('paperReviewer');
  const project = new ProjectPage(leader.page);
  const activities = new ActivitiesPage(leader.page);
  const run = randomUUID().slice(0, 8);
  const projectName = 'E2E查重项目' + run;
  const paperName = 'E2E查重卷' + run;
  const id = () => randomUUID().replaceAll('-', '');
  const original = `E2E档案${id()}资料${id()}文献${id()}索引${id()}`;
  // 调换两个独立编码的顺序，不改变词频。相似度可达 100%，但题干指纹不同。
  const [a, b, c, d] = [id(), id(), id(), id()];
  const exact = `E2E样本：${a}，${b}；${c}、${d}`;
  const near = `E2E样本：${b}，${a}；${c}、${d}`;
  const bank = new PersonnelBankPage(admin.page);
  async function prepare(label: string, stem: string) {
    const name = `E2E${label}${run}`;
    const bankName = name + '专项';
    const folderId = await bank.createFolder(name);
    const bankId = await bank.createBank(name, bankName);
    const questionId = await savePersonnelSingleChoice(admin, bankId, folderId, stem);
    return { folderId, bankId, bankName, questionId };
  }

  const local = await prepare('抽题', original);
  const other = await prepare('外部', exact);
  expect(other.folderId).not.toBe(local.folderId);
  const draft = await test.step('项目仅关联本模块，从唯一可选题建立 5 分草稿', async () => {
    const created = await new ProjectPage(admin.page).create({
      name: projectName, leader: leader.name, activity: '只制卷', bankName: local.bankName,
    });
    expect(created.bankId).toBe(local.bankId);
    await project.enterProject(projectName);
    await activities.createComposeTask({ name: paperName, composer: composer.name, total: 5 });
    await new TaskPage(composer.page).openNodeTask(projectName, /去组卷/);
    const compose = new ComposePage(composer.page);
    await compose.setTitle(paperName);
    const picker = await openProjectQuestionPicker(composer.page);
    expect(picker.records.map(q => q.id)).toEqual([local.questionId]);
    await picker.select(local.questionId);
    await picker.close();
    await compose.setChildScores([5]);
    await compose.expectTotal(1, 5);
    const sent = await compose.saveDraft();
    const persisted = await compose.reopen(projectName, sent.paperId) as Draft;
    expect(persisted.paperId).toBe(sent.paperId);
    expect(persisted.composeRevision).toBeTruthy();
    expect(persisted.qrPaperQuestionDTOList).toMatchObject([{ originalQuestionId: local.questionId }]);
    return { ...sent, composeRevision: persisted.composeRevision } as Draft;
  });

  await test.step('改成另一模块原题，正式提交被拦截，已存草稿仍保持原文', async () => {
    const blocked = await submitCopy(composer, draft, exact);
    expect(blocked.code).toBe('E400');
    expect(blocked.composeDuplicate?.matches).toMatchObject([{
      questionIndex: 0, matchType: '精确重复', similarity: 100,
      source: expect.stringContaining(`独立题库「${other.bankName}」`),
    }]);
    const query = new URLSearchParams({ projectId: draft.qrProjectId, taskId: draft.qrTaskId });
    const current = await readApi<Draft>(composer.page.request, composer.token,
      `/qrepo/paper/project/${draft.paperId}?${query}`);
    expect(current.composeRevision).toBe(draft.composeRevision);
    expect(current.qrPaperQuestionDTOList[0].questionContent).toContain(original);
    const submitted = await submitCopy(composer, draft, near);
    expect(submitted.code, submitted.message).toBe('E200');
    expect(submitted.data.paperId).toBe(draft.paperId);
  });

  await test.step('调序后为文本近似，审卷定位未关联模块及实际来源题，查重范围覆盖全部年份', async () => {
    await project.enterProject(projectName);
    await activities.openPaperReview(reviewer.name);
    await test.step('仅模拟审卷查重失败与重试受理，恢复真实任务及结果面板', async () => {
      await checkReviewRetry(reviewer, projectName, { projectId: draft.qrProjectId, paperId: draft.paperId });
    });
    const review = new PaperReviewPage(reviewer.page);
    const paper = await review.readPaper(reviewer.token, draft.paperId);
    expect(paper.qrPaperQuestionDTOList[0].questionContent).toContain(near);
    const findings = await reviewFindings(reviewer, draft.paperId, draft.qrProjectId);
    const hits = findings.filter(row => row.source === 'ai_historical_duplicate_check' && row.section.includes(other.bankName));
    expect(hits).toHaveLength(1);
    const evidence = parseJson<Evidence>(hits[0].questionJson);
    expect(evidence.dedupMatch).toMatchObject({
      sourceKey: 'hist-q:' + other.questionId, origin: 'historical_bank', category: 'textApprox',
    });
    expect(evidence.dedupMatch.similarity).toBeGreaterThanOrEqual(threshold);
    expect(evidence.dedupSnapshot).toMatchObject({
      tenantWide: true, historyMode: 'ALL', yearFrom: null, yearTo: null, threshold,
      folderIds: expect.arrayContaining([local.folderId, other.folderId]),
    });
    await review.approveAndSubmit(reviewer.token, draft.paperId);
  });
  await test.step('近似命中不拦截审批与归档，仅结束本轮独立项目', async () => {
    await project.enterProject(projectName);
    await activities.finishPaperReview();
    const make = new PaperMakePage(leader.page);
    const [association, associated] = await Promise.all([
      responseFor(leader.page, 'POST', '/paper-make/associate-style'),
      make.associateStyle(presets[0], draft.paperId),
    ]);
    expect(associated.projectId).toBe(draft.qrProjectId);
    await test.step('制卷查重失败和重试中禁用结束，轮询真实成功后恢复', async () => {
      const taskId = new URL(association.url()).searchParams.get('taskId');
      expect(taskId).toMatch(/^\d+$/);
      await checkMakeRetry(leader, { ...associated, taskId: taskId! });
    });
    await make.finishProject(projectName);
  });
}
