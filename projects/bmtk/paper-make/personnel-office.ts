import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
type Engine = 'wps' | 'word' | 'libreoffice';

export function officeEngine(): Engine {
  const name = process.env.BMTK_OFFICE_ENGINE || (process.platform === 'win32' ? 'wps' : 'libreoffice');
  if (name === 'libreoffice') return name;
  if (name !== 'word' && name !== 'wps') throw new Error('BMTK_OFFICE_ENGINE 只支持 wps、word、libreoffice');
  if (process.platform !== 'win32') throw new Error('WPS 和 Word 自动分页需要 Windows COM 测试机');
  return name;
}

async function convert(engine: Engine, dir?: string) {
  const options = { windowsHide: true, timeout: 90_000, cwd: dir, maxBuffer: 512 * 1024 };
  if (engine === 'libreoffice') {
    const binary = process.env.BMTK_SOFFICE_BIN || (process.platform === 'darwin'
      ? '/Applications/LibreOffice.app/Contents/MacOS/soffice' : 'soffice');
    const args = dir ? ['-env:UserInstallation=' + pathToFileURL(join(dir, 'profile')).href,
      '--headless', '--convert-to', 'pdf', '--outdir', dir, join(dir, 'paper.docx')] : ['--version'];
    await execute(binary, args, options);
    return;
  }
  // 固定 COM 名和文件名。只打开本轮从系统下载的测试卷，禁用宏，只读且不写回原文件。
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$type = [Type]::GetTypeFromProgID('" + (engine === 'word' ? 'Word.Application' : 'KWPS.Application') + "')",
    "if (!$type) { throw 'Office COM not installed' }",
    ...(dir ? [
      '$app = [Activator]::CreateInstance($type)',
      'try {',
      '  $app.Visible = $false',
      '  $app.DisplayAlerts = 0',
      '  $app.AutomationSecurity = 3',
      "  $doc = $app.Documents.Open((Join-Path (Get-Location) 'paper.docx'), $false, $true, $false)",
      '  $doc.Repaginate()',
      "  $doc.ExportAsFixedFormat((Join-Path (Get-Location) 'paper.pdf'), 17)",
      '} finally { if ($doc) { $doc.Close(0) }; $app.Quit(0) }',
    ] : []),
  ].join('\n');
  await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options);
}

export async function checkOffice(engine: Engine) {
  try { await convert(engine); }
  catch { throw new Error('桌面分页引擎不可用，请检查 ' + engine + ' 安装及 BMTK_OFFICE_ENGINE 配置'); }
}

export async function renderOfficeDocx(engine: Engine, docx: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'bmtk-paper-'));
  try {
    await writeFile(join(dir, 'paper.docx'), docx, { mode: 0o600 });
    await convert(engine, dir);
    const pdf = await readFile(join(dir, 'paper.pdf'));
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error();
    return pdf;
  } catch {
    throw new Error(engine + ' 无法将原始 DOCX 排版为 PDF，请检查兼容性和运行环境');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
