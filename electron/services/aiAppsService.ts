import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DesktopAiApp } from '../../src/shared/aiApps.js';
import { atomicJson, resolveDataDirectory } from './storageService.js';

const execute = promisify(execFile);
const knownApps: [RegExp, string][] = [
  [/^codex(?: desktop)?$/i, 'Codex'], [/^workbuddy$/i, 'WorkBuddy'],
  [/^(?:cockpit|cockpik)(?:[ -]tools)?$/i, 'Cockpit Tools']
];
const registryPath = () => path.join(resolveDataDirectory(), 'state', 'ai-apps.json');
type ShortcutReader = (file: string) => { target: string };

export async function listAiApps(): Promise<DesktopAiApp[]> {
  try { return JSON.parse(await readFile(registryPath(), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function identify(file: string) {
  const stem = path.basename(file, path.extname(file));
  return knownApps.find(([pattern]) => pattern.test(stem))?.[1];
}

export async function describeApp(file: string, readShortcut: ShortcutReader, manual = false): Promise<DesktopAiApp> {
  const ext = path.extname(file).toLowerCase();
  if (!['.exe', '.lnk', '.app'].includes(ext)) throw new Error('请选择应用程序或 Windows 快捷方式');
  const target = ext === '.lnk' ? readShortcut(file).target : file;
  if (!path.isAbsolute(target) || !/\.(exe|app)$/i.test(target)) throw new Error('快捷方式缺少可用的应用程序目标');
  const info = await stat(target);
  if (/\.app$/i.test(target) ? !info.isDirectory() : !info.isFile()) throw new Error('应用程序路径无效');
  return {
    id: process.platform === 'win32' ? target.toLowerCase() : target,
    name: identify(file) ?? identify(target) ?? path.basename(file, ext),
    installPath: target, launchPath: file,
    source: manual ? '手动添加' : ext === '.lnk' ? '快捷方式' : '应用程序'
  };
}

export async function saveManualApp(file: string, readShortcut: ShortcutReader) {
  const app = await describeApp(file, readShortcut, true);
  const apps = await listAiApps();
  const updated = [...apps.filter(item => item.id !== app.id), app];
  await atomicJson(registryPath(), updated);
  return updated;
}

// Store installations can have no .lnk and their executable changes on update.
async function findPackagedCodex(): Promise<DesktopAiApp[]> {
  const script = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $p=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1; if ($p) { $a=(Get-AppxPackageManifest -Package $p.PackageFullName).Package.Applications.Application | Select-Object -First 1; @{id=($p.PackageFamilyName+'!'+$a.Id);exe=(Join-Path $p.InstallLocation $a.Executable)} | ConvertTo-Json -Compress }`;
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
  if (!stdout.trim()) return [];
  const { id, exe } = JSON.parse(stdout);
  return [{ id, name: 'Codex', installPath: path.normalize(exe), launchPath: 'shell:AppsFolder\\' + id, source: 'Windows 应用包' }];
}

export async function scanAiApps(desktop: string, readShortcut: ShortcutReader) {
  const found = new Map<string, DesktopAiApp>();
  const windows = process.platform === 'win32';
  const roots = windows
    ? [desktop, path.join(process.env.PUBLIC ?? 'C:/Users/Public', 'Desktop'),
      ...[process.env.APPDATA, process.env.ProgramData].filter((dir): dir is string => Boolean(dir))
        .map(dir => path.join(dir, 'Microsoft/Windows/Start Menu/Programs'))]
    : ['/Applications', path.join(os.homedir(), 'Applications')];
  async function visit(dir: string, recurse: boolean) {
    const entries = await readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM') return [];
      throw err;
    });
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (windows && recurse && entry.isDirectory()) { await visit(file, true); continue; }
      if (!identify(entry.name) || !/\.(lnk|exe|app)$/i.test(entry.name)) continue;
      try {
        const app = await describeApp(file, readShortcut);
        found.set(app.id, app);
      } catch { /* Removed programs can leave broken shortcuts. */ }
    }
  }
  for (const [i, dir] of roots.entries()) await visit(dir, windows && i >= 2);
  const previous = await listAiApps();
  let warning: string | undefined;
  if (windows) {
    try { for (const app of await findPackagedCodex()) found.set(app.id, app); }
    catch {
      warning = 'Windows 应用包查询失败，已保留上次的应用包记录';
      for (const app of previous) if (app.source === 'Windows 应用包') found.set(app.id, app);
    }
  }
  for (const app of previous) if (app.source === '手动添加') found.set(app.id, app);
  const apps = Array.from(found.values()).sort((a, b) => a.name.localeCompare(b.name));
  await atomicJson(registryPath(), apps);
  return { apps, warning };
}
