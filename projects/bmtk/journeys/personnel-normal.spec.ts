import { test } from '@playwright/test';
import { Actors } from '../support/actors';
import { loadNormalConfig } from '../flows/personnel-normal.config';
import { runNormalComparison } from '../flows/personnel-normal.flow';

test('CASE-018.1 高校版学科与项目题库入口、模板导入及同学科跨库拦截、跨学科放行', {
  annotation: [
    { type: 'source-case', description: '第 34 项，高校版题库入口与导入查重范围对照' },
    { type: 'environment', description: 'normal' },
  ],
}, async ({ browser }) => {
  test.setTimeout(1_200_000);
  const config = loadNormalConfig();
  const actors = new Actors(browser, config);
  try {
    await runNormalComparison(actors, config.baseURL);
  } finally {
    await actors.close();
  }
});
