import { expect, test } from '@playwright/test';
import { withQuestion } from '../flows/personnel-review-dedup.flow';
import { boundarySample } from '../flows/personnel-dedup-settings.flow';
import { buildImport, type Destination } from './personnel-dedup.api';

const target: Destination = {
  folderId: '9007199254740993', bankId: '9007199254740995',
  paperName: 'E2E整卷', paperYear: 2025, importMode: 'template', usageType: 'UNUSED',
};

test('查重踩线样本的编码和汉字交替且词频均为一，公共词占比分别舍入到 84 和 85', () => {
  const tokens = (text: string): string[] => text.match(/E2E[a-f0-9]{8}|[\u4e00-\u9fff]/g) ?? [];
  for (const [length, score] of [[19, 84], [20, 85]] as const) {
    const pair = boundarySample(length);
    const left = tokens(pair.original);
    const right = tokens(pair.changed);
    expect(left.join('')).toBe(pair.original);
    expect(right.join('')).toBe(pair.changed);
    for (const words of [left, right]) {
      expect(words).toHaveLength(length);
      expect(new Set(words).size).toBe(length);
    }
    const shared = left.filter(word => right.includes(word));
    expect(shared).toHaveLength(length - 3);
    expect(Math.round(100 * shared.length / length)).toBe(score);
  }
});

test('储备题预检与保存使用同一棵题目树，整卷标签不下发到单题，长 ID 不丢精度', () => {
  const { paper, reserve } = buildImport(target, ['第一题', '带有 "引号" 的第二题'], ['E2E原有']);
  expect(paper.folderId).toBe(target.folderId);
  expect(paper).not.toHaveProperty('bankId');
  expect(reserve).toMatchObject({ bankId: target.bankId, folderId: target.folderId, sourceTags: ['E2E原有'] });
  expect(paper.sourceTags).toEqual(reserve.sourceTags);
  expect(paper.qrPaperQuestionDTOList.map(row => JSON.parse(row.questionContent))).toEqual(reserve.questions);
  for (const question of reserve.questions) expect(question).not.toHaveProperty('sourceTags');
});

test('删除同卷重复题后重新生成历史卷，试题顺序、题号、大题分值与总分同步', () => {
  const history: Destination = { ...target, usageType: 'USED_HISTORY', importMode: 'whole_paper' };
  const items = ['重复', '重复', '保留'];
  const original = buildImport(history, items).paper;
  items.splice(1, 1);
  const revised = buildImport(history, items).paper;
  expect(original.qrPaperQuestionDTOList).toHaveLength(3);
  expect(revised).toMatchObject({
    usageType: 'USED_HISTORY', importMode: 'whole_paper', paperYear: 2025, questionTotal: 2, paperScore: 2,
    qrPaperStemDTOList: [{ stemsNo: 1, questionScore: 2 }],
  });
  expect(revised.qrPaperQuestionDTOList.map(row => [
    row.questionNo, row.questionStemNo, row.questionScore, JSON.parse(row.questionContent).question,
  ])).toEqual([[1, 1, 1, '重复'], [2, 1, 1, '保留']]);
});

test('跨模块查重只替换组卷副本的可见题干，精确和近似两次提交互不污染', () => {
  const original = {
    question: '原题', questionContent: '原题', subQuestions: [{ question: '甲', answer: 'true' }],
    questionTypeId: '9007199254740993', questionScore: 5,
  };
  const draft = {
    paperId: '9007199254740995', paperScore: 5, composeRevision: '原始版本',
    qrPaperQuestionDTOList: [{ originalQuestionId: '9007199254740997', questionContent: JSON.stringify(original) }],
  };
  const exact = withQuestion(draft, '甲，乙');
  const near = withQuestion(draft, '乙，甲');
  for (const [actual, text] of [[draft, '原题'], [exact, '甲，乙'], [near, '乙，甲']] as const) {
    expect(actual).toMatchObject({
      paperId: draft.paperId, composeRevision: '原始版本', paperScore: 5,
      qrPaperQuestionDTOList: [{ originalQuestionId: '9007199254740997' }],
    });
    expect(JSON.parse(actual.qrPaperQuestionDTOList[0].questionContent))
      .toEqual({ ...original, question: text, questionContent: text });
  }
});
