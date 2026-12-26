import { test } from '../support/fixtures';
import { runPersonnelPaper } from '../flows/personnel-paper.flow';
import { checkOffice, officeEngine } from '../paper-make/personnel-office';

test('CASE-018.2 人才版通用 Word 模板下着重号从复核、组卷到正式 Word 和 PDF 保真', async ({ actors, bmtkConfig }, info) => {
  test.setTimeout(900_000);
  await runPersonnelPaper(actors, bmtkConfig, info, 'written', 'emphasis');
});

for (const [kind, label] of [['written', '笔试'], ['interview', '面试']] as const) {
  test('CASE-018.' + (kind === 'written' ? 3 : 4) + ' 人才版' + label + '原件经桌面办公软件分页与正式 PDF 比对',
    async ({ actors, bmtkConfig }, info) => {
      test.setTimeout(1_020_000);
      const engine = officeEngine();
      info.annotations.push({ type: 'office', description: engine });
      await checkOffice(engine);
      await runPersonnelPaper(actors, bmtkConfig, info, kind, engine);
    });
}
