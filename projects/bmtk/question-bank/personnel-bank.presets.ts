import { expect, type Page } from '@playwright/test';
import { businessResponse, responseFor } from '../support/api';
import { PersonnelBankPage } from './personnel-bank.page';

export const baseTypes = ['单选题', '多选题', '填空题', '判断题', '简答题', '组合题'];
interface Node { name: string; children: Node[] }
function named(name: string, children: Node[] = []): Node { return { name, children }; }
function leaves(...names: string[]) { return names.map(name => named(name)); }
function projectNames(nodes: Node[]): Node[] {
  return nodes.map(({ name, children }) => named(name, projectNames(children)));
}

// 使用验收后的“客观在前、主观在后”。父子关系、顺序和同名的“其他”都需保留。
const presets = [
  {
    name: '综合试题',
    extra: ['材料分析题', '阅读理解题', '材料总结题', '写作题'],
    catalog: [
      named('客观题（行测）', [
        ...leaves('政治理论', '常识判断', '选词填空', '言语理解与表达', '数字推理', '数量关系'),
        named('判断推理', leaves('图形推理', '类比推理', '定义判断', '逻辑判断', '综合判断推理')),
        ...leaves('资料分析', '其他'),
      ]),
      named('主观题（申论）', [
        ...leaves('归纳概括题', '提出对策题', '综合分析题'),
        named('贯彻执行（应用文）', leaves('倡议书', '通知', '汇报材料', '工作简报', '调研报告',
          '短评', '宣传稿', '公开信', '发言稿', '编者按')),
        named('文章写作题', leaves('议论文', '策论文')),
        named('其他'),
      ]),
    ],
  },
  {
    name: '专业试题',
    extra: ['论述题', '材料分析题', '案例分析题', '计算题', '写作题'],
    catalog: [
      named('客观题', leaves('基础知识', '实务应用', '其他')),
      named('主观题', leaves('案例与材料', '其他')),
    ],
  },
];

export async function verifyPresets(page: Page) {
  const bank = new PersonnelBankPage(page);
  for (const preset of presets) {
    await bank.checkSettings(preset.name, [...baseTypes, ...preset.extra], true);
    await bank.openFolder(preset.name);
    await page.getByRole('tab', { name: '题目', exact: true }).click();
    const [loaded] = await Promise.all([
      responseFor(page, 'GET', '/bankFolder/subject-catalog'),
      page.getByRole('link', { name: '知识点管理', exact: true }).click(),
    ]);
    const tree = await businessResponse<Node[]>(loaded);
    expect(tree).toHaveLength(1);
    expect(projectNames(tree[0].children), preset.name + '知识点层级和顺序').toEqual(preset.catalog);
    for (const node of preset.catalog) await expect(page.getByText(node.name, { exact: true })).toBeVisible();
  }
}
