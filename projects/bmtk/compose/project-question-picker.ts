import { expect, type Page } from '@playwright/test';
import { businessResponse } from '../support/api';

interface QuestionPage<T> {
  records: T[];
  current: string | number;
  pages: string | number;
}

export async function openProjectQuestionPicker<T extends { id: string }>(page: Page) {
  const listPath = '/qrQuestionEntity/getByCatalogForProject';
  const waitForPage = (number: number) => page.waitForResponse(response => {
    const request = response.request();
    return request.method() === 'POST' && new URL(response.url()).pathname.endsWith(listPath)
      && Number(request.postDataJSON()?.pageNo) === number;
  });
  const [initial] = await Promise.all([
    waitForPage(1),
    page.getByText('添加题目', { exact: true }).filter({ visible: true }).click(),
  ]);
  let result = await businessResponse<QuestionPage<T>>(initial);
  const drawer = page.getByRole('dialog').filter({ hasText: '添加题目' });
  await expect(drawer).toBeVisible();
  const pagination = drawer.locator('.ant-pagination');
  const locations = new Map<string, number>();
  const showPage = async (number: number) => {
    if (Number(result.current) !== number) {
      const [response] = await Promise.all([
        waitForPage(number),
        pagination.getByTitle(String(number), { exact: true }).click(),
      ]);
      result = await businessResponse<QuestionPage<T>>(response);
      expect(Number(result.current), '选题列表必须返回实际请求的页码').toBe(number);
    }
    for (const question of result.records) locations.set(question.id, number);
  };

  const records: T[] = [];
  const pages = Number(result.pages);
  for (let number = 1; number <= pages; number++) {
    await showPage(number);
    records.push(...result.records);
  }

  return {
    records,
    async select(id: string) {
      const number = locations.get(id);
      expect(number, `选题列表必须包含原题 ${id}`).toBeDefined();
      await showPage(number!);
      // 选入题目后服务端可能重排列表，旧页码只能作为查找起点。
      const found = () => result.records.some(question => question.id === id);
      for (let candidate = 1; candidate <= pages && !found(); candidate++) {
        if (candidate !== number) await showPage(candidate);
      }
      expect(found(), `分页重排后仍须找到原题 ${id}`).toBe(true);
      const card = drawer.locator(`[data-confidential-target-type="QUESTION"][data-confidential-target-id="${id}"]`);
      await expect(card).toHaveCount(1);
      const item = card.locator('..');
      const [reserved] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST'
          && new URL(response.url()).pathname.endsWith('/paper-compose/reserve-question')
          && response.request().postDataJSON()?.questionId === id),
        item.getByRole('button', { name: '加入试卷', exact: true }).click(),
      ]);
      expect(await businessResponse(reserved)).toMatchObject({ questionId: id, locked: true });
      await expect(item.getByRole('button', { name: '取消添加', exact: true })).toBeVisible();
    },
    async close() {
      await drawer.getByRole('button', { name: /close|关闭/i }).click();
      await expect(drawer).toBeHidden();
    },
  };
}
