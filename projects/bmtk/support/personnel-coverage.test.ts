import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

test('人才版原始 34 项都可追溯到业务用例，清单与对照表无漏项或孤立编号', async () => {
  const read = (file: string) => readFile(new URL('../../../docs/' + file + '.md', import.meta.url), 'utf8');
  const catalog = await read('业务用例清单');
  const mapping = await read('人才版34项覆盖对照');
  const cases = [...catalog.matchAll(/^\| \d+ \| CASE-(\d+\.\d+) \| .*journeys\/personnel-.*\.spec\.ts/gm)].map(m => m[1]);
  const rows = [...mapping.matchAll(/^\| (\d+) \| [^|]+ \| ([^|]+) \| [^|]+ \|$/gm)];
  expect(rows.map(m => Number(m[1]))).toEqual(Array.from({ length: 34 }, (_, index) => index + 1));
  expect(new Set(cases).size).toBe(cases.length);
  const used = rows.flatMap(row => row[2].split('、'));
  expect([...new Set(used)].sort()).toEqual(cases.sort());
});
