import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import semver from 'semver';
import type { LocalCliTool } from '../../src/shared/types.js';

interface ReleaseSource {
  url: string;
  officialUrl: string;
  version: (data: any) => string | undefined;
  npmPackage?: string;
}

function npmSource(npmPackage: string, officialUrl: string): ReleaseSource {
  return { npmPackage, officialUrl, url: `https://registry.npmjs.org/${npmPackage}/latest`, version: data => data.version };
}

function githubSource(repo: string): ReleaseSource {
  return { officialUrl: `https://github.com/${repo}/releases/latest`, url: `https://api.github.com/repos/${repo}/releases/latest`, version: data => data.tag_name };
}

function newestStable(values: string[]) {
  return semver.rsort(values.filter(value => semver.valid(value) && !semver.prerelease(value)))[0];
}

const npm = npmSource('npm', 'https://docs.npmjs.com/downloading-and-installing-node-js-and-npm');
const uv = githubSource('astral-sh/uv');
const sources: Record<string, ReleaseSource> = {
  codex: npmSource('@openai/codex', 'https://developers.openai.com/codex/cli/'),
  claude: npmSource('@anthropic-ai/claude-code', 'https://code.claude.com/docs/en/setup'),
  gemini: npmSource('@google/gemini-cli', 'https://github.com/google-gemini/gemini-cli'),
  openclaw: npmSource('openclaw', 'https://docs.openclaw.ai/install/updating'),
  node: { url: 'https://nodejs.org/dist/index.json', officialUrl: 'https://nodejs.org/en/download', version: data => newestStable(data.map((row: { version: string }) => row.version)) },
  npm, npx: npm, uv, uvx: uv,
  python: {
    url: 'https://www.python.org/api/v2/downloads/release/?is_published=true&pre_release=false',
    officialUrl: 'https://www.python.org/downloads/',
    version: data => newestStable(data.map((row: { name: string }) => /^Python (\d+\.\d+\.\d+)$/.exec(row.name)?.[1]).filter(Boolean))
  },
  git: process.platform === 'win32' ? githubSource('git-for-windows/git') : {
    url: 'https://api.github.com/repos/git/git/tags?per_page=100', officialUrl: 'https://git-scm.com/install/',
    version: data => newestStable(data.map((row: { name: string }) => row.name))
  },
  gh: githubSource('cli/cli'),
  rtk: githubSource('rtk-ai/rtk')
};

export function parseCliVersion(text: string) {
  const match = text.match(/(?:^|\s)v?(\d+\.\d+\.\d+)(?:\.windows\.(\d+)|(-[\w.-]+))?(?=$|[\s+(])/);
  if (!match) return;
  const version = match[1] + (match[3] ?? '');
  if (semver.valid(version)) return { version, revision: Number(match[2] ?? 0) };
}

// A second installation of the same package may be shadowed on PATH.
async function ownsGlobalBin(tool: LocalCliTool, npmPackage: string, prefix: string) {
  if (!tool.executablePath || !path.isAbsolute(prefix)) return false;
  const windows = process.platform === 'win32';
  const root = path.join(prefix, windows ? '' : 'lib', 'node_modules', npmPackage);
  try {
    const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[tool.command];
    if (manifest.name !== npmPackage || !bin || manifest.version !== parseCliVersion(tool.version ?? '')?.version) return false;
    if (!windows) return await realpath(tool.executablePath) === await realpath(path.resolve(root, bin));
    if (path.relative(prefix, tool.executablePath).toLowerCase() !== tool.command + '.cmd') return false;
    const shim = (await readFile(tool.executablePath, 'utf8')).replaceAll('/', '\\').toLowerCase();
    const relativeBin = path.relative(prefix, path.resolve(root, bin)).toLowerCase();
    return shim.includes('%dp0%\\' + relativeBin) || shim.includes('%~dp0' + relativeBin);
  } catch { return false; }
}

export function createCliVersionCheck(getPrefix: () => Promise<string>) {
  const releases = new Map<string, Promise<string>>();
  let prefix: Promise<string> | undefined;
  async function latest(source: ReleaseSource) {
    const response = await fetch(source.url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'ai-money-master' } });
    if (!response.ok) throw new Error(`版本源返回 HTTP ${response.status}`);
    const raw = source.version(await response.json());
    if (typeof raw !== 'string' || !(semver.valid(raw) || /^v?\d+\.\d+\.\d+\.windows\.\d+$/.test(raw))) throw new Error('版本源未返回可识别的版本');
    return raw.replace(/^v/, '');
  }
  return async function check(tool: LocalCliTool): Promise<LocalCliTool> {
    if (!tool.installed) return tool;
    const source = sources[tool.id];
    const { officialUrl } = source;
    try {
      if (!releases.has(source.url)) releases.set(source.url, latest(source));
      const target = await releases.get(source.url)!;
      const current = parseCliVersion(tool.version ?? '');
      if (!current) return { ...tool, update: { officialUrl, latest: target, status: 'unknown', message: '无法识别本机版本' } };
      const remote = parseCliVersion(target)!;
      const diff = semver.compare(remote.version, current.version) || remote.revision - current.revision;
      const status = diff > 0 ? 'available' : diff < 0 ? 'ahead' : 'current';
      let npmPackage: string | undefined;
      if (status === 'available' && source.npmPackage) {
        prefix ??= getPrefix().catch(() => '');
        if (await ownsGlobalBin(tool, source.npmPackage, await prefix)) npmPackage = source.npmPackage;
      }
      return { ...tool, update: { officialUrl, latest: target, status, npmPackage } };
    } catch (error) {
      return { ...tool, update: { officialUrl, status: 'unknown', message: error instanceof Error ? error.message : '查询失败' } };
    }
  };
}
