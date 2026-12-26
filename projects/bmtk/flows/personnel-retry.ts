import { expect, type Route } from '@playwright/test';
import type { Actor } from '../support/actors';
import { businessResponse, parseJson, readApi, responseFor, type Envelope } from '../support/api';
import { TaskPage } from '../support/task.page';

type Scope = { projectId: string; paperId: string };
type MakeScope = Scope & { taskId: string; styleId: string };
type Row = {
  id?: string; paperId: string; projectId?: string; taskId?: string; styleId?: string;
  status?: string; localDedupStatus?: string;
};

function target(rows: Row[], scope: Scope | MakeScope) {
  const making = 'taskId' in scope;
  const matching = making ? rows.filter(row => row.paperId === scope.paperId) : rows.slice(0, 1);
  expect(matching.length, '当前项目必须有本轮真实查重任务').toBe(1);
  const row = matching[0];
  expect(row.paperId).toBe(scope.paperId);
  if (making) {
    expect(row.projectId).toBe(scope.projectId);
    expect(row.taskId).toBe(scope.taskId);
    expect(row.styleId).toBe(scope.styleId);
  } else {
    expect(row.id).toMatch(/^\d+$/);
    expect(['pending', 'running', 'retrying', 'success'], '不得模拟覆盖真实 AI 审卷失败').toContain(row.status);
  }
  expect(['running', 'success'], '不得模拟覆盖真实查重失败或缺失').toContain(row.localDedupStatus);
  return row;
}

// 只改变本轮页面看到的失败状态和重试受理响应。服务端任务、结果、审批实例都不改写。
async function checkRetry(actor: Actor, scope: Scope | MakeScope, enter: () => Promise<Record<string, string>>) {
  const { page } = actor;
  const making = 'taskId' in scope;
  const { projectId, paperId } = scope;
  const list = making ? '/qrProject/paper-make/list' : `/qrepo/ai-review/papers/${paperId}/tasks`;
  const post = making ? '/qrProject/paper-make/retry-dedup' : '/qrProject/paper-review/retry-dedup';
  const isList = (url: URL) => url.pathname.endsWith(list) && url.searchParams.get('projectId') === projectId;
  const matches = (url: URL) => isList(url) || url.pathname.endsWith(post);
  const retry = page.getByRole('button', { name: '重新查重', exact: true });
  const failed = page.getByText('试卷查重失败', { exact: true });
  const finish = page.getByRole('button', { name: '结束制卷活动', exact: true });
  const running = page.getByText('查重中', { exact: true });
  let phase: 'failed' | 'running' | 'real' = 'failed';
  let expected: Record<string, string> | undefined;
  let reviewTaskId: string | undefined;
  let count = 0;
  let routeError: unknown;
  const handle = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    try {
      if (url.pathname.endsWith(post)) {
        // 当前页面没有其他项目操作。参数错误时阻断发送，不能意外触发其他试卷重试。
        expect(request.method()).toBe('POST');
        expect(expected).toBeDefined();
        expect([...url.searchParams.entries()].sort()).toEqual(Object.entries(expected!).sort());
        expect(request.headers().authorization === actor.token, '重试应使用当前角色的授权').toBe(true);
        expect(++count, '一次点击仅发起一次重试').toBe(1);
        phase = making ? 'running' : 'real';
        return await route.fulfill({ json: { code: 'E200', message: '', data: true } });
      }
      if (request.method() !== 'GET' || phase === 'real') return await route.fallback();
      if (!making) {
        const params = new URL(page.url()).searchParams;
        expect(params.get('projectId')).toBe(projectId);
        expect(params.get('taskId')).toMatch(/^\d+$/);
        expect(url.searchParams.get('resourceTaskId')).toBe(params.get('taskId'));
      }
      const response = await route.fetch();
      expect(response.ok(), '模拟前必须取得成功的真实列表').toBe(true);
      const body = parseJson<Envelope<Row[]>>(await response.text());
      expect(body.code).toBe('E200');
      const row = target(body.data, scope);
      if (making) {
        expect(row.localDedupStatus).toBe('success');
      } else {
        reviewTaskId = row.id;
        row.status = 'failed';
      }
      row.localDedupStatus = phase;
      await route.fulfill({ json: body });
    } catch (error) {
      routeError ??= error;
      await route.abort().catch(() => {});
    }
  };

  const realList = () => page.waitForResponse(response =>
    response.request().method() === 'GET' && isList(new URL(response.url())), { timeout: 30_000 });
  await page.route(matches, handle);
  try {
    expected = await enter();
    for (const id of Object.values(expected)) expect(id).toMatch(/^\d+$/);
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(retry).toBeEnabled();
    if (making) await expect(finish).toBeDisabled();
    const [accepted, refreshed] = await Promise.all([
      responseFor(page, 'POST', post), realList(), retry.click(),
    ]);
    expect(await businessResponse<boolean>(accepted)).toBe(true);
    expect(count).toBe(1);
    const rows = await businessResponse<Row[]>(refreshed);
    await expect(failed).toBeHidden();
    await expect(retry).toBeHidden();
    if (making) {
      expect(target(rows, scope).localDedupStatus).toBe('running');
      await expect(running).toBeVisible();
      await expect(finish).toBeDisabled();
      // 等页面自身轮询取回后端真实结果，禁止模拟成功或用手工刷新替代轮询。
      phase = 'real';
      const latest = await businessResponse<Row[]>(await realList());
      expect(target(latest, scope).localDedupStatus).toBe('success');
      await expect(running).toBeHidden();
      await expect(finish).toBeEnabled();
    } else {
      expect(target(rows, scope).id).toBe(reviewTaskId);
      await expect(page.getByTestId('ai-review-result-card')).toBeVisible({ timeout: 180_000 });
      const query = new URLSearchParams({ projectId, resourceTaskId: expected.taskId });
      const latest = await readApi<Row[]>(page.request, actor.token, `${list}?${query}`);
      expect(target(latest, scope)).toMatchObject({ id: reviewTaskId, status: 'success', localDedupStatus: 'success' });
    }
    expect(count).toBe(1);
  } catch (error) {
    throw routeError ?? error;
  } finally {
    await page.unroute(matches, handle);
  }
  if (routeError) throw routeError;
}

export async function checkReviewRetry(reviewer: Actor, projectName: string, scope: Scope) {
  await checkRetry(reviewer, scope, async () => {
    const [response] = await Promise.all([
      responseFor(reviewer.page, 'POST', '/qrProject/paper-review/claim'),
      new TaskPage(reviewer.page).openNodeTask(projectName, /去审卷/),
    ]);
    const claim = await businessResponse<{ instanceId: string; paperId: string; taskId: string }>(response);
    expect(claim.paperId).toBe(scope.paperId);
    expect(claim.taskId).toBe(new URL(reviewer.page.url()).searchParams.get('taskId'));
    return { ...scope, taskId: claim.taskId, instanceId: claim.instanceId };
  });
}

export async function checkMakeRetry(leader: Actor, scope: MakeScope) {
  await checkRetry(leader, scope, async () => {
    const { projectId, paperId, taskId } = scope;
    expect(new URL(leader.page.url()).searchParams.get('projectId')).toBe(projectId);
    await leader.page.reload({ waitUntil: 'domcontentloaded' });
    return { projectId, paperId, taskId };
  });
}
