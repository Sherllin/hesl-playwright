import { expect, type Page } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import type { Actor } from '../support/actors';
import { businessResponse } from '../support/api';
import { choose, listStyles, openNewStyle, renderStyle, saveStyle } from './personnel-style.page';

const sheet = (page: Page, number: number) => page.locator(`[data-paper-style-canvas="${number}"]`);
const setting = (page: Page, text: string) => page.locator('form').getByText(text, { exact: true });
const toggle = (page: Page, text: string) => setting(page, text).locator('..').getByRole('switch');

async function changeCover(page: Page, enabled: boolean) {
  const control = toggle(page, '独立封面页（封面不计页码）');
  await expect(control).toHaveAttribute('aria-checked', String(!enabled));
  await control.click();
  await expect(control).toHaveAttribute('aria-checked', String(enabled));
  await expect(page.locator('[data-paper-style-canvas]')).toHaveCount(enabled ? 2 : 1);
  await expect(page.getByRole('button', { name: '第2页', exact: true })).toHaveCount(enabled ? 1 : 0);
}

// 按真实像素比较封面、正文和页脚，忽略 PNG 压缩参数及元数据差异。
async function preview(page: Page, expected: Record<string, unknown>, count = 2) {
  const images = await renderStyle(page, () => page.getByRole('button', { name: /^预\s*览$/ }).click(), expected, count);
  const pixels = await Promise.all(images.map(image => image.evaluate((img: HTMLImageElement) => {
    const split = Math.floor(img.naturalHeight * 0.90);
    const region = (top: number, bottom: number) => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = bottom - top;
      canvas.getContext('2d')!.drawImage(img, 0, -top);
      return canvas.toDataURL();
    };
    return { main: region(0, split), footer: region(split, img.naturalHeight) };
  })));
  await page.getByText('返回', { exact: true }).click();
  await expect(page.getByRole('region', { name: '试卷编辑画布' })).toBeVisible();
  return { cover: count === 2 ? pixels[0] : undefined, body: pixels[count - 1] };
}

export async function checkStylePresets(admin: Actor) {
  const { page } = admin;
  const before = await listStyles(admin);
  for (const written of [true, false]) {
    const name = written ? '笔试试卷标准样式' : '面试题本样式';
    const matches = before.filter(style => style.name === name);
    expect(matches.length, `应有唯一的${name}`).toBe(1);
    expect(matches[0].id).toMatch(/^\d+$/);
    await page.goto('/system/question-setting', { waitUntil: 'domcontentloaded' });
    const search = page.getByPlaceholder('请输入题卡名称搜索');
    const [found] = await Promise.all([
      page.waitForResponse(result => {
        const url = new URL(result.url());
        return result.request().method() === 'GET' && url.pathname.endsWith('/qrepo/paperStyle/page')
          && url.searchParams.get('keyword') === name;
      }),
      search.fill(name),
    ]);
    const { records } = await businessResponse<{ records: { id: string; name: string }[] }>(found);
    expect(records.filter(row => row.name === name).map(row => row.id)).toEqual([matches[0].id]);
    const item = page.locator('.project-paper-style-list-card').getByRole('listitem')
      .filter({ has: page.getByText(name, { exact: true }) });
    await expect(item).toHaveCount(1);
    const layout = written ? {
      candidateLayout: 'top-line', coverInfoFields: ['姓名', '准考证号'], questionNumberStyle: 'arabic',
      coverFooterWarning: '停！请不要往下翻！听候监考老师的指示。否则，会影响你的成绩。',
      pageNumberFormat: 'prefix-page-of-total', endBannerText: '全部测验到此结束',
    } : {
      candidateLayout: 'none', coverInfoFields: [], questionNumberStyle: 'chinese-ordinal',
      coverNoticeTitle: '题本使用说明（考官必读）', pageNumberFormat: 'plain-number', endBannerEnabled: false,
    };
    await renderStyle(page, () => item.getByText(name, { exact: true }).click(), {
      body: { fontName: '宋体', fontSize: 14, lineSpace: 20 },
      personnelLayout: { coverPageEnabled: true, ...layout },
    });
    await expect(page).toHaveURL(url => url.pathname.endsWith('/paper-style/' + matches[0].id));
    await expect(page.getByRole('button', { name: /^保\s*存$/ })).toHaveCount(0);
  }
  expect(isDeepStrictEqual(await listStyles(admin), before), '查看预置样式不得更改原样式及默认设置').toBe(true);
}

async function editCopyright(page: Page) {
  const cover = sheet(page, 1);
  const onPaper = cover.getByPlaceholder('点击输入版权文案');
  const panel = page.locator('form').getByPlaceholder(/版权所有/);
  const initial = '版权所有\n复制必究';
  await expect(onPaper).toHaveValue(initial);
  await onPaper.fill('内部测试\n限本次使用');
  await expect(panel).toHaveValue('内部测试\n限本次使用');
  const tool = async (name: string) => {
    await onPaper.focus();
    await cover.getByRole('button', { name, exact: true }).click();
  };
  await tool('中');
  await tool('双线');
  await expect(setting(page, '居中')).toBeVisible();
  await expect(setting(page, '双线框')).toBeVisible();
  await expect(onPaper.locator('..')).toHaveCSS('border-top-style', 'double');
  await choose(setting(page, '居中'), '靠左');
  await choose(setting(page, '双线框'), '单线框');
  await panel.fill('考试专用\n不得复制');
  await expect(onPaper).toHaveValue('考试专用\n不得复制');
  await expect(onPaper.locator('..')).toHaveCSS('border-top-style', 'solid');
  await expect(onPaper.locator('xpath=../../..')).toHaveCSS('justify-content', 'flex-start');
  await tool('隐藏');
  await expect(panel).toHaveValue('');
  await expect(onPaper).toHaveCount(0);
  await cover.getByRole('button', { name: /添加版权声明框/ }).click();
  await expect(onPaper).toHaveValue(initial);
  await expect(panel).toHaveValue(initial);
}

export async function checkCoverAndLegacy(admin: Actor, name: string) {
  const { page } = admin;
  const before = await listStyles(admin);
  await openNewStyle(page, name);
  for (const label of ['版权框边框', '版权框位置', '版权框文案（换行分段，留空隐藏）', '考生信息样式',
    '考生信息项（顿号分隔）', '封面说明标题（选填）', '封面警示语（选填）']) {
    await expect(setting(page, label)).toBeVisible();
  }
  await editCopyright(page);
  await choose(setting(page, '标题上方横线'), '底部居中表格');
  await page.getByPlaceholder('如：姓名、准考证号').fill('考号、姓名');
  await page.getByPlaceholder(/如：停！/).fill('请等候监考老师指令');
  await expect(sheet(page, 1).getByRole('cell')).toHaveText(['考号', '', '姓名', '']);
  const active = { personnelLayout: {
    coverPageEnabled: true, coverCopyrightLines: ['版权所有', '复制必究'], copyrightAlign: 'left',
    copyrightBorderStyle: 'single', candidateLayout: 'bottom-table', coverInfoFields: ['考号', '姓名'],
    coverFooterWarning: '请等候监考老师指令',
  } };
  const initial = await preview(page, active);
  await changeCover(page, false);
  await expect(setting(page, '无封面卷头设置')).toBeVisible();
  await expect(setting(page, '版权框边框')).toHaveCount(0);
  for (const label of ['大标题', '考试信息', '考生填写', '总分栏', '注意事项', '保密标记', '装订线', '大题评分区']) {
    await expect(page.getByRole('checkbox', { name: label, exact: true })).toBeVisible();
  }
  const exam = page.getByRole('checkbox', { name: '考试信息', exact: true });
  await exam.check();
  await expect(sheet(page, 1)).toContainText('考试时间：100分钟');
  await preview(page, {
    personnelLayout: { coverPageEnabled: false },
    textBoxes: expect.arrayContaining([expect.objectContaining({ type: 2, content: expect.stringContaining('考试时间') })]),
  }, 1);
  await changeCover(page, true);
  await expect(exam).toHaveCount(0);
  await expect(sheet(page, 1)).not.toContainText('考试时间：100分钟');
  const restored = await preview(page, active);
  expect(isDeepStrictEqual(restored, initial), '重新启用封面，两页都应还原且不夹带旧卷头').toBe(true);
  await changeCover(page, false);
  await expect(exam).toBeChecked();
  await expect(sheet(page, 1)).toContainText('考试时间：100分钟');
  expect(isDeepStrictEqual(await listStyles(admin), before), '切换封面和预览不得保存样式').toBe(true);
}

const scoreRows = [
  [], [['得分', '']], [['评卷人', '得分'], ['', '']], [['评卷人', ''], ['得分', '']],
] as const;
const scoreChoice = (page: Page, type: number) =>
  page.locator(`form [aria-label="大题评分区"] input[type="radio"][value="${type}"]`);

async function checkScoreTable(page: Page, type: number, cover = true) {
  await expect(scoreChoice(page, type)).toBeChecked();
  if (cover) await expect(sheet(page, 1).locator('.stem-score-table')).toHaveCount(0);
  const table = sheet(page, cover ? 2 : 1).locator('.stem-score-table');
  await expect(table).toHaveCount(type === 0 ? 0 : 1);
  if (type) {
    await expect(table).toBeVisible();
    await expect.poll(() => table.evaluate((node: HTMLTableElement) =>
      Array.from(node.rows, row => Array.from(row.cells, cell => cell.textContent?.trim())),
    )).toEqual(scoreRows[type]);
  }
}

export async function checkScoreLayouts(admin: Actor, name: string) {
  const { page } = admin;
  const before = await listStyles(admin);
  expect(before.some(item => item.name === name), '评分样式名称应属于本次运行').toBe(false);
  await openNewStyle(page, name);
  const body = sheet(page, 2);
  const score = (type: number) => ({
    showScoreArea: type !== 0, scoreAreaType: type,
    personnelLayout: { coverPageEnabled: true, showSectionScoreSummary: true, sectionScoreFormat: 'sentence' },
  });
  const renders: Awaited<ReturnType<typeof preview>>[] = [];
  for (const type of [0, 1, 2, 3]) {
    if (type) await scoreChoice(page, type).check();
    await checkScoreTable(page, type);
    renders.push(await preview(page, score(type)));
    await checkScoreTable(page, type);
  }
  expect(renders.every(item => isDeepStrictEqual(item.cover, renders[0].cover)),
    '切换评分区不得改动封面').toBe(true);
  expect(new Set(renders.map(item => item.body.main)).size, '无、得分、横排和竖排必须生成四种正文').toBe(4);

  await changeCover(page, false);
  const legacy = page.getByRole('checkbox', { name: '大题评分区', exact: true });
  await expect(legacy).toBeChecked();
  await checkScoreTable(page, 3, false);
  await legacy.uncheck();
  await checkScoreTable(page, 0, false);
  await legacy.check();
  await checkScoreTable(page, 1, false);
  await scoreChoice(page, 0).check();
  await expect(legacy).not.toBeChecked();
  await changeCover(page, true);
  await checkScoreTable(page, 0);

  const summary = toggle(page, '显示大题题量与分值');
  await expect(body.getByText('一、示例大题。共1题，每题1分，共计1分。', { exact: true })).toBeVisible();
  await summary.click();
  await expect(setting(page, '分值格式')).toHaveCount(0);
  await expect(body.getByText('一、示例大题', { exact: true })).toBeVisible();
  const hidden = await preview(page, { personnelLayout: { showSectionScoreSummary: false }, showScoreArea: false });
  expect(hidden.body.main === renders[0].body.main, '隐藏分值摘要应更新预览正文').toBe(false);
  await summary.click();
  await choose(setting(page, '。共10题，每题1分，共计10分。'), '(共10题，每题1分，共10分)');
  await expect(body.getByText('一、示例大题(共1题，每题1分，共1分)', { exact: true })).toBeVisible();
  await scoreChoice(page, 2).check();
  const expected = {
    showScoreArea: true, scoreAreaType: 2,
    personnelLayout: { coverPageEnabled: true, showSectionScoreSummary: true, sectionScoreFormat: 'parenthetical' },
  };
  const final = await preview(page, expected);
  expect(final.body.main === renders[2].body.main, '相同评分区切换分值格式应更新预览').toBe(false);
  await checkScoreTable(page, 2);
  await saveStyle(admin, name, before, expected);
}

export async function checkFooters(admin: Actor, name: string) {
  const { page } = admin;
  const before = await listStyles(admin);
  await openNewStyle(page, name);
  const formats = [
    ['试卷名 + 第1页（共N页）', 'prefix-page-of-total', '《试卷标题》 第1页（共1页）'],
    ['第 1 页（共 N 页）', 'default', '第 1 页（共 1 页）'],
    ['第 1 页', 'page-only', '第 1 页'],
    ['纯数字（1、2、3）', 'plain-number', '1'],
    ['- 1 -', 'dash', '- 1 -'],
  ] as const;
  const canvasEnd = sheet(page, 2).getByPlaceholder('点击输入卷尾固定结束语');
  const panelEnd = page.getByPlaceholder('如：全部测验到此结束');
  const endSwitch = toggle(page, '卷尾结束语');
  await panelEnd.fill('请停止答题并交卷');
  await expect(canvasEnd).toHaveValue('请停止答题并交卷');
  const renders: Awaited<ReturnType<typeof preview>>[] = [];
  for (const [index, [label, format, text]] of formats.entries()) {
    if (index) await choose(setting(page, formats[index - 1][0]), label);
    await expect(sheet(page, 1).getByText(text, { exact: true })).toHaveCount(0);
    await expect(sheet(page, 2).getByText(text, { exact: true })).toBeVisible();
    renders.push(await preview(page, { personnelLayout: {
      pageNumberFormat: format, endBannerEnabled: true, endBannerText: '请停止答题并交卷',
    } }));
  }
  expect(renders.every(item => isDeepStrictEqual(item.cover, renders[0].cover)
    && item.body.main === renders[0].body.main), '切换页码只能改变正文页脚').toBe(true);
  expect(new Set(renders.map(item => item.body.footer)).size, '五个页码格式应有五种预览页脚').toBe(formats.length);
  await endSwitch.click();
  await expect(canvasEnd).toHaveCount(0);
  await expect(panelEnd).toHaveCount(0);
  const disabled = await preview(page, { personnelLayout: { pageNumberFormat: 'dash', endBannerEnabled: false } });
  const last = renders[renders.length - 1];
  expect(disabled.body.main === last.body.main, '关闭卷尾结束语应更新预览正文').toBe(false);
  expect(disabled.body.footer === last.body.footer, '关闭卷尾结束语不应改变页脚').toBe(true);
  await endSwitch.click();
  await expect(canvasEnd).toHaveValue('请停止答题并交卷');
  await expect(panelEnd).toHaveValue('请停止答题并交卷');
  expect(isDeepStrictEqual(await listStyles(admin), before), '页脚及卷尾预览不应保存样式').toBe(true);
}
