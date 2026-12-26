import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { runPython } from '../../../packages/runtime/python';

export interface PersonnelOutput {
  kind: 'written' | 'interview';
  emphasized?: string;
  coverMainTitle: string;
  coverSubTitle: string;
  coverExamDate: string;
  coverNoticeBody: string;
  bodyTopNotice: string;
  endBannerText: string;
  footerPrefix: string;
  /** 笔试两部分各一道短题，面试同一大题下两道短题，按最终排序提供各自唯一的题干起始文本。 */
  questions: readonly [string, string];
}

interface Evidence {
  pdf: Array<{ text: string; footer: string; dots: boolean[] }>;
  docx: {
    pages: string[];
    titlePage: boolean;
    underDots: string;
    start: string | null;
    footers: Record<string, { text: string; fields: string[] }>;
  };
}

const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '');

function assertPages(format: string, pages: string[], expected: PersonnelOutput): void {
  expect(pages.length, `${format} 应为独立封面和一页短卷正文`).toBe(2);
  const [cover, body] = pages.map(compact);
  const written = expected.kind === 'written';
  const title = compact(expected.coverMainTitle);
  const notice = compact(expected.coverNoticeBody);
  expect(cover.includes(title) && cover.indexOf(notice) > cover.indexOf(title),
    `${format} 封面应显示当前卷面标题和说明`).toBe(true);
  for (const field of [expected.coverSubTitle, expected.coverExamDate]) {
    expect(cover.split(compact(field)).length, format + ' 封面副标题和日期各一次').toBe(2);
    expect(body.includes(compact(field)), format + ' 副标题和日期不应进入正文').toBe(false);
  }
  const warning = compact('停！请不要往下翻！听候监考老师的指示。否则，会影响你的成绩。');
  expect(cover.includes(warning), format + ' 仅笔试封面应有完整警示语').toBe(written);
  expect(body.includes(notice), `${format} 封面说明不能溢出到正文`).toBe(false);
  for (const field of ['姓名', '准考证号']) {
    expect(cover.includes(field), `${format} 封面考生信息 ${field}`).toBe(written);
  }
  expect(cover.includes('题本使用说明(考官必读)'), `${format} 面试题本说明标题`).toBe(!written);

  const ordered = [expected.bodyTopNotice, ...expected.questions, expected.endBannerText].map(compact);
  let previous = -1;
  for (const [index, marker] of ordered.entries()) {
    const label = ['卷首语', '第一题', '第二题', '卷尾语'][index];
    expect(marker.length, `${label} 验收标记不能为空`).toBeGreaterThan(0);
    expect(cover.includes(marker), `${format} ${label} 不应出现在封面`).toBe(false);
    expect(body.split(marker).length - 1, `${format} ${label} 应完整且仅出现一次`).toBe(1);
    const position = body.indexOf(marker);
    expect(position, `${format} ${label} 正文顺序`).toBeGreaterThan(previous);
    previous = position;
  }
  if (written) {
    for (const [index, label] of ['第一部分', '第二部分'].entries()) {
      const start = body.indexOf(label);
      const stem = body.indexOf(ordered[index + 1]);
      expect(body.split(label).length, format + ' 正文应有唯一的' + label).toBe(2);
      expect(start, format + ' 分卷名应位于对应大题标题之前').toBeGreaterThan(body.indexOf(ordered[index]));
      const score = index ? /(?:^|\D)7\.50*分/ : /(?:^|\D)2\.50*分/;
      expect(score.test(body.slice(start, stem)), format + ' ' + label + ' 的分值摘要').toBe(true);
    }
  }
  const numbers = written ? ['1.', '2.'] : ['第一题:', '第二题:'];
  for (const [index, number] of numbers.entries()) {
    expect(body.includes(number + ordered[index + 1]), `${format} 第 ${index + 1} 题题号和题干`).toBe(true);
  }
}

/** 仅接收下载原件。断言失败时不把试卷正文或文件数据写入报告。 */
export async function assertPersonnelOutput(
  python: string, pdf: Buffer, docx: Buffer, expected: PersonnelOutput, desktopPdf?: Buffer,
): Promise<void> {
  if (pdf.subarray(0, 5).toString() !== '%PDF-' || docx.subarray(0, 2).toString() !== 'PK') {
    throw new Error('需要实际下载的 PDF 和 DOCX 原件');
  }
  const code = await readFile(new URL('./python/personnel-output.py', import.meta.url), 'utf8');
  const input = Buffer.from(JSON.stringify({ pdf: pdf.toString('base64'), docx: docx.toString('base64') }));
  const result = JSON.parse((await runPython(python, code, [], input)).toString()) as Evidence;
  const written = expected.kind === 'written';
  const footer = written ? compact(`${expected.footerPrefix}第1页（共1页）`) : '1';

  assertPages('PDF', result.pdf.map(page => page.text), expected);
  expect(compact(result.pdf[0].footer).length, 'PDF 封面不应有页码').toBe(0);
  expect(compact(result.pdf[1].footer) === footer, 'PDF 正文页脚须从第 1 页计数且不计封面').toBe(true);

  if (desktopPdf) {
    const desktop = JSON.parse((await runPython(python, code, [], Buffer.from(JSON.stringify({
      pdf: desktopPdf.toString('base64'),
    })))).toString()) as Pick<Evidence, 'pdf'>;
    assertPages('桌面排版', desktop.pdf.map(page => page.text), expected);
    expect(compact(desktop.pdf[0].footer).length, '桌面排版封面不计页码').toBe(0);
    expect(compact(desktop.pdf[1].footer) === footer, '桌面排版正文页码与正式 PDF 一致').toBe(true);
  }
  const word = result.docx;
  if (expected.emphasized) {
    expect(word.underDots === expected.emphasized, 'Word 原生下着重号应精确覆盖指定汉字').toBe(true);
    expect(compact(result.pdf[1].text).includes(expected.emphasized + '回首'), 'PDF 加点字完整').toBe(true);
    expect(result.pdf[1].dots, 'PDF 加点字下方有两个独立圆点，邻字无多余点').toEqual([true, true, false, false]);
  }
  assertPages('Word', word.pages, expected);
  expect(word.titlePage && !word.footers.first, 'Word 封面应独立且无页脚').toBe(true);
  expect(word.start, 'Word 封面从 0 起编使正文页码从 1 开始').toBe('0');
  expect(!!word.footers.default, 'Word 应关联正文页脚').toBe(true);
  for (const item of Object.values(word.footers)) {
    expect(compact(item.text) === footer, 'Word 正文页脚显示值').toBe(true);
    expect(item.fields, 'Word 应使用动态页码域，笔试总页数引用正文末页').toEqual(
      written ? ['PAGE', 'PAGEREF'] : ['PAGE'],
    );
  }
}
