import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { runPython } from '../../../packages/runtime/python';

export async function downloadTemplates(page: Page, dialog: Locator, info: TestInfo, python: string) {
  const word = info.outputPath('common.docx');
  const excel = info.outputPath('common.xlsx');
  for (const [format, path] of [['Word', word], ['Excel', excel]] as const) {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: new RegExp('下载 ' + format + ' 模板$') }).click(),
    ]);
    expect(await file.failure()).toBeNull();
    await file.saveAs(path);
  }
  // 对实际下载的文件检查结构，防止按钮仍指向原人才版逐题标签模板。
  await runPython(python, `
import sys, zipfile, openpyxl
from xml.etree import ElementTree
with zipfile.ZipFile(sys.argv[1]) as doc:
    body = ''.join(ElementTree.fromstring(doc.read('word/document.xml')).itertext())
    assert '单选题' in body and '答案' in body
    assert '试题标签' not in body and '溯源标签' not in body
book = openpyxl.load_workbook(sys.argv[2])
assert {'单选题', '多选题', '填空题', '判断题', '简答题', '组合题'} <= set(book.sheetnames)
for sheet in book:
    assert not {'试题标签', '溯源标签'} & {cell.value for cell in sheet[1]}
`, [word, excel]);
  return excel;
}

export async function fillTemplate(python: string, source: string, target: string, stem: string, mode: 'reserve' | 'composite' | 'short') {
  await runPython(python, `
import sys, openpyxl
source, target, stem, mode = sys.argv[1:]
book = openpyxl.load_workbook(source)
for sheet in book:
    if sheet.max_row > 1:
        sheet.delete_rows(2, sheet.max_row - 1)
def append(title, data):
    sheet = book[title]
    headers = [cell.value for cell in sheet[1]]
    assert data.keys() <= set(headers)
    sheet.append([data.get(key) for key in headers])
if mode == 'short':
    append('简答题', {'题干': stem, '答案': '示例答案', '难度': 0.5})
elif mode == 'reserve':
    append('单选题', {'题干': stem, '选项A': '春季', '选项B': '夏季', '选项C': '秋季', '选项D': '冬季',
           '正确答案': 'A', '难度': 0.5, '解析': '立春是春季的开始。'})
else:
    for i in range(1, 6):
        append('简答题', {'题干': f'{stem} 第{i}组有{i}个样本，增加1个后有几个？', '答案': str(i+1), '难度': 0.5})
    append('组合题', {'题目题干': stem + ' 甲组3人，乙组5人。', '难度': 0.5})
    for prompt, answer in [('合计几人？', '8'), ('相差几人？', '2')]:
        append('组合题', {'小题题型': '简答题', '小题题干': prompt, '正确答案': answer, '难度': 0.5})
book.save(target)
`, [source, target, stem, mode]);
}

export async function fillLimitTemplate(python: string, source: string, target: string, count: 2000 | 2001) {
  await runPython(python, `
import sys, openpyxl
source, target, count = sys.argv[1:]
book = openpyxl.load_workbook(source)
for sheet in book:
    if sheet.max_row > 1:
        sheet.delete_rows(2, sheet.max_row - 1)
sheet = book['简答题']
headers = [cell.value for cell in sheet[1]]
assert {'题干', '答案'} <= set(headers)
for i in range(1, int(count) + 1):
    data = {'题干': f'E2E边界样本{i}的序号是多少？', '答案': str(i), '难度': 0.5}
    sheet.append([data.get(header) for header in headers])
book.save(target)
`, [source, target, String(count)]);
}
