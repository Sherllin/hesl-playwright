import { test } from '../support/fixtures';
import { runBatchTags, runGlobalDedup, runSameBatchDedup, runTemplateBlock } from '../flows/personnel-dedup.flow';
import { runPersonnelReviewDedup } from '../flows/personnel-review-dedup.flow';
import { runTagLifecycle, runThresholdBoundary } from '../flows/personnel-dedup-settings.flow';
import { runSixQuestionImport } from '../flows/personnel-dedup-upload.flow';

for (const [number, usage, mode, label] of [
  [1, 'UNUSED', 'template', '模板储备题'],
  [2, 'UNUSED', 'whole_paper', '整卷储备题'],
  [3, 'USED_HISTORY', 'template', '模板历史题'],
  [4, 'USED_HISTORY', 'whole_paper', '整卷历史题'],
] as const) {
  test(`CASE-016.${number} 人才版${label}复核跨模块命中储备题和往年历史卷，整份拦截，修改重查入库`, async ({ actors }, info) => {
    test.setTimeout(1_200_000);
    info.annotations.push({ type: 'source-case', description: '人才版第 16～18 项，全库查重与整单保存复查' });
    await runGlobalDedup(actors, usage, mode);
  });
}

test('CASE-016.5 人才版同卷重复题双向命中，删除重查入库，再次导入定位整卷重复', async ({ actors }, info) => {
  test.setTimeout(1_200_000);
  info.annotations.push({ type: 'source-case', description: '人才版第 19 项，批内互查与完全重复卷' });
  await runSameBatchDedup(actors);
});

test('CASE-016.6 人才版向储备题和历史题批量追加标签，保留原标签并按新标签筛选', async ({ actors }, info) => {
  test.setTimeout(900_000);
  info.annotations.push({ type: 'source-case', description: '试题标签批量标注与列表筛选' });
  await runBatchTags(actors);
});

test('CASE-016.7 人才版组卷拦截跨模块原题，审卷查出调序近似题，核对来源与全库范围、模拟失败重试后归档', async ({ actors }, info) => {
  test.setTimeout(1_200_000);
  info.annotations.push({ type: 'source-case', description: '人才版组卷与审卷覆盖同租户全部模块和年份' });
  await runPersonnelReviewDedup(actors);
});

test('CASE-016.8 人才版 Excel 复核页切换历史试题和储备题，展示跨模块雷同证据并禁止继续保存', async ({ actors, bmtkConfig }, info) => {
  test.setTimeout(600_000);
  await runTemplateBlock(actors, bmtkConfig.pdfPython, info);
});

test('CASE-016.9 人才版重命名已关联标签，停用保留展示，重新启用，取消及确认删除后核对解绑', async ({ actors }, info) => {
  test.setTimeout(600_000);
  info.annotations.push({ type: 'source-case', description: '人才版第 7 项，试题标签全生命周期' });
  await runTagLifecycle(actors);
});

test('CASE-016.10 人才版全局阈值为 85% 时导入相似度 84% 放行、85% 拦截', async ({ actors }, info) => {
  test.setTimeout(1_200_000);
  info.annotations.push({ type: 'source-case', description: '人才版第 15 项，读取全局阈值并核对导入判定边界' });
  await runThresholdBoundary(actors);
});

for (const [number, scenario, title, requirement] of [
  [11, 'full', '历史卷六题全重复，逐题比对原题及本题，禁止整卷保存', '16'],
  [12, 'partial', '储备题六题中五题重复，整单拦截后删除五题，重查只入库一道', '17、18'],
  [13, 'sameFile', '同文件第 1、2 题互相命中，页面删除第二题，重查保存五题历史卷', '19'],
] as const) {
  test(`CASE-016.${number} 人才版 Excel ${title}`, async ({ actors, bmtkConfig }, info) => {
    test.setTimeout(1_200_000);
    info.annotations.push({ type: 'source-case', description: `人才版第 ${requirement} 项，模板上传与导入复核` });
    await runSixQuestionImport(actors, bmtkConfig.pdfPython, info, scenario);
  });
}
