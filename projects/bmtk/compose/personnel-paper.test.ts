import { expect, test } from '@playwright/test';
import { assertPersonnelPaper, type PersonnelPaper } from './personnel-paper.assertions';
import { expectPickerLayout, expectRenderedPage } from './personnel-paper.page';

const paperId = '9007199254740995';
const cover = { coverMainTitle: '封面甲', coverSubTitle: '副标题', coverExamDate: '2026年6月', coverNoticeBody: '说明乙\n第二行', bodyTopNotice: '开场丙', endBannerText: '结束丁', footerPrefix: '《戊》' };
const paper: PersonnelPaper = {
  kind: 'written', style: { id: '9007199254740993', name: '笔试试卷标准样式' },
  paperName: '暂存与提交', questions: ['甲题', '乙题'], ids: ['9007199254740996', '9007199254740997'], ...cover,
};
const draft = {
  styleId: paper.style.id, paperName: paper.paperName, paperScore: '10.00',
  qrPaperStemDTOList: [{ paperPartName: '第一部分' }, { paperPartName: '第二部分' }],
  qrPaperQuestionDTOList: paper.questions.map((question, index) => ({
    originalQuestionId: paper.ids[index], questionScore: String(2.5 + index * 5), questionContent: JSON.stringify({ question }),
  })),
};
const edited = { ...draft, paperJson: JSON.stringify({ personnelCoverOverride: cover }) };
const persisted = { ...edited, paperId };

test('人才版未保存预览不能创建试卷，卷面不得丢失', () => {
  assertPersonnelPaper(draft, paper, 'optionPreview');
  assertPersonnelPaper(edited, paper, 'currentPreview');
  assertPersonnelPaper(edited, paper, 'draftRequest');
  expect(() => assertPersonnelPaper(persisted, paper, 'currentPreview')).toThrow();
  expect(() => assertPersonnelPaper(draft, paper, 'currentPreview')).toThrow();
});

test('人才版组卷、审卷之间识别长 ID 损失、原题替换、分值或部分名称丢失、回退公共样式', () => {
  assertPersonnelPaper(persisted, paper, 'persisted', paperId);
  const [a, b] = draft.qrPaperQuestionDTOList;
  for (const defect of [
    { paperId: '9007199254740996' }, { styleId: '9007199254740992' }, { paperScore: 4 },
    { paperJson: '{}' }, { qrPaperStemDTOList: [...draft.qrPaperStemDTOList].reverse() },
    ...['coverSubTitle', 'coverExamDate', 'coverNoticeBody'].map(key => ({
      paperJson: JSON.stringify({ personnelCoverOverride: { ...cover, [key]: '说明乙' } }),
    })), { qrPaperStemDTOList: [{}] }, { qrPaperQuestionDTOList: [a, a] },
    { qrPaperQuestionDTOList: [a, { ...b, questionContent: a.questionContent }] },
    { qrPaperQuestionDTOList: [a, { ...b, questionScore: '2' }] },
  ]) expect(() => assertPersonnelPaper({ ...persisted, ...defect }, paper, 'persisted', paperId)).toThrow();
});

test('人才版预览实际解码缩略图，空白页不能通过', async ({ page }) => {
  await page.setContent('<img alt="缩略图">');
  const image = page.getByRole('img');
  for (const blank of [false, true]) {
    await image.evaluate((img: HTMLImageElement, blank) => {
      const canvas = document.createElement('canvas');
      canvas.width = 84;
      canvas.height = 119;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 84, 119);
      ctx.fillStyle = 'black';
      if (!blank) ctx.fillRect(10, 15, 64, 2);
      img.src = canvas.toDataURL();
    }, blank);
    if (blank) await expect(expectRenderedPage(image)).rejects.toThrow('每一页都应有可见内容');
    else await expectRenderedPage(image);
  }
});

test('筛题检查真实量取两档视口的排列，结束后恢复原视口', async ({ page }) => {
  const old = page.viewportSize();
  await page.setContent(`<style>
    form { display:flex; flex-wrap:wrap; gap:16px; width:calc(70vw - 58px) }
    .ant-select { flex:1 1 148px; min-width:0; height:40px }
    input { width:100% }
  </style>
  <form aria-label="组卷题目筛选">
    <div class="ant-select"><input id="questionTypeIds"></div>
    <div class="ant-select"><input id="level"></div>
    <div class="ant-select"><input id="tagId"></div>
  </form>`);
  await expectPickerLayout(page, page.getByRole('form'));
  expect(page.viewportSize()).toEqual(old);
});
