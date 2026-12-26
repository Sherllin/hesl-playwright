import { expect, type Locator, type Page, type Request } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { expectRenderedPage } from '../compose/personnel-paper.page';
import type { Actor } from '../support/actors';
import { businessResponse, readApi, responseFor } from '../support/api';
import { assertPreparedStyle } from './style-fixture';

interface Style {
  id: string;
  name: string;
  style: Record<string, unknown>;
  defaulted: number | boolean;
}

const endText = '本卷试题到此结束';
const expectedStyle = {
  paperSize: 1, printSetup: 2, topMargin: 2.5, bottomMargin: 2.7, leftMargin: 2.6, rightMargin: 2.8,
  body: { fontName: 'SimHei', fontSize: 15, fontColor: [22, 119, 255], type: 2 },
  personnelLayout: {
    coverPageEnabled: true, candidateLayout: 'top-line', coverInfoFields: ['姓名', '准考证号'],
    showSectionScoreSummary: true, optionLayout: 'two-col', pageNumberFormat: 'prefix-page-of-total',
    endBannerEnabled: true, endBannerText: endText,
  },
};

export async function choose(current: Locator, text: string) {
  await current.click();
  const popup = current.page().locator('.ant-select-dropdown:visible');
  const option = popup.locator('.ant-select-item-option-content').and(popup.page().getByText(text, { exact: true }));
  await expect(option).toHaveText(text);
  await option.click();
  await expect(popup).toBeHidden();
}

async function checkLoadedFont(question: Locator, name: string) {
  const loaded = await question.evaluate(async (node, family) => {
    const size = getComputedStyle(node).fontSize;
    const faces = await document.fonts.load(`400 ${size} "${family}"`, node.textContent || '');
    return faces.length > 0 && faces.every(face => face.status === 'loaded');
  }, name);
  expect(loaded, `画布应加载实际使用的 ${name} 字体资源`).toBe(true);
}

async function checkBody(body: Locator) {
  const question = body.getByText(/示例试题题干/);
  await expect(question).toHaveCSS('font-family', /^"?Noto Sans SC"?,/);
  await expect(question).toHaveCSS('font-size', '20px'); // 小三 15pt
  await expect(question).toHaveCSS('color', 'rgb(22, 119, 255)');
  await expect(question).toHaveCSS('line-height', '30px');
  await expect(body.getByText('《试卷标题》 第1页（共1页）', { exact: true }))
    .toHaveCSS('color', 'rgba(0, 0, 0, 0.55)');
  await expect(body.getByPlaceholder('点击输入卷尾固定结束语')).toHaveValue(endText);
  const options = body.getByText(/^[A-D]\. 示例选项/);
  await expect(options).toHaveCount(4);
  const [a, b, c, d] = await options.evaluateAll(nodes => nodes.map(node => {
    const { x, y } = node.getBoundingClientRect();
    return { x, y };
  }));
  expect(a.y === b.y && c.y === d.y && a.y < c.y && a.x === c.x && b.x === d.x && a.x < b.x,
    '示例选项应排成两行两列').toBe(true);
}

/** 短卷正文位于上半页，页脚独占底部。直接检查预览图片，避免仅验证编辑区配色。 */
async function checkPreviewInk(image: Locator) {
  const ink = await image.evaluate((node: HTMLImageElement) => {
    const canvas = document.createElement('canvas');
    canvas.width = node.naturalWidth;
    canvas.height = node.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(node, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let bodyBlue = 0, footerBlue = 0, footerGray = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const blue = b - r > 90 && b - g > 50;
      if (i < data.length * 0.9) {
        if (blue) bodyBlue++;
      } else {
        if (blue) footerBlue++;
        if (r >= 95 && r < 190 && Math.abs(r - b) < 5 && Math.abs(r - g) < 5) footerGray++;
      }
    }
    return { bodyBlue, footerBlue, footerGray };
  });
  expect(ink.bodyBlue, '预览正文应有蓝色文字').toBeGreaterThan(100);
  expect(ink.footerGray, '预览页脚应有灰色页码').toBeGreaterThan(10);
  expect(ink.footerBlue, '预览页脚不能继承正文蓝色').toBe(0);
}

export const listStyles = ({ page, token }: Actor) => readApi<Style[]>(page.request, token, '/qrepo/paperStyle/list');

export async function saveStyle(admin: Actor, name: string, before: Style[], expected: Record<string, unknown>) {
  const { page, token } = admin;
  const added = responseFor(page, 'POST', '/qrepo/paperStyle/add');
  await page.getByRole('button', { name: /^保\s*存$/ }).click();
  await businessResponse(await added);
  await expect(page).toHaveURL(url => url.pathname === '/system/question-setting');
  const after = await listStyles(admin);
  const own = after.filter(item => item.name === name);
  expect(own).toHaveLength(1);
  expect(typeof own[0].id).toBe('string');
  expect([false, 0]).toContain(own[0].defaulted);
  expect(isDeepStrictEqual(after.filter(item => item.id !== own[0].id), before),
    '其他样式与默认设置必须保持不变').toBe(true);
  const saved = await readApi<Style>(page.request, token, `/qrepo/paperStyle/${own[0].id}`);
  assertPreparedStyle(saved.style, expected);
}

export async function openNewStyle(page: Page, name: string, checkRequired = false) {
  expect(name).toMatch(/^E2E-/);
  expect(name.length).toBeLessThanOrEqual(50);
  await page.goto('/system/question-setting', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '新建样式' }).click();
  const dialog = page.getByRole('dialog', { name: '选择纸张布局' });
  await expect(dialog.getByRole('radio', { name: /一栏/ })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: '双面打印' })).toBeChecked();
  await dialog.getByRole('button', { name: /确\s*定/ }).click();
  await expect(page).toHaveURL(url => url.pathname.endsWith('/paper-style/create')
    && url.searchParams.get('paperSize') === '1' && url.searchParams.get('printSetup') === '2');

  const nameInput = page.getByPlaceholder('请输入样式名称');
  if (checkRequired) {
    const attempts: string[] = [];
    const record = (request: Request) => {
      const path = new URL(request.url()).pathname;
      if (/\/(paperStyle\/add|paper\/preview-style)$/.test(path)) attempts.push(path);
    };
    page.on('request', record);
    try {
      await expect(nameInput).toBeEmpty();
      await page.getByRole('button', { name: /^预\s*览$/ }).click();
      await expect(page.getByText('请输入样式名称', { exact: true })).toBeVisible();
      // 清掉上一次错误后再点保存，防止沿用预览错误造成假通过。
      await nameInput.fill(name);
      await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
      await nameInput.clear();
      await page.getByRole('button', { name: /^保\s*存$/ }).click();
      await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByRole('region', { name: '试卷编辑画布' })).toBeVisible();
      expect(attempts, '名称必填，空名不能发起预览和保存').toEqual([]);
    } finally {
      page.off('request', record);
    }
  }
  await nameInput.fill(name);
  await expect(page.locator('[data-paper-style-canvas]')).toHaveCount(2);
}

export async function checkPersonnelStyle(admin: Actor, name: string) {
  const { page } = admin;
  const before = await listStyles(admin);
  expect(before.some(item => item.name === name), '只可新增独立样式').toBe(false);
  await openNewStyle(page, name, true);
  const canvas = page.getByRole('region', { name: '试卷编辑画布' });
  const cover = canvas.locator('[data-paper-style-canvas="1"]');
  const body = canvas.locator('[data-paper-style-canvas="2"]');
  const question = body.getByText(/示例试题题干/);
  const nameInput = page.getByPlaceholder('请输入样式名称');
  await expect(canvas.locator('[data-paper-style-canvas]')).toHaveCount(2);
  await expect(cover.getByText('试卷标题', { exact: true })).toBeVisible();
  await expect(cover).toContainText(/姓名.*准考证号/);
  await expect(cover).not.toContainText(/示例试题题干|第1页/);
  await expect(question).toHaveCSS('font-family', /^"?Noto Serif SC"?,/);
  for (const pageNo of [1, 2]) {
    await expectRenderedPage(page.getByAltText(`第${pageNo}页缩略图`, { exact: true }));
  }
  const bodyButton = page.getByRole('button', { name: '第2页', exact: true });
  await bodyButton.click();
  await expect(bodyButton).toHaveAttribute('aria-current', 'page');

  const margins = [
    ['上边距', 'margin-top', expectedStyle.topMargin], ['下边距', 'margin-bottom', expectedStyle.bottomMargin],
    ['左边距', 'margin-left', expectedStyle.leftMargin], ['右边距', 'margin-right', expectedStyle.rightMargin],
  ] as const;
  for (const [label, css, cm] of margins) {
    await page.getByLabel(label, { exact: true }).fill(String(cm));
    for (const sheet of [cover, body]) {
      const area = sheet.getByTestId('paper-style-text-area');
      await expect.poll(() => area.evaluate((node, property) =>
        parseFloat(getComputedStyle(node).getPropertyValue(property)), css)).toBeCloseTo(cm * 96 / 2.54, 1);
    }
  }
  const font = page.locator('.ant-select').filter({ has: page.getByRole('combobox', { name: '正文字体' }) });
  const selected = (text: string) => page.locator('form').getByText(text, { exact: true });
  await choose(font, '楷体 · LXGW WenKai');
  await choose(selected('四号'), '小二');
  await choose(selected('1.5倍'), '2倍');
  await expect(question).toHaveCSS('font-family', /^"?LXGW WenKai"?,/);
  await expect(question).toHaveCSS('font-size', '24px');
  await expect(question).toHaveCSS('line-height', '48px');
  await checkLoadedFont(question, 'LXGW WenKai');
  await choose(font, '黑体 · Noto Sans SC');
  await choose(selected('小二'), '小三');
  await choose(selected('2倍'), '1.5倍');
  await expect(question).toHaveCSS('font-family', /^"?Noto Sans SC"?,/);
  await checkLoadedFont(question, 'Noto Sans SC');
  await page.getByText('#000000', { exact: true }).click();
  await page.locator('.ant-color-picker-hex-input input').fill('1677FF');
  await nameInput.click();
  await choose(page.getByText('单列（每行 1 项）', { exact: true }), '双列（每行 2 项）');
  await page.getByPlaceholder('如：全部测验到此结束').fill(endText);
  await checkBody(body);

  const save = page.getByRole('button', { name: /^保\s*存$/ });
  const images = await renderStyle(page, () => page.getByRole('button', { name: /^预\s*览$/ }).click(), expectedStyle);
  await expect(save).toBeHidden();
  await expect(page.getByRole('button', { name: '退出预览' })).toHaveCount(0);
  await checkPreviewInk(images[1]);
  await page.getByText('返回', { exact: true }).click();
  await expect(save).toBeVisible();
  await expect(bodyButton).toHaveAttribute('aria-current', 'page');
  await expect(nameInput).toHaveValue(name);
  for (const [label, , cm] of margins) await expect(page.getByLabel(label, { exact: true })).toHaveValue(String(cm));
  await checkBody(body);
  expect(isDeepStrictEqual(await listStyles(admin), before), '预览和返回不得提前保存或修改原有样式').toBe(true);

  await saveStyle(admin, name, before, {
    ...expectedStyle,
    fontStyle: "line-height:1.5;font-size:15pt;font-family:'Noto Sans SC';color:rgb(22,119,255);",
  });
}

export async function renderStyle(
  page: Page, trigger: () => Promise<void>, expected: Record<string, unknown>, count = 2,
) {
  const [response] = await Promise.all([
    page.waitForResponse(candidate => candidate.request().method() === 'POST'
      && new URL(candidate.url()).pathname.endsWith('/support/paper/preview-style'), { timeout: 90_000 }),
    trigger(),
  ]);
  const { pages } = await businessResponse<{ pages: { content: string }[] }>(response);
  expect(response.request().postDataJSON()).toMatchObject({ style: expected, rasterized: true });
  expect(pages.length).toBe(count);
  const images: Locator[] = [];
  for (const [index, data] of pages.entries()) {
    const image = page.getByRole('img', { name: `样式第 ${index + 1} 页，共 ${count} 页`, exact: true });
    await expectRenderedPage(image);
    const current = await image.evaluate((node: HTMLImageElement, content) =>
      node.src === 'data:image/png;base64,' + content, data.content);
    expect(current, '预览图必须来自当前请求的对应页').toBe(true);
    images.push(image);
  }
  return images;
}
