import { expect, type Page } from '@playwright/test';
import { ComposePage } from './compose.page';
import { openProjectQuestionPicker } from './project-question-picker';

export class StyleExamComposePage {
  constructor(private readonly page: Page) { }

  async addAndScore(expectedIds: readonly string[]) {
    const picker = await openProjectQuestionPicker(this.page);
    expect(picker.records.map(q => q.id).sort(), '同一项目审核通过的37题全部可选').toEqual([...expectedIds].sort());
    for (const id of expectedIds) await picker.select(id);
    await picker.close();
    await new ComposePage(this.page).setChildScores(expectedIds.map((_, index) => index === expectedIds.length - 1 ? 28 : 2));
    await new ComposePage(this.page).expectTotal(37, 100);
  }
}
