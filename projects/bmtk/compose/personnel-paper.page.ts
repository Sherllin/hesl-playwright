import { expect, type Locator, type Page, type Request, type Response } from '@playwright/test';
import { businessResponse, parseJson, responseFor } from '../support/api';
import { openProjectQuestionPicker } from './project-question-picker';
import type { Tag } from '../question-bank/personnel-dedup.api';
import { assertPersonnelPaper, type PersonnelPaper } from './personnel-paper.assertions';

// 白图、透明图、加载失败的图片均不能作为预览成功的证据。缩略图与预览页均为同源或 data URL。
export async function expectRenderedPage(image: Locator) {
  await expect(image).toBeVisible({ timeout: 60_000 });
  const ink = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(img.naturalWidth, 600);
    canvas.height = Math.round(canvas.width * img.naturalHeight / img.naturalWidth);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] > 100 && Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) < 225) dark++;
    }
    return dark / (canvas.width * canvas.height);
  });
  expect(ink, '每一页都应有可见内容').toBeGreaterThan(0.0005);
  expect(ink, '预览底色应为纸张白底').toBeLessThan(0.5);
}

async function checkPreview(page: Page, response: Response) {
  const { pages } = await businessResponse<{ pages: { width: number; height: number; content: string }[] }>(response);
  expect(pages.length, '独立封面和两道短题正文').toBe(2);
  const articles = page.locator('article[data-confidential-target-name="试卷预览"]');
  await expect(articles).toHaveCount(2, { timeout: 30_000 });
  for (const [index, data] of pages.entries()) {
    const image = articles.getByRole('img', { name: '试卷第 ' + (index + 1) + ' 页', exact: true });
    await expectRenderedPage(image);
    const samePage = await image.evaluate((img: HTMLImageElement, result) =>
      img.naturalWidth === result.width && img.naturalHeight === result.height &&
      img.src === 'data:image/png;base64,' + result.content, data);
    expect(samePage, '浏览器展示的必须是本次生成的对应页').toBe(true);
  }
  await page.getByRole('button', { name: '退出预览' }).click();
  await expect(articles).toHaveCount(0);
}

// AntD 虚拟列表只挂载可视项。逐项键盘滚动，始终以完整名称确认选项。
async function findOption(page: Page, name: string) {
  const list = page.locator('.ant-select-dropdown:visible');
  const option = list.locator('.ant-select-item-option').filter({ has: page.getByText(name, { exact: true }) });
  await expect(list).toBeVisible();
  await expect.poll(async () => {
    if (await option.count()) return true;
    await page.keyboard.press('ArrowDown');
    return false;
  }, { timeout: 20_000, intervals: [50], message: '下拉列表中找不到 ' + name }).toBe(true);
  await expect(option).toHaveCount(1);
  return option;
}

export async function expectPickerLayout(page: Page, form: Locator) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('需要可调整尺寸的视口以验证筛选栏');
  const fields = form.locator('.ant-select');
  await expect(fields).toHaveCount(3);
  expect(await fields.evaluateAll(items => items.map(item => item.querySelector('input')?.id)))
    .toEqual(['questionTypeIds', 'level', 'tagId']);
  try {
    for (const width of [780, 700]) {
      await page.setViewportSize({ ...viewport, width });
      await expect.poll(() => fields.evaluateAll((items, width) => {
        const [type, level, tag] = items.map(item => item.getBoundingClientRect());
        const close = (delta: number) => Math.abs(delta) < 1;
        return type.width > 0 && level.width > 0 && tag.width > 0 &&
          close(type.top - level.top) && close(level.left - type.right - 16) &&
          (width === 780
            ? close(tag.top - level.top) && close(tag.left - level.right - 16)
            : close(tag.left - type.left) && close(tag.top - type.bottom - 16));
      }, width), { message: width + 'px 题型、难度、标签应按顺序排布并保留 16px 间距' }).toBe(true);
    }
  } finally {
    await page.setViewportSize(viewport);
  }
}

export class PersonnelPaperPage {
  constructor(private readonly page: Page) {}

  async selectByTag(paper: PersonnelPaper, bankId: string, tag: Tag, emptyTag: Tag) {
    const page = this.page;
    const catalog = '/qrQuestionEntity/getByCatalogForProject';
    const picker = await openProjectQuestionPicker(page);
    type Questions = { records: { id: string }[] };
    expect(picker.records.map(q => q.id).sort()).toEqual([...paper.ids].sort());
    const drawer = page.getByRole('dialog').filter({ hasText: '添加题目' });
    const card = (index: number) => drawer.locator('[data-confidential-target-type="QUESTION"][data-confidential-target-id="' + paper.ids[index] + '"]');
    await expect(card(1)).toContainText(paper.questions[1]);
    const form = drawer.getByRole('form', { name: '组卷题目筛选' });
    await expectPickerLayout(page, form);
    const filter = form.locator('.ant-select').filter({ has: page.locator('#tagId') });
    const filterBy = async (chosen: Tag) => {
      await filter.click();
      const option = await findOption(page, chosen.name);
      const [response] = await Promise.all([responseFor(page, 'POST', catalog), option.click()]);
      expect(parseJson(response.request().postData()!)).toMatchObject({ bankId, tagId: chosen.id, pageNo: 1 });
      return (await businessResponse<Questions>(response)).records.map(q => q.id);
    };
    expect(await filterBy(emptyTag)).toEqual([]);
    await expect(drawer.locator('.ant-empty')).toBeVisible();
    await expect(drawer.locator('[data-confidential-target-type="QUESTION"]')).toHaveCount(0);
    expect(await filterBy(tag)).toEqual([paper.ids[0]]);
    await expect(drawer.locator('.ant-empty')).toHaveCount(0);
    await expect(card(1)).toHaveCount(0);
    await expect(card(0)).toContainText(paper.questions[0]);
    await picker.select(paper.ids[0]);
    await filter.hover();
    const [cleared] = await Promise.all([responseFor(page, 'POST', catalog), filter.locator('.ant-select-clear').click()]);
    expect(parseJson(cleared.request().postData()!)).not.toHaveProperty('tagId');
    expect((await businessResponse<Questions>(cleared)).records.map(q => q.id)).toContain(paper.ids[1]);
    await expect(card(1)).toContainText(paper.questions[1]);
    await picker.select(paper.ids[1]);
    await picker.close();
  }

  async addParts(written: boolean) {
    for (let i = 0; i < (written ? 2 : 1); i++) {
      const section = this.page.locator('#question-stem-' + i);
      const action = section.getByText('添加分卷/部分', { exact: true });
      await action.locator('xpath=../..').hover();
      await action.click();
      const part = section.locator('div.group').filter({ hasText: /^第一部分/ });
      await expect(part).toBeVisible();
      if (i === 1) {
        await part.hover();
        await part.getByText('编辑', { exact: true }).click();
        const input = section.locator('#question-part-name-1');
        await input.fill('第二部分');
        await input.blur();
      }
    }
    await this.expectParts(written);
  }

  async expectParts(written: boolean) {
    const labels = written ? ['第一部分', '第二部分'] : ['第一部分'];
    const sidebar = this.page.locator('.sticky').filter({ hasText: '拖动题号可调整题目顺序' });
    await expect(sidebar.getByText(/^第[一二]部分$/)).toHaveText(labels);
    for (const [index, label] of labels.entries()) {
      const part = this.page.locator('#question-stem-' + index + ' div.group').filter({ hasText: new RegExp('^' + label) });
      await expect(part).toBeVisible();
      await expect(sidebar.getByText(label, { exact: true })).toBeVisible();
    }
  }

  private async styleOption(name: string) {
    const input = this.page.locator('input#styleId');
    if (await input.getAttribute('aria-expanded') !== 'true') {
      await this.page.locator('.ant-select-selector').filter({ has: input }).click();
    }
    return findOption(this.page, name);
  }

  async checkCover(paper: PersonnelPaper, edit = false, cancelChange = false) {
    const page = this.page;
    await page.getByRole('button', { name: edit ? '卷面信息' : '卷面信息（已填写）', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /本卷卷面信息/ });
    await expect(dialog).toContainText('仅作用于当前试卷，不影响公共样式');
    if (edit) {
      const fillTemplate = async (action: string, field: RegExp, value: RegExp) => {
        await dialog.getByText(action, { exact: true }).click();
        await expect(dialog.getByPlaceholder(field)).toHaveValue(value);
      };
      await fillTemplate('填入笔试说明', /填写本场考试的题量/, /^本次考试共XX题，时限XX分钟[\s\S]*\n4\. 试题答错不倒扣分。[\s\S]*严禁折叠答题卡！$/);
      await fillTemplate('填入考官须知', /填写本场考试的题量/, /^一、本次面试[\s\S]*\n三、此题本属内部材料[\s\S]*统一收回。$/);
      await fillTemplate('填入面试指导语', /所有试题均在答题卡/, /^指导语：\n你好，欢迎参加今天的面试[\s\S]*【提示：开始计时】$/);
      await fillTemplate('填入面试结束语', /样式固定默认|留空不显示/, /^结束语：\n[\s\S]*若时间未用完[\s\S]*若时间已用完[\s\S]*谢谢你的合作！$/);
      await expect(dialog.getByPlaceholder(/填写本场考试的题量/)).toHaveValue(/^一、本次面试/);
      await expect(dialog.getByPlaceholder(/所有试题均在答题卡/)).toHaveValue(/^指导语：/);
    }
    const fields: [RegExp, string][] = [
      [/如：面试题本/, paper.coverSubTitle], [/如：2026年6月/, paper.coverExamDate],
      [/留空自动取试卷名称/, paper.coverMainTitle], [/填写本场考试的题量/, paper.coverNoticeBody],
      [/所有试题均在答题卡/, paper.bodyTopNotice], [/样式固定默认|留空不显示/, paper.endBannerText],
    ];
    if (paper.footerPrefix) fields.push([/留空自动带/, paper.footerPrefix]);
    else await expect(dialog.getByPlaceholder(/留空自动带/)).toHaveCount(0);
    for (const [hint, value] of fields) {
      const input = dialog.getByPlaceholder(hint);
      if (edit) await input.fill(value);
      else {
        await expect(input).toHaveValue(value);
        if (cancelChange) await input.fill('取消本次修改');
      }
    }
    await dialog.getByRole('button', { name: edit ? /^确\s*定$/ : /^取\s*消$/ }).click();
    await expect(dialog).toBeHidden();
  }

  async previewUnsaved(paper: PersonnelPaper) {
    const page = this.page;
    const writes: string[] = [];
    const observe = (request: Request) => {
      const pathname = new URL(request.url()).pathname;
      if (/\/paper-compose\/save(-draft)?$/.test(pathname)) writes.push(pathname);
    };
    const preview = async (button: Locator, stage: 'optionPreview' | 'currentPreview') => {
      const [response] = await Promise.all([responseFor(page, 'POST', '/support/paper/compose-preview-pages'), button.click()]);
      assertPersonnelPaper(parseJson(response.request().postData()!), paper, stage);
      await checkPreview(page, response);
      await expect(page.getByPlaceholder('请输入试卷标题')).toHaveValue(paper.paperName);
    };
    await expect(page.getByRole('button', { name: /^卷面信息/ })).toHaveCount(0);
    page.on('request', observe);
    try {
      const option = await this.styleOption(paper.style.name);
      await preview(option.getByRole('button', { name: /^预\s*览$/ }), 'optionPreview');
      await (await this.styleOption(paper.style.name)).getByText(paper.style.name, { exact: true }).click();
      const modal = page.locator('.ant-modal-content').filter({ hasText: '确认应用所选试卷样式' });
      await modal.getByRole('button', { name: /^确\s*[定认]$/ }).click();
      await this.checkCover(paper, true);
      await preview(page.getByRole('button', { name: '预览试卷', exact: true }), 'currentPreview');
      await this.checkCover(paper, false, true);
      await this.checkCover(paper);
      expect(writes, '预览及返回不得暗中创建、暂存或提交试卷').toEqual([]);
    } finally {
      page.off('request', observe);
    }
  }

  async checkInheritedStyle(paper: PersonnelPaper, paperId: string) {
    const page = this.page;
    const row = page.locator('div.border-b').filter({ has: page.getByRole('heading', { level: 2, name: paper.paperName, exact: true }) });
    await expect(row.getByText(paper.style.name, { exact: true })).toBeVisible();
    await expect(row.getByText('待重新关联')).toHaveCount(0);
    await row.getByRole('button', { name: '关联样式' }).click();
    const modal = page.locator('.ant-modal-content').filter({ hasText: '选择试卷使用的样式' });
    await expect(modal.getByRole('radio', { name: paper.style.name, exact: true })).toBeChecked();
    await modal.getByRole('button', { name: /^取\s*消$/ }).click();
    const [response] = await Promise.all([
      responseFor(page, 'POST', '/support/paper/make-preview-pages'), row.getByRole('button', { name: '预览试卷' }).click(),
    ]);
    expect(parseJson(response.request().postData()!)).toMatchObject({ paperId, styleId: paper.style.id });
    await checkPreview(page, response);
    await expect(row.getByText(paper.style.name, { exact: true })).toBeVisible();
  }
}
