import { randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Actor } from './actors';
import { readApi } from './api';

// 版本按部署配置。登录后先核实，防止把人才版数据写进普通版组织。
export async function requirePersonnel(admin: Actor) {
  const capabilities = await readApi<{ examScene: string; aiReviewEnabled: boolean }>(admin.page.request, admin.token, '/system/capabilities');
  expect(capabilities.examScene, '人才版用例需要配置为 rencai 的测试环境').toBe('rencai');
  return capabilities;
}

// 查重按分词计算相似度。一长串数字字母只计作一个词，重复运行会误中旧样题。
export function sampleCode() {
  const code = randomBytes(12).toString('hex');
  return [...'甲乙丙丁戊己庚辛'].map((label, i) => label + code.slice(i * 3, i * 3 + 3)).join('');
}
