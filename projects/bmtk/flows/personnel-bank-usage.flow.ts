import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect, test, type Locator } from '@playwright/test';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { createPersonnelTag, saveImport } from '../question-bank/personnel-dedup.api';
import type { Actor } from '../support/actors';
import { businessResponse, type Envelope, parseJson, readApi, responseFor } from '../support/api';

export function requireTestTenant(tenantName: string) {
  // 登录夹具已经核对管理员身份及所选组织。共享设置还需与指定的测试组织完全匹配。
  if (!tenantName || process.env.BMTK_PERSONNEL_TEST_TENANT !== tenantName) {
    throw new Error('请用 BMTK_PERSONNEL_TEST_TENANT 指定允许临时修改模块名或复用设置的专用测试组织');
  }
}

interface Folder { id: string; name: string; isBuiltin: boolean }
interface YearRule { year: number; enabled: boolean; importedCount: number; usedProjectCount: number }
const settings = '/qrepo/bankFolder/reuse-year-settings';
const rename = '/qrepo/bankFolder/rename';

async function restore(admin: Actor, path: string, method: 'POST' | 'PUT', data: object) {
  const res = await admin.page.request.fetch('/api' + path, {
    method, headers: { Authorization: admin.token }, data,
  });
  expect(res.ok(), '恢复测试前配置').toBe(true);
  expect(parseJson<Envelope<unknown>>(await res.text()).code, '恢复测试前配置').toBe('E200');
}

export async function temporaryNames(admin: Actor) {
  const { page, token } = admin;
  const bank = new PersonnelBankPage(page);
  const listed = (id?: string) => readApi<Folder[]>(page.request, token,
    '/qrepo/bankFolder/list?compact=true' + (id ? '&folderIds=' + id : ''));
  const builtins = (await listed()).filter(row => row.isBuiltin);
  expect(builtins.map(row => row.name).sort()).toEqual(['综合试题', '专业试题'].sort());
  for (const original of builtins) {
    const { id, name } = original;
    expect(id).toMatch(/^\d+$/);
    const temporary = 'E2E-改名-' + randomUUID().slice(0, 10);
    await bank.openManagement(name, true);
    await page.getByRole('menuitem', { name: '重命名' }).click();
    const dialog = page.getByRole('dialog', { name: '重命名试题模块' });
    const input = dialog.getByPlaceholder('请输入试题模块名称');
    await expect(input).toHaveValue(name);
    await input.fill(temporary);
    expect(await listed(id)).toMatchObject([original]);
    // 请求发出前核实 ID。保护同名的普通模块，恢复时也仅处理本轮唯一改名。
    await page.route('**' + rename, async route => {
      const sent = parseJson<Folder>(route.request().postData()!);
      if (sent.id !== id || sent.name !== temporary) return route.abort();
      await route.continue();
    }, { times: 1 });
    try {
      const [response] = await Promise.all([
        responseFor(page, 'POST', rename),
        dialog.getByRole('button', { name: /^确\s*定$/ }).click(),
      ]);
      expect(await businessResponse(response)).toEqual(true);
      await expect(dialog).toBeHidden();
      expect(await listed(id)).toMatchObject([{ id, name: temporary, isBuiltin: true }]);
      await bank.openManagement(temporary, true);
    } finally {
      const [now] = await listed(id);
      if (now?.id === id && now.name === temporary) await restore(admin, rename, 'POST', { id, name });
      expect(await listed(id), '必须恢复原模块名称及内置身份').toMatchObject([original]);
    }
  }
}

async function assertHeader(card: Locator, tagName: string, available: boolean) {
  // 标签和状态必须是同一张题卡头部的直接子项，窄屏允许状态换行。
  const tag = card.getByText(tagName, { exact: true });
  const status = card.getByText(available ? '可用' : '不可用', { exact: true });
  await expect(tag).toBeVisible();
  await expect(tag).toHaveCSS('color', 'rgb(0, 96, 230)');
  await expect(tag).toHaveCSS('background-color', 'rgba(0, 96, 230, 0.1)');
  await expect(status).toBeVisible();
  await expect(status).toHaveCSS('color', available ? 'rgb(0, 180, 42)' : 'rgb(247, 186, 30)');
  await expect(status).toHaveCSS('background-color', available ? 'rgba(0, 180, 42, 0.1)' : 'rgba(247, 186, 30, 0.1)');
  const header = tag.locator('..');
  await expect(header.getByText('状态', { exact: true })).toBeVisible();
  await expect(header.getByRole('checkbox')).toHaveCount(1);
  expect(await tag.evaluate(node => {
    const statusGroup = node.nextElementSibling;
    if (!statusGroup?.textContent?.includes('状态')) return false;
    const before = node.getBoundingClientRect();
    const after = statusGroup.getBoundingClientRect();
    return after.top >= before.bottom - 1 || after.left >= before.right;
  }), '状态应排在蓝色试题标签之后').toBe(true);
  await expect(card).not.toContainText(/入库方式|储备题未使用|\.xlsx/);
}

const getYears = (admin: Actor) => readApi<{ years: YearRule[] }>(admin.page.request, admin.token, settings);

async function enableYear(admin: Actor, rule: YearRule, onSend: () => void) {
  const { page } = admin;
  const { year } = rule;
  const [res] = await Promise.all([
    responseFor(page, 'GET', settings),
    page.goto('/question/course/manage?tab=reuse'),
  ]);
  const { years } = await businessResponse<{ years: YearRule[] }>(res);
  expect(years.find(row => row.year === year)).toEqual(rule);
  const rank = years.filter(row => row.year > year).length;
  const table = page.getByRole('region', { name: '按年份启用' });
  for (let i = 0; i < Math.floor(rank / 10); i++) await table.locator('.ant-pagination-next button').click();
  const toggle = table.getByRole('switch', { name: year + ' 年题目复用', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '保存复用设置' });
  await expect(dialog).toContainText(/将更新\s*1\s*个年份/);
  expect((await getYears(admin)).years.find(item => item.year === year)).toEqual(rule);
  const expected = { changes: [{ year, enabled: true }] };
  // 先校验本次请求，再允许触发全组织的年份变更。应用若误提交其他年份会在发送前失败。
  await page.route('**' + settings, async route => {
    const request = route.request();
    if (request.method() !== 'PUT' || !isDeepStrictEqual(request.postDataJSON(), expected)) return route.abort();
    onSend();
    await route.continue();
  }, { times: 1 });
  const [saved] = await Promise.all([
    responseFor(page, 'PUT', settings),
    dialog.getByRole('button', { name: /^确\s*定$/ }).click(),
  ]);
  expect(parseJson(saved.request().postData()!)).toEqual({ changes: [{ year, enabled: true }] });
  const updated = await businessResponse<{ years: YearRule[] }>(saved);
  expect(updated.years.find(item => item.year === year)).toEqual({ ...rule, enabled: true });
  await expect(dialog).toBeHidden();
}

export async function batchAndYear(admin: Actor) {
  const { page } = admin;
  const name = 'E2E-复用-' + randomUUID().slice(0, 10);
  const bank = new PersonnelBankPage(page);
  const folderId = await bank.createFolder(name);
  const bankId = await bank.createBank(name, name + '专项');
  const occupied = new Set((await getYears(admin)).years.map(row => row.year));
  const year = Array.from({ length: 200 }, (_, i) => 2099 - i).find(y => !occupied.has(y));
  if (!year) throw new Error('缺少无关联题目、无复用配置的独立年份');
  const tag = await createPersonnelTag(admin, name);
  const target = { folderId, bankId, paperName: name, paperYear: year, importMode: 'template' as const };
  const questions = Array.from({ length: 4 }, () => 'E2E ' + randomUUID());
  const ids = await saveImport(admin, { ...target, usageType: 'UNUSED' }, questions.slice(0, 3), [tag.name]);
  await saveImport(admin, { ...target, usageType: 'USED_HISTORY' }, questions.slice(3), [tag.name]);
  const owned = (id: string) => page.getByRole('checkbox', { name: '选择项目题 ' + id, exact: true });
  const cards = page.getByTestId('subject-question-scroll').locator(':scope > div');
  expect(new Set(ids).size).toBe(3);
  const [first, second, control] = ids.map(id => cards.filter({ has: owned(id) }));
  const history = cards.filter({ has: page.getByRole('checkbox', { name: '选择题目 ' + year + ' 年第 1 题', exact: true }) });
  const load = async () => {
    await page.goto('/question/course/manage?folderId=' + folderId + '&tab=questions');
    await expect(page.getByText('当前结果 4 道', { exact: true })).toBeVisible();
    await assertHeader(control, tag.name, true);
  };
  const check = async (available: boolean, used: boolean, reused = false) => {
    await load();
    await assertHeader(history, tag.name, reused);
    await expect(history.getByRole('button', { name: '标记已用' })).toHaveCount(0);
    for (const card of [first, second]) {
      await assertHeader(card, tag.name, available);
      await expect(card.getByText('手工已用 · ' + year + '年', { exact: true })).toHaveCount(used ? 1 : 0);
      await expect(card.getByRole('button', { name: '标记已用' })).toHaveCount(used ? 0 : 1);
    }
  };
  await check(true, false);
  for (const action of ['批量设为不可用', '批量设为可用', '标记已用']) {
    await test.step(action + '只作用于勾选的两道储备题，刷新核对每张卡片', async () => {
      const marking = action === '标记已用';
      await owned(ids[0]).check();
      await owned(ids[1]).check();
      await expect(owned(ids[2])).not.toBeChecked();
      const toolbar = page.getByText('已选 2 道', { exact: true }).locator('../..');
      await toolbar.getByRole('button', { name: action, exact: true }).click();
      const modal = page.getByRole('dialog').filter({ hasText: /（共\s*2\s*题）/ });
      if (marking) {
        const field = modal.getByRole('textbox', { name: '使用年份' });
        await field.clear();
        await expect(modal.getByRole('button', { name: '确认提交' })).toBeDisabled();
        await field.fill(String(year));
      }
      const path = marking ? '/questions/mark-used' : '/project-question-availability/batch';
      const [saved] = await Promise.all([
        responseFor(page, 'PUT', path),
        modal.getByRole('button', { name: marking ? '确认提交' : /^确\s*定$/ }).click(),
      ]);
      expect(parseJson(saved.request().postData()!)).toMatchObject({ bankId, folderId,
        questionIds: expect.arrayContaining(ids.slice(0, 2)), ...(marking ? { usedYear: year } : {}) });
      expect(await businessResponse(saved)).toMatchObject({ successCount: 2, failureCount: 0 });
      await check(action === '批量设为可用', marking);
    });
  }
  const rule = { year, importedCount: 1, usedProjectCount: 2, enabled: false };
  let sent = false;
  try {
    await enableYear(admin, rule, () => { sent = true; });
    await check(true, true, true);
  } finally {
    const current = (await getYears(admin)).years.find(row => row.year === year);
    if (sent && current?.enabled) await restore(admin, settings, 'PUT', { changes: [{ year, enabled: false }] });
    expect((await getYears(admin)).years.find(row => row.year === year)).toEqual(rule);
  }
  await check(false, true);
}
