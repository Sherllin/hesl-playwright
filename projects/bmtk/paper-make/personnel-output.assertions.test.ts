import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { runPython } from '../../../packages/runtime/python';
import { assertPersonnelOutput, type PersonnelOutput } from './personnel-output.assertions';

const examples = [
  ['written', 'none', ''],
  ['interview', 'none', ''],
  ['written', 'pdf-warning', 'PDF 仅笔试封面'],
  ['written', 'word-part', 'Word 正文应有唯一的第二部分'],
  ['written', 'pdf-score', 'PDF 第一部分 的分值摘要'],
  ['written', 'word-date', 'Word 封面副标题和日期'],
  ['written', 'dots-good', ''],
  ['written', 'dots-word', 'Word 原生下着重号'],
  ['written', 'dots-extra', 'PDF 加点字下方'],
  ['written', 'dots-missing', 'PDF 加点字下方'],
  ['written', 'dots-pdf', 'PDF 加点字下方'],
  ['written', 'desktop-wrong', '桌面排版正文页码'],
  ['interview', 'pdf-candidate', 'PDF 封面考生信息'],
  ['written', 'pdf-cover-number', 'PDF 封面不应有页码'],
  ['written', 'pdf-footer', 'PDF 正文页脚'],
  ['written', 'pdf-order', 'PDF 第二题 正文顺序'],
  ['interview', 'pdf-number', 'PDF 第 1 题题号和题干'],
  ['written', 'word-break', 'Word 应为独立封面'],
  ['written', 'word-total', 'Word 应使用动态页码域'],
  ['interview', 'word-literal', 'Word 应使用动态页码域'],
  ['interview', 'word-stem', 'Word 第一题 应完整且仅出现一次'],
  ['written', 'word-end', 'Word 卷尾语 应完整且仅出现一次'],
] as const;

for (const [kind, defect, reason] of examples) {
  test(`人才版带水印注释的下载文件检查 ${kind} ${defect}`, async () => {
    const python = process.env.BMTK_PDF_PYTHON || 'python3';
    const sample: PersonnelOutput = {
      kind, coverSubTitle: '副标题甲', coverExamDate: '2026年6月18日',
      emphasized: defect.startsWith('dots-') ? '蓦然' : undefined, coverMainTitle: '人才版测试卷', coverNoticeBody: '本场考试说明',
      bodyTopNotice: '请按顺序答题', endBannerText: '本次考试已结束',
      footerPrefix: kind === 'written' ? '笔试甲卷' : '', questions: ['青山碧水', '明月清风'],
    };
    const code = await readFile(new URL('./python/personnel-sample.py', import.meta.url), 'utf8');
    const raw = await runPython(python, code, [defect], Buffer.from(JSON.stringify(sample)));
    const files = JSON.parse(raw.toString()) as { pdf: string; docx: string; desktop: string };
    const check = assertPersonnelOutput(
      python, Buffer.from(files.pdf, 'base64'), Buffer.from(files.docx, 'base64'), sample,
      defect === 'desktop-wrong' ? Buffer.from(files.desktop, 'base64') : defect === 'none' ? Buffer.from(files.pdf, 'base64') : undefined,
    );
    if (reason) await expect(check).rejects.toThrow(reason);
    else await check;
  });
}
