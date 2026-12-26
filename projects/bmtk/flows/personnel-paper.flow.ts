import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect, test, type TestInfo } from '@playwright/test';
import type { Actors } from '../support/actors';
import { businessResponse, parseJson, readApi, responseFor } from '../support/api';
import type { BmtkConfig } from '../support/config';
import { requirePersonnel, sampleCode } from '../support/personnel';
import { TaskPage } from '../support/task.page';
import { PersonnelBankPage } from '../question-bank/personnel-bank.page';
import { createPersonnelTag, saveImport, savePersonnelSingleChoice } from '../question-bank/personnel-dedup.api';
import { ProjectPage } from '../project-management/project.page';
import { ActivitiesPage } from '../project-management/activities.page';
import { ComposePage } from '../compose/compose.page';
import { PersonnelPaperPage } from '../compose/personnel-paper.page';
import { assertPersonnelPaper, type PersonnelPaper } from '../compose/personnel-paper.assertions';
import { PaperReviewPage } from '../paper-review/paper-review.page';
import { PaperMakePage } from '../paper-make/paper-make.page';
import { renderOfficeDocx, type officeEngine } from '../paper-make/personnel-office';
import { importDottedQuestion } from './personnel-emphasis.flow';
import { assertPersonnelOutput } from '../paper-make/personnel-output.assertions';

interface Preset { id: string; name: string; style: { personnelLayout: object } }

export async function runPersonnelPaper(
  actors: Actors, config: BmtkConfig, info: TestInfo, kind: PersonnelPaper['kind'],
  extra?: 'emphasis' | ReturnType<typeof officeEngine>,
) {
  const admin = await actors.get('admin');
  await requirePersonnel(admin);
  const written = kind === 'written';
  const label = written ? '笔试' : '面试';
  const styleName = written ? '笔试试卷标准样式' : '面试题本样式';
  const runId = randomUUID().slice(0, 8);
  const projectName = 'E2E-' + label + '项目-' + runId;
  const paperName = 'E2E-' + label + '题卷-' + runId;
  const folderName = 'E2E模块' + runId;
  const bankName = 'E2E专项' + runId;
  const leader = await actors.get('leader');
  const composer = await actors.get('composer');
  const reviewer = await actors.get('paperReviewer');
  const project = new ProjectPage(leader.page);
  const activities = new ActivitiesPage(leader.page);
  const { paper, tag, emptyTag, bankId, preset, alternate } = await test.step('准备两个独立题干、标签对照与本轮专用组卷项目', async () => {
    const bank = new PersonnelBankPage(admin.page);
    const folderId = await bank.createFolder(folderName);
    const bankId = await bank.createBank(folderName, bankName);
    const list = await readApi<Preset[]>(admin.page.request, admin.token, '/qrepo/paperStyle/list');
    const matches = list.filter(item => item.name === styleName);
    expect(matches, '应保留唯一的人才版预置样式 ' + styleName).toHaveLength(1);
    const preset = matches[0];
    expect(preset.id).toMatch(/^\d+$/);
    expect(preset.style.personnelLayout).toMatchObject({
      coverPageEnabled: true, questionNumberStyle: written ? 'arabic' : 'chinese-ordinal',
      pageNumberFormat: written ? 'prefix-page-of-total' : 'plain-number',
    });
    const tag = await createPersonnelTag(admin, 'E2E组卷' + runId);
    const emptyTag = await createPersonnelTag(admin, 'E2E空筛' + runId);
    const questions = ['资料编号' + sampleCode(), '样本序列' + sampleCode()] as const;
    const first = extra === 'emphasis'
      ? await importDottedQuestion(admin.page, info, config.pdfPython, 'E2E加点' + runId, questions[0], bankId, tag.name)
      : await savePersonnelSingleChoice(admin, bankId, folderId, questions[0], [tag.name]);
    const second = written
      ? (await saveImport(admin, {
          bankId, folderId, paperName, paperYear: 2026, usageType: 'UNUSED', importMode: 'template',
        }, [questions[1]]))[0]
      : await savePersonnelSingleChoice(admin, bankId, folderId, questions[1]);
    expect(first).not.toBe(second);
    const paper: PersonnelPaper = {
      kind, paperName, emphasized: extra === 'emphasis' ? '蓦然' : undefined, ids: [first, second], questions, style: { id: preset.id, name: styleName },
      coverMainTitle: '本场' + label + '测验' + runId, coverSubTitle: label + '副标题' + runId,
      coverExamDate: '2026年6月18日', coverNoticeBody: '本场共两题\n限时十分钟' + runId,
      bodyTopNotice: '请按顺序作答' + runId, endBannerText: '本次考核结束' + runId,
      footerPrefix: written ? '《笔试' + runId + '》' : '',
    };
    const created = await new ProjectPage(admin.page).create({ name: projectName, leader: leader.name, activity: '只制卷', bankName });
    expect(created.bankId).toBe(bankId);
    await project.enterProject(projectName);
    await activities.createComposeTask({ name: paperName, composer: composer.name, total: written ? 10 : 5 });
    const alternate = list.filter(item => item.name === '面试题本样式');
    return { paper, tag, emptyTag, bankId, preset, alternate };
  });

  const compose = new ComposePage(composer.page);
  const editor = new PersonnelPaperPage(composer.page);
  await test.step('按标签命中原题并排除对照，清除筛选后加入第二题，设置部分和分值', async () => {
    await new TaskPage(composer.page).openNodeTask(projectName, /去组卷/);
    await compose.setTitle(paperName);
    await editor.selectByTag(paper, bankId, tag, emptyTag);
    await compose.setChildScores(written ? [2.5, 7.5] : [2, 3]);
    await compose.expectTotal(2, written ? 10 : 5);
    await editor.addParts(written);
  });
  await test.step('未暂存时分别从样式下拉和卷面信息旁预览，返回仍保留编辑内容', () => editor.previewUnsaved(paper));

  const paperId = await test.step('暂存、重新进入和正式提交均保持卷面、原题、分值和分卷名称', async () => {
    const [draft, saved] = await Promise.all([
      responseFor(composer.page, 'POST', '/paper-compose/save-draft'), compose.saveDraft(),
    ]);
    assertPersonnelPaper(parseJson(draft.request().postData()!), paper, 'draftRequest');
    const id = saved.paperId;
    assertPersonnelPaper(await businessResponse(draft), paper, 'persisted', id);
    assertPersonnelPaper(await compose.reopen(projectName, id), paper, 'persisted', id);
    await expect(composer.page.getByRole('button', { name: '卷面信息（已填写）' })).toBeVisible();
    await compose.expectTotal(2, written ? 10 : 5);
    await editor.expectParts(written);
    await editor.checkCover(paper);
    const [submitted] = await Promise.all([
      responseFor(composer.page, 'POST', '/paper-compose/save'), compose.submit(id),
    ]);
    assertPersonnelPaper(parseJson(submitted.request().postData()!), paper, 'persisted', id);
    assertPersonnelPaper(await businessResponse(submitted), paper, 'persisted', id);
    return id;
  });

  await test.step('审卷人核对原卷并通过，制卷自动关联且仍能打开关联样式和预览试卷', async () => {
    await project.enterProject(projectName);
    await activities.openPaperReview(reviewer.name);
    await new TaskPage(reviewer.page).openNodeTask(projectName, /去审卷/);
    const review = new PaperReviewPage(reviewer.page);
    assertPersonnelPaper(await review.readPaper(reviewer.token, paperId), paper, 'persisted', paperId);
    await review.approveAndSubmit(reviewer.token, paperId);
    await project.enterProject(projectName);
    await activities.finishPaperReview();
    await new PersonnelPaperPage(leader.page).checkInheritedStyle(paper, paperId);
  });
  if (written && !extra) {
    await test.step('制卷节点改绑面试样式，刷新核对后改回笔试并再次预览', async () => {
      expect(alternate).toHaveLength(1);
      const make = new PaperMakePage(leader.page);
      const preview = new PersonnelPaperPage(leader.page);
      for (const [before, after] of [[preset, alternate[0]], [alternate[0], preset]]) {
        const linked = await make.associateStyle(after, paperId, before.name);
        expect(linked.projectId).toBe(new URL(leader.page.url()).searchParams.get('projectId'));
        await leader.page.reload({ waitUntil: 'domcontentloaded' });
        await preview.checkInheritedStyle({ ...paper, style: after }, paperId);
      }
    });
  }
  await test.step('结束本轮项目，下载正式试卷并核对封面、卷首尾、题号和页码', async () => {
    const make = new PaperMakePage(leader.page);
    await make.finishProject(projectName);
    const pdf = await make.downloadPaper(paperId, 'PDF');
    await info.attach(label + '.pdf', { body: pdf, contentType: 'application/pdf' });
    const docx = await make.downloadPaper(paperId, 'DOCX');
    await info.attach(label + '.docx', { body: docx, contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const desktop = extra && extra !== 'emphasis' ? await renderOfficeDocx(extra, docx) : undefined;
    if (desktop) await info.attach(label + '-' + extra + '.pdf', { body: desktop, contentType: 'application/pdf' });
    await assertPersonnelOutput(config.pdfPython, pdf, docx, paper, desktop);
    const after = await readApi<Preset[]>(admin.page.request, admin.token, '/qrepo/paperStyle/list');
    expect(isDeepStrictEqual(after.find(item => item.id === preset.id), preset), '本场卷面不得污染公共样式').toBe(true);
  });
}
