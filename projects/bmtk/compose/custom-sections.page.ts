import { expect, type Page } from '@playwright/test';
import type { SectionQuestion, SectionType } from './custom-sections.assertions';
import { openProjectQuestionPicker } from './project-question-picker';

export type SectionSelection = 'continuous' | 'separate';
export class CustomSectionsComposePage {
  constructor(private readonly page: Page) { }

  async addQuestions(sources: readonly SectionQuestion[], types: readonly SectionType[], selection: SectionSelection) {
    const groups = types.map(type => sources.filter(source => source.questionTypeId === type.id));
    const batches = selection === 'continuous' ? [groups.flat()] : groups;
    for (const batch of batches) {
      const picker = await openProjectQuestionPicker<SectionQuestion>(this.page);
      expect(picker.records.map(question => question.id).sort(), '本轮26道原题在受派组卷任务中可选')
        .toEqual(sources.map(source => source.id).sort());
      for (const source of sources) {
        const actual = picker.records.find(question => question.id === source.id)!;
        expect(actual.questionTypeId).toBe(source.questionTypeId);
        expect(actual.questionTypeName).toBe(source.questionTypeName);
        expect(actual.question).toBe(source.question);
        expect(actual.answer).toBe(source.answer);
      }
      for (const source of batch) await picker.select(source.id);
      await picker.close();
    }
  }

  async expectTitles(types: readonly SectionType[]) {
    const sections = this.page.locator('[id^="question-stem-"]');
    await expect(sections, '组卷编辑页应立即显示四个独立大题').toHaveCount(4);
    for (const [index, type] of types.entries()) {
      // question-stem-N 是界面大题顺序标识；以该顺序检查标题和7/9/8/2题量。
      const section = this.page.locator(`#question-stem-${index}`);
      await expect(section).toContainText(`${['一', '二', '三', '四'][index]}、${type.name}`);
      await expect(section.locator('[data-ai-review-numbering-path]')).toHaveCount(type.count);
    }
  }
}
