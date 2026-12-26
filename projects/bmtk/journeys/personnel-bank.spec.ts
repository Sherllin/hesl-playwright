import { expect } from '@playwright/test';
import { aiLimits, templateLimits } from '../flows/personnel-bank-limits.flow';
import { failedTaskRecovery, taggedTargets } from '../flows/personnel-bank-targets.flow';
import { batchAndYear, requireTestTenant, temporaryNames } from '../flows/personnel-bank-usage.flow';
import { aiFallback, compositeJourney, reserveJourney } from '../flows/personnel-bank.flow';
import { verifyPresets } from '../question-bank/personnel-bank.presets';
import { test } from '../support/fixtures';
import { requirePersonnel } from '../support/personnel';

test('CASE-015.1 人才版两项预置模块禁止删除，初始题型和知识点层级、顺序一致', async ({ actors }) => {
  test.setTimeout(180_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await verifyPresets(admin.page);
});

test('CASE-015.2 新建模块和专项题库，下载通用模板录入储备题，切换可用性并标记已用', async ({ actors, bmtkConfig }, info) => {
  test.setTimeout(360_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await reserveJourney(admin.page, bmtkConfig.pdfPython, info);
});

test('CASE-015.3 试卷库检查文件容量和份数上限，AI 上传失败或解析关闭时可跳过进入空白复核页', async ({ actors }) => {
  test.setTimeout(180_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await aiFallback(admin);
});

test('CASE-015.4 历史试题复核按小问设置组合题分值，六道题合计七分', async ({ actors, bmtkConfig }, info) => {
  test.setTimeout(300_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await compositeJourney(admin.page, bmtkConfig.pdfPython, info);
});

test('CASE-015.5 两个内置模块临时改名后仍不可删除，按原 ID 恢复名称', async ({ actors, bmtkConfig }) => {
  test.setTimeout(180_000);
  requireTestTenant(bmtkConfig.tenantName);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await temporaryNames(admin);
});

test('CASE-015.6 逐卡核验标签和状态，批量切换并标记已用，独立年份启用复用后恢复', async ({ actors, bmtkConfig }) => {
  test.setTimeout(360_000);
  requireTestTenant(bmtkConfig.tenantName);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await batchAndYear(admin);
});

test('CASE-015.7 实传通用 Excel 模板，2000 题生成草稿、2001 题拒绝', async ({ actors, bmtkConfig }, info) => {
  test.setTimeout(420_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await templateLimits(admin.page, bmtkConfig.pdfPython, info);
});

test('CASE-015.8 模拟 AI 受理后解析超时，跳过并手工补题保存，回读历史试题', async ({ actors }) => {
  test.setTimeout(240_000);
  const admin = await actors.get('admin');
  expect((await requirePersonnel(admin)).aiReviewEnabled, '本场景需要开启 AI 解析入口').toBe(true);
  await failedTaskRecovery(admin);
});

test('CASE-015.9 整卷标注后改选目标专项题库，分别核对储备、历史试题入库归属', async ({ actors, bmtkConfig }, info) => {
  test.setTimeout(360_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await taggedTargets(admin, bmtkConfig.pdfPython, info);
});

test('CASE-015.10 AI 入口校验 20 MB 和 20 份，模拟解析结果检查 2000 与 2001 题边界', async ({ actors }) => {
  test.setTimeout(360_000);
  const admin = await actors.get('admin');
  expect((await requirePersonnel(admin)).aiReviewEnabled, '本场景需要开启 AI 解析入口').toBe(true);
  await aiLimits(admin.page);
});
