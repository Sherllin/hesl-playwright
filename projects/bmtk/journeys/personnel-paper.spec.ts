import { randomUUID } from 'node:crypto';
import { test } from '../support/fixtures';
import { requirePersonnel } from '../support/personnel';
import { checkPersonnelStyle } from '../paper-make/personnel-style.page';
import { runPersonnelPaper } from '../flows/personnel-paper.flow';

test('CASE-017.1 人才版新建试卷样式，独立封面、字体字号、预览返回与保存', async ({ actors }) => {
  test.setTimeout(240_000);
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  await checkPersonnelStyle(admin, 'E2E-人才样式-' + randomUUID().slice(0, 8));
});

for (const [kind, label] of [['written', '笔试'], ['interview', '面试']] as const) {
  test('CASE-017.' + (kind === 'written' ? 2 : 3) + ' 人才版' + label +
    '按标签组卷、未保存预览、审卷、制卷继承' + (kind === 'written' ? '与改绑' : '') + '及正式下载 Word 和 PDF',
    async ({ actors, bmtkConfig }, info) => {
      test.setTimeout(900_000);
      await runPersonnelPaper(actors, bmtkConfig, info, kind);
    });
}
