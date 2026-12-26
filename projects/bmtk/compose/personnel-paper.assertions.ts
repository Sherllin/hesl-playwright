import { expect } from '@playwright/test';
import { parseJson } from '../support/api';
import type { PersonnelOutput } from '../paper-make/personnel-output.assertions';

export interface PersonnelPaper extends PersonnelOutput {
  paperName: string;
  style: { id: string; name: string };
  ids: readonly [string, string];
}

export function coverFields(paper: PersonnelPaper) {
  const { coverMainTitle, coverSubTitle, coverExamDate, coverNoticeBody, bodyTopNotice, endBannerText, footerPrefix } = paper;
  return { coverMainTitle, coverSubTitle, coverExamDate, coverNoticeBody, bodyTopNotice, endBannerText, ...(footerPrefix ? { footerPrefix } : {}) };
}

interface Snapshot {
  paperId?: string;
  styleId: string;
  paperName: string;
  paperJson?: string;
  paperScore?: number | string;
  qrPaperStemDTOList: { paperPartName: string }[];
  qrPaperQuestionDTOList: { originalQuestionId: string; questionContent: string; questionScore: number | string }[];
}

type Stage = 'optionPreview' | 'currentPreview' | 'draftRequest' | 'persisted';

// 同一份预期贯穿预览、暂存、重进、提交与审卷，不能拿上一次响应充当下一步的期望值。
export function assertPersonnelPaper(data: unknown, expected: PersonnelPaper, stage: Stage, paperId?: string) {
  const actual = data as Snapshot;
  if (stage === 'persisted') {
    expect(paperId).toMatch(/^\d+$/);
    expect(actual.paperId, '保持同一张试卷').toBe(paperId);
  } else {
    expect(actual.paperId ?? '', '新卷首次暂存之前没有已落库试卷').toBe('');
  }
  expect(actual.styleId).toBe(expected.style.id);
  expect(actual.paperName).toBe(expected.paperName);
  const written = expected.kind === 'written';
  expect(actual.qrPaperStemDTOList.map(row => row.paperPartName)).toEqual(
    written ? ['第一部分', '第二部分'] : ['第一部分'],
  );
  const items = actual.qrPaperQuestionDTOList;
  expect(items.map(item => item.originalQuestionId), '选题顺序和原题身份').toEqual(expected.ids);
  expect(items.map(item => Number(item.questionScore))).toEqual(written ? [2.5, 7.5] : [2, 3]);
  for (const [index, item] of items.entries()) {
    const content = parseJson<{ question: string }>(item.questionContent);
    expect(content.question).toContain(expected.questions[index]);
    if (index === 0 && expected.emphasized) {
      expect(content.question).toMatch(/<span[^>]*(?:data-emphasis-dot="true"|text-emphasis:[^;"]*dot)[^>]*>蓦然<\/span>/);
    }
  }
  if (stage === 'persisted' || stage === 'draftRequest') expect(Number(actual.paperScore)).toBe(written ? 10 : 5);
  if (stage !== 'optionPreview') {
    const json = parseJson<{ personnelCoverOverride: object }>(actual.paperJson ?? '{}');
    expect(json.personnelCoverOverride, '卷面信息应只绑定当前试卷').toEqual(coverFields(expected));
  }
}
