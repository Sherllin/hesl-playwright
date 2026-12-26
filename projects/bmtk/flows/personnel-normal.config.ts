import { loadBmtkConfig } from '../support/config';

// 高校版有独立的授权开关、组织和账号池。默认环境仅用于比对地址，绝不参与账号补全。
export function loadNormalConfig(env: NodeJS.ProcessEnv = process.env) {
  const normal: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('BMTK_NORMAL_')) normal[key.replace(/^BMTK_NORMAL_/, 'BMTK_')] = value;
  }
  let config;
  try {
    config = loadBmtkConfig(normal);
  } catch (error) {
    if (error instanceof Error) throw new Error(error.message.replaceAll('BMTK_', 'BMTK_NORMAL_'));
    throw error;
  }
  if (!env.BMTK_BASE_URL?.trim()) throw new Error('高校对照需提供 BMTK_BASE_URL 以核对两个环境的站点地址');
  if (config.baseURL === new URL(env.BMTK_BASE_URL).origin) {
    throw new Error('高校版 BMTK_NORMAL_BASE_URL 必须与人才版 BMTK_BASE_URL 不同');
  }
  return config;
}
