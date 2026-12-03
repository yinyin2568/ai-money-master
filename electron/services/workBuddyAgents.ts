import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { parse as toml } from 'smol-toml';
import { parse as yaml, stringify } from 'yaml';
import type { AdaptItem } from '../../src/shared/aiApps.js';

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
type AgentFile = { file: string; alias?: string; description?: string };

function renderAgent(raw: string, entry: AgentFile) {
  const markdown = /\.md$/i.test(entry.file);
  const front = markdown ? /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw) : null;
  const data = markdown ? (front ? yaml(front[1]) : {}) : toml(raw);
  if (!object(data)) throw new Error('Agent 配置格式无效');
  const instructions = markdown ? raw.slice(front?.[0].length ?? 0) : data.developer_instructions;
  if (typeof instructions !== 'string' || !instructions.trim()) throw new Error('缺少 Agent 指令正文');
  const label = entry.alias ?? data.name ?? path.parse(entry.file).name;
  if (typeof label !== 'string') throw new Error('Agent 名称无效');
  const name = label.toLowerCase().replace(/_/g, '-');
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) throw new Error('Agent 名称需为英文、数字或连字符');
  const description = entry.description || data.description || label;
  if (typeof description !== 'string') throw new Error('Agent 描述无效');
  const header: Record<string, unknown> = { name, description };
  const common = ['name', 'description', 'model'];
  const allowed = markdown ? [...common, 'tools', 'permissionMode', 'skills'] :
    [...common, 'developer_instructions', 'model_reasoning_effort', 'nickname_candidates', 'sandbox_mode'];
  const unsupported = Object.keys(data).filter(k => !allowed.includes(k));
  if (unsupported.length) throw new Error('需手动适配字段 ' + unsupported.join('、'));
  if (markdown) {
    for (const field of ['tools', 'permissionMode', 'skills']) if (field in data) header[field] = data[field];
  } else if ('sandbox_mode' in data) {
    if (data.sandbox_mode !== 'read-only') throw new Error('沙箱策略需手动适配');
    header.tools = 'Read, Glob, Grep';
  }
  const note = ('model' in data || 'model_reasoning_effort' in data) ? ' · 模型继承 WorkBuddy' : '';
  return { name, note, content: '---\n' + stringify(header) + '---\n\n' + instructions.trim() + '\n' };
}

export async function adaptAgents(configRoot: string, directories: string[], config: string | null, target: string,
  allowed: (file: string) => Promise<boolean>, selected?: Set<string>): Promise<AdaptItem[]> {
  const files: AgentFile[] = [];
  const items: AdaptItem[] = [];
  if (config) {
    try {
      const roles = toml(config).agents;
      if (object(roles)) for (const [alias, role] of Object.entries(roles)) {
        if (object(role) && typeof role.config_file === 'string') files.push({
          alias, file: path.resolve(configRoot, role.config_file), description: typeof role.description === 'string' ? role.description : undefined
        });
      }
    } catch { /* The MCP/configuration report also reports an invalid config.toml. */ }
  }
  for (const directory of directories) {
    if (!await allowed(directory)) continue;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!/\.(toml|md)$/i.test(entry.name) || (!entry.isFile() && !entry.isSymbolicLink())) continue;
      const file = path.join(directory, entry.name);
      if (!files.some(f => path.relative(f.file, file) === '')) files.push({ file });
    }
  }
  const names = new Set<string>();
  for (const entry of files) {
    const item: AdaptItem = { id: 'agent:' + JSON.stringify([entry.file, entry.alias]), kind: 'Agent', sourcePath: entry.file,
      name: entry.alias || path.parse(entry.file).name, status: '待导入', detail: '' };
    items.push(item);
    try {
      if (!await allowed(entry.file)) throw new Error('定义文件缺失或位于所选项目之外');
      if (!/\.(toml|md)$/i.test(entry.file)) throw new Error('仅支持 TOML 和 Markdown 定义');
      const agent = renderAgent((await readFile(entry.file, 'utf8')).replace(/^\uFEFF/, ''), entry);
      const file = path.join(target, agent.name + '.md');
      item.name = agent.name;
      item.detail = file + agent.note;
      for (const dir of [path.dirname(target), target]) {
        const info = await lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e; });
        if (info && !info.isDirectory()) throw new Error('目标目录无效或为链接');
      }
      if (names.has(agent.name) || await lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; })) throw new Error('已有同名 Agent');
      names.add(agent.name);
      if (!selected?.has(item.id)) continue;
      item.status = '失败';
      await mkdir(target, { recursive: true });
      const tmp = path.join(target, '.' + randomUUID() + '.tmp');
      try {
        await writeFile(tmp, agent.content, { flag: 'wx', mode: 0o600 });
        await link(tmp, file);
      } finally { await rm(tmp, { force: true }); }
      item.status = '已导入';
    } catch (error) {
      if (item.status !== '失败') item.status = '已跳过';
      item.detail = error instanceof Error && !/YAML|TOML|Parse/i.test(error.name) ? error.message : '定义格式无效';
    }
  }
  return items;
}
