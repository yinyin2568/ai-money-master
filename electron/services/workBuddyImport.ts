import { createHash, randomUUID } from 'node:crypto';
import { cp, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import type { AdaptItem, AdaptKind, AdaptReport } from '../../src/shared/aiApps.js';
import { adaptAgents } from './workBuddyAgents.js';

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const stringMap = (v: unknown) => record(v) && Object.values(v).every(value => typeof value === 'string');
async function exists(file: string) {
  try { await lstat(file); return true; }
  catch (e) { if (missing(e)) return false; throw e; }
}
async function entries(dir: string) {
  try { return await readdir(dir, { withFileTypes: true }); }
  catch (e) { if (missing(e)) return []; throw e; }
}
async function readOptional(file: string) {
  try { return await readFile(file, 'utf8'); }
  catch (e) { if (missing(e)) return null; throw e; }
}

function convertServer(server: unknown): Record<string, unknown> {
  if (!record(server)) throw new Error('服务格式无效');
  const remote = typeof server.url === 'string';
  const fields = remote ? ['url', 'type', 'http_headers'] : ['command', 'type', 'args', 'env'];
  const unsupported = Object.keys(server).filter(key => ![...fields, 'enabled'].includes(key));
  if (unsupported.length) throw new Error('需手动适配字段 ' + unsupported.join('、'));
  if ('enabled' in server && typeof server.enabled !== 'boolean') throw new Error('启用状态无效');
  const converted: Record<string, unknown> = { disabled: server.enabled === false };
  if (remote) {
    if (!/^https?:\/\//i.test(String(server.url))) throw new Error('服务地址格式无效');
    if (server.type && !['http', 'streamable_http', 'streamableHttp', 'sse'].includes(String(server.type))) throw new Error('传输类型需手动适配');
    converted.type = server.type === 'sse' ? 'sse' : 'streamableHttp';
    converted.url = server.url;
    if ('http_headers' in server) {
      if (!stringMap(server.http_headers)) throw new Error('请求头格式无效');
      converted.headers = server.http_headers;
    }
  } else {
    if (typeof server.command !== 'string' || !server.command.trim() || (server.type && server.type !== 'stdio')) throw new Error('启动命令或传输类型无效');
    converted.type = 'stdio';
    converted.command = server.command;
    if ('args' in server) {
      if (!Array.isArray(server.args) || !server.args.every(arg => typeof arg === 'string')) throw new Error('启动参数格式无效');
      converted.args = server.args;
    }
    if ('env' in server) {
      if (!stringMap(server.env)) throw new Error('环境变量格式无效');
      converted.env = server.env;
    }
  }
  return converted;
}

// Stage an entire skill so an interrupted copy never becomes an installed skill.
async function installSkill(destination: string, populate: (stage: string) => Promise<void>) {
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(path.join(parent, '.codex-import-'));
  try {
    await populate(stage);
    if (await exists(destination)) throw new Error('目标已存在');
    await rename(stage, destination);
  } finally { await rm(stage, { recursive: true, force: true }); }
}

export async function adaptWorkBuddy(source: string, target: string, selected?: Set<string>, sharedSkills?: string, projectMode = false): Promise<AdaptReport> {
  if (!(await exists(source))) throw new Error('找不到 Codex 主目录，请选择包含 config.toml、prompts 或 skills 的目录');
  const project = projectMode ? await realpath(source) : undefined;
  async function allowed(file: string) {
    if (!project) return exists(file);
    const inside = (candidate: string) => {
      const relative = path.relative(project, candidate);
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    };
    if (!inside(file)) return false;
    try { return inside(await realpath(file)); }
    catch (e) { if (missing(e)) return false; throw e; }
  }
  const configRoot = project && await allowed(path.join(project, '.codex')) ? path.join(project, '.codex') : project ?? source;
  const roots = [...new Set([configRoot, ...(project ? [project] : [])])];
  const items: AdaptItem[] = [];
  const agentDirectory = path.join(path.dirname(target), '.codebuddy', 'agents');
  const report = { source, target, project, items, agentDirectory };
  const skillRoot = path.join(target, 'skills');
  for (const dir of [target, skillRoot]) {
    if (await exists(dir) && !(await lstat(dir)).isDirectory()) throw new Error('WorkBuddy 目标目录无效或为链接：' + dir);
  }
  const reserved = new Set<string>();
  async function skill(kind: AdaptKind, name: string, id: string, folder: string, sourcePath: string, populate: (stage: string) => Promise<void>) {
    const dest = path.join(skillRoot, folder);
    const item: AdaptItem = { id, kind, name, sourcePath, status: '待导入', detail: path.join('skills', folder) };
    items.push(item);
    const key = process.platform === 'win32' ? folder.toLowerCase() : folder;
    if (reserved.has(key) || await exists(dest)) {
      item.status = '已跳过'; item.detail = '已有同名技能'; return;
    }
    reserved.add(key);
    if (selected?.has(id)) {
      try { await installSkill(dest, populate); item.status = '已导入'; }
      catch (error) { item.status = '失败'; item.detail = (error as Error).message; }
    }
  }
  const extraSkills = project ? path.join(project, '.agents', 'skills') : sharedSkills;
  for (const dir of new Set([...roots.map(root => path.join(root, 'skills')), ...(extraSkills ? [extraSkills] : [])])) {
    if (!await allowed(dir)) continue;
    for (const entry of await entries(dir)) {
      if (entry.name.startsWith('.') || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      const from = path.join(dir, entry.name);
      const manifest = path.join(from, 'SKILL.md');
      if (!await allowed(manifest) || !(await lstat(manifest)).isFile()) continue;
      await skill('Skills', entry.name, 'skill:' + from, entry.name, from, async stage => {
        await cp(await realpath(from), stage, { recursive: true, filter: async file => {
          if (path.basename(file) === '.git') return false;
          if ((await lstat(file)).isSymbolicLink()) throw new Error('技能内含符号链接，需手动适配');
          return true;
        } });
      });
    }
  }
  const prompts: string[] = [];
  for (const root of roots) {
    const dir = path.join(root, 'prompts');
    if (await allowed(dir)) for (const entry of await entries(dir)) {
      if (entry.isFile() && /\.md$/i.test(entry.name)) prompts.push(path.join(dir, entry.name));
    }
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
      if (await allowed(path.join(root, name))) prompts.push(path.join(root, name));
    }
  }
  for (const absolute of prompts) {
    const file = path.relative(project ?? source, absolute);
    const title = path.basename(file, path.extname(file));
    const stem = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-+|-+$/g, '');
    const hash = createHash('sha256').update(file).digest('hex').slice(0, 8);
    const folder = ['codex-prompt', stem, hash].filter(Boolean).join('-');
    await skill('提示词', file, 'prompt:' + file, folder, absolute, async stage => {
      const raw = await readFile(absolute, 'utf8');
      const description = JSON.stringify('需要复用 Codex 提示词「' + title + '」时使用。');
      await writeFile(path.join(stage, 'SKILL.md'), ['---', 'name: ' + folder, 'description: ' + description, '---', '', raw].join('\n'), 'utf8');
    });
  }

  const file = path.join(target, 'mcp.json');
  const configFile = path.join(configRoot, 'config.toml');
  const config = await allowed(configFile) ? await readOptional(configFile) : null;
  items.push(...await adaptAgents(configRoot, roots.map(root => path.join(root, 'agents')), config, agentDirectory, allowed, selected));
  try {
    if (config === null) return report;
    const servers = parse(config).mcp_servers;
    if (servers === undefined) return report;
    if (!record(servers)) throw new Error();
    if (await exists(file) && !(await lstat(file)).isFile()) throw new Error();
    const original = await readOptional(file);
    const document = original === null ? {} : JSON.parse(original.replace(/^\uFEFF/, ''));
    if (!record(document) || ('mcpServers' in document && !record(document.mcpServers))) throw new Error();
    const merged: Record<string, unknown> = Object.assign(Object.create(null), document.mcpServers);
    const pending: AdaptItem[] = [];
    for (const [name, server] of Object.entries(servers)) {
      const item: AdaptItem = { id: 'mcp:' + name, kind: 'MCP', name, sourcePath: configFile, status: '待导入', detail: 'mcp.json' };
      items.push(item);
      if (Object.hasOwn(merged, name)) { item.status = '已跳过'; item.detail = '已有同名服务'; continue; }
      try {
        const converted = convertServer(server);
        if (converted.disabled) item.detail += '（保持停用）';
        if (selected?.has(item.id)) { merged[name] = converted; pending.push(item); }
      } catch (e) { item.status = '已跳过'; item.detail = (e as Error).message; }
    }
    if (pending.length) {
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        await mkdir(target, { recursive: true });
        await writeFile(temporary, JSON.stringify({ ...document, mcpServers: merged }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        if (original === null) {
          await link(temporary, file);
        } else {
          await writeFile(file + '.' + randomUUID() + '.bak', original, { mode: 0o600, flag: 'wx' });
          if (await readOptional(file) !== original) throw new Error('WorkBuddy 配置已变化，请重新预览');
          await rename(temporary, file);
        }
        pending.forEach(item => { item.status = '已导入'; });
      } catch (e) { pending.forEach(item => { item.status = '失败'; item.detail = (e as Error).message; }); }
      finally { await rm(temporary, { force: true }); }
    }
  } catch {
    items.push({ id: 'mcp-error', kind: 'MCP', name: 'MCP 配置文件', status: '失败', detail: '请检查 Codex config.toml 和 WorkBuddy mcp.json 的格式与读取权限' });
  }
  return report;
}
