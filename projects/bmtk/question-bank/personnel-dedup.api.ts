import { expect } from '@playwright/test';
import type { Actor } from '../support/actors';
import { parseJson, readApi, type Envelope } from '../support/api';

export interface Tag { id: string; name: string }
export type Usage = 'UNUSED' | 'USED_HISTORY';
export type ImportMode = 'template' | 'whole_paper';
export interface Destination {
  folderId: string; bankId: string; paperName: string; paperYear: number;
  usageType: Usage; importMode: ImportMode;
}

interface Match {
  index: number; questionLabel: string; sourceType: string; sourceId: string;
  sourceName: string; usageYear: number | null; sourceTags: string[];
  category: string; similarity: number;
}
export interface Check {
  scope: 'GLOBAL_ALL_QUESTIONS' | 'SUBJECT_ALL_QUESTIONS';
  threshold: number; blockedCount: number; skippedSourceQuestionCount: number;
  blockedIndexes: number[]; passIndexes: number[]; matches: Match[];
  exactPaperSources: { paperId: string; paperName: string }[];
}
interface ReserveResult {
  importedCount: number; importedQuestionIds: string[]; blockedCount: number; dedup: Check;
}
export interface SubjectPage {
  total: number;
  totalCount: number;
  records: {
    id: string; question: string; sourceTags: Tag[];
    historySource?: { paperId: string; paperName: string; paperYear: number };
  }[];
}

async function post<T>(admin: Actor, path: string, data: object, expected = 'E200') {
  const response = await admin.page.request.post(`/api/qrepo/${path}`, {
    headers: { Authorization: admin.token }, data, timeout: 180_000,
  });
  expect(response.ok(), `${path} HTTP ${response.status()}`).toBe(true);
  const body = parseJson<Envelope<T>>(await response.text());
  expect(body.code, `${path} ${body.message ?? ''}`).toBe(expected);
  return body;
}

export async function createPersonnelTag(admin: Actor, name: string): Promise<Tag> {
  expect(name).toMatch(/^E2E/);
  const { data } = await post<Tag>(admin, 'personnel/tags', { name });
  expect(data).toMatchObject({ id: expect.stringMatching(/^\d+$/), name });
  return { id: data.id, name: data.name };
}

export function subjectQuestions(admin: Actor, folderId: string) {
  // 服务端省略状态时只返回可用题，检查整单拦截要同时排除不可用的历史题。
  const query = new URLSearchParams({ folderId, pageNo: '1', pageSize: '10', availabilityStatus: '' });
  return readApi<SubjectPage>(admin.page.request, admin.token, `/qrepo/bankFolder/subject-questions?${query}`);
}

// 从复核页提交的结构化试题开始，查重使用与正式保存相同的题目树。标签只按整卷传入。
export function buildImport(target: Destination, stems: string[], sourceTags: string[] = []) {
  const { bankId, folderId, paperName, paperYear, usageType, importMode } = target;
  const questions = stems.map(question => ({ questionType: 5, question, answer: '示例答案', lineType: 3 }));
  const paper = {
    folderId, paperName, paperYear, usageType, importMode, sourceTags,
    questionTotal: stems.length, paperScore: stems.length,
    qrPaperStemDTOList: [{ stemsNo: 1, questionType: 5, questionScore: stems.length }],
    qrPaperQuestionDTOList: questions.map((row, i) => ({
      questionNo: i + 1, questionStemNo: 1, questionScore: 1, questionContent: JSON.stringify(row),
    })),
  };
  return {
    paper,
    reserve: { bankId, folderId, importMode, usageType, questions, sourceTags },
  };
}

export async function previewImport(admin: Actor, target: Destination, stems: string[]) {
  const { data } = await post<Check>(admin, 'paper/import-text-check', buildImport(target, stems).paper);
  return data;
}

export async function checkImport(admin: Actor, target: Destination, stems: string[], blocked: number[]) {
  const data = await previewImport(admin, target, stems);
  expect(data).toMatchObject({
    scope: 'GLOBAL_ALL_QUESTIONS', engine: 'LOCAL_TEXT_ONLY', questionCount: stems.length,
    blockedCount: blocked.length, passCount: stems.length - blocked.length, blockedIndexes: blocked,
    passIndexes: stems.map((_, i) => i).filter(i => !blocked.includes(i)), skippedQuestionLabels: [],
    exactQuestionCount: blocked.length, approxQuestionCount: 0,
  });
  if (!blocked.length) expect(data.matches).toEqual([]);
  return data;
}

const reservePath = 'personnel/import/questions';

export async function savePersonnelSingleChoice(
  admin: Actor, bankId: string, folderId: string, question: string, tags: string[] = [],
): Promise<string> {
  const subQuestions = ['甲', '乙', '丙', '丁'].map((option, i) => ({
    question: option, lineType: 2, answer: String(i === 0),
  }));
  const { data } = await post<ReserveResult>(admin, reservePath, {
    folderId, bankId, importMode: 'template', usageType: 'UNUSED', sourceTags: tags,
    questions: [{ questionType: 1, question, subQuestions }],
  });
  expect(data).toMatchObject({ importedCount: 1, blockedCount: 0, importedQuestionIds: [expect.stringMatching(/^\d+$/)] });
  return data.importedQuestionIds[0];
}

export async function saveImport(admin: Actor, target: Destination, stems: string[], tags: string[] = []) {
  const { paper, reserve } = buildImport(target, stems, tags);
  if (target.usageType === 'USED_HISTORY') {
    const { data } = await post<{ paperId: string }>(admin, 'paper', paper);
    expect(data.paperId).toMatch(/^\d+$/);
    return [data.paperId];
  }
  const { data } = await post<ReserveResult>(admin, reservePath, reserve);
  expect(data).toMatchObject({ importedCount: stems.length, blockedCount: 0 });
  expect(data.importedQuestionIds).toHaveLength(stems.length);
  for (const id of data.importedQuestionIds) expect(id).toMatch(/^\d+$/);
  return data.importedQuestionIds;
}

// 即使客户端绕过预检直接提交，服务端也应拒绝整单。两个保存入口的业务响应约定不同。
export async function assertRejectedSave(admin: Actor, target: Destination, stems: string[], blocked: number[]) {
  const { paper, reserve } = buildImport(target, stems);
  const reason = '发现重复试题，请返回修改后重新查重';
  if (target.usageType === 'USED_HISTORY') {
    const result = await post(admin, 'paper', paper, 'E400');
    expect(result.message).toContain(reason);
  } else {
    const { data } = await post<ReserveResult>(admin, reservePath, reserve);
    expect(data).toMatchObject({
      importedCount: 0, importedQuestionIds: [], blockedReason: reason,
      blockedCount: blocked.length, dedup: { blockedIndexes: blocked },
    });
  }
}

export async function assertBlocked(admin: Actor, target: Destination, stems: string[], blocked: number[]) {
  await assertRejectedSave(admin, target, stems, blocked);
  expect(await subjectQuestions(admin, target.folderId)).toMatchObject({ total: 0, totalCount: 0, records: [] });
}
