import { test, expect } from '@playwright/test';
import { loadNormalConfig } from './personnel-normal.config';

function normalFixture(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    BMTK_BASE_URL: 'https://personnel.example.test',
    BMTK_NORMAL_BASE_URL: 'https://normal.example.test',
    BMTK_NORMAL_ALLOW_WRITES: '1',
    BMTK_NORMAL_TENANT_NAME: '高校测试组织',
  };
  for (const key of ['ADMIN', 'LEADER', 'AUTHOR', 'QUESTION_REVIEWER', 'COMPOSER', 'PAPER_REVIEWER']) {
    env['BMTK_NORMAL_' + key + '_USERNAME'] = 'normal-fixture-' + key;
    env['BMTK_NORMAL_' + key + '_PASSWORD'] = 'unused-test-fixture';
  }
  return env;
}

test('高校对照仅从独立配置读取站点、组织和账号，无需人才版账号', () => {
  const normal = loadNormalConfig(normalFixture());
  expect(normal.baseURL).toBe('https://normal.example.test');
  expect(normal.tenantName).toBe('高校测试组织');
  expect(normal.accounts.admin.username).toBe('normal-fixture-ADMIN');
});

test('默认登录信息与写入开关不能补全缺失的高校配置', () => {
  for (const key of ['ALLOW_WRITES', 'TENANT_NAME', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'COMPOSER_PASSWORD']) {
    const env = normalFixture();
    env['BMTK_' + key] = env['BMTK_NORMAL_' + key];
    delete env['BMTK_NORMAL_' + key];
    expect(() => loadNormalConfig(env)).toThrow('BMTK_NORMAL_' + key);
  }
});

test('缺少对照地址或标准化后两个环境同源时拒绝高校写入', () => {
  const env = normalFixture();
  expect(() => loadNormalConfig({ ...env, BMTK_BASE_URL: undefined })).toThrow(/BMTK_BASE_URL/);
  expect(() => loadNormalConfig({ ...env, BMTK_BASE_URL: 'https://NORMAL.example.test:443/' })).toThrow(/必须与人才版/);
});
