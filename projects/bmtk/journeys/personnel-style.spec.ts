import { randomUUID } from 'node:crypto';
import { test } from '../support/fixtures';
import { requirePersonnel } from '../support/personnel';
import { checkCoverAndLegacy, checkFooters, checkScoreLayouts, checkStylePresets } from '../paper-make/personnel-style-layout.page';

test('CASE-017.4 人才版样式管理检索笔试和面试预置样式，核对封面、题号和页码配置及预览', async ({ actors }) => {
  test.setTimeout(300_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await checkStylePresets(admin);
});

test('CASE-017.5 人才版封面版权框双向编辑，独立封面与旧卷头切换保留设置', async ({ actors }) => {
  test.setTimeout(420_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await checkCoverAndLegacy(admin, 'E2E-封面切换-' + randomUUID().slice(0, 8));
});

test('CASE-017.6 人才版四种大题评分区实际预览、旧开关联动、分值摘要切换与保存', async ({ actors }) => {
  test.setTimeout(720_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await checkScoreLayouts(admin, 'E2E-评分区-' + randomUUID().slice(0, 8));
});

test('CASE-017.7 人才版五种页码预览及卷尾开关互不影响', async ({ actors }) => {
  test.setTimeout(720_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await checkFooters(admin, 'E2E-页脚切换-' + randomUUID().slice(0, 8));
});
