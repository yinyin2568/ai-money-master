import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adaptWorkBuddy } from '../workBuddyImport.js';

describe('Codex → WorkBuddy', () => {
  let root: string, source: string, target: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ai-app-import-'));
    source = path.join(root, '自定义 Codex');
    target = path.join(root, 'WorkBuddy');
    await mkdir(path.join(source, 'prompts'), { recursive: true });
    await mkdir(path.join(source, 'skills', 'review', 'resources'), { recursive: true });
    await writeFile(path.join(source, 'skills', 'review', 'SKILL.md'), '# Review');
    await writeFile(path.join(source, 'skills', 'review', 'resources', 'template.txt'), 'example');
    await writeFile(path.join(source, 'prompts', '周报.md'), '生成周报');
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('copies project agents and skills without inheriting user files or following references out of the project', async () => {
    const project = path.join(root, 'D盘项目');
    const codex = path.join(project, '.codex');
    const workspace = path.join(root, '目标项目');
    const dest = path.join(workspace, '.workbuddy');
    await mkdir(path.join(codex, 'agents'), { recursive: true });
    await mkdir(path.join(project, '.agents/skills/project-only'), { recursive: true });
    await writeFile(path.join(project, '.agents/skills/project-only/SKILL.md'), 'project skill');
    await symlink(path.join(source, 'skills'), path.join(codex, 'skills'), 'junction');
    await writeFile(path.join(project, 'AGENTS.md'), 'project rules');
    await writeFile(path.join(codex, 'agents/review.toml'), 'name="review"\ndeveloper_instructions="Review the project"\nsandbox_mode="read-only"');
    await writeFile(path.join(codex, 'agents/planner.md'), '---\nname: planner\ndescription: Project planner\n---\nPlan this project.');
    await writeFile(path.join(root, 'outside.toml'), 'developer_instructions="Outside instructions"');
    await writeFile(path.join(codex, 'config.toml'), '[agents.project_reviewer]\ndescription="Project reviewer"\nconfig_file="agents/review.toml"\n[agents.outside]\nconfig_file="../../outside.toml"\n[mcp_servers.project]\ncommand="node"');
    const preview = await adaptWorkBuddy(project, dest, undefined, path.join(source, 'skills'), true);
    const eligible = preview.items.filter(item => item.status === '待导入');
    expect(eligible.map(item => item.name).sort()).toEqual(['project-reviewer', 'planner', 'project', 'project-only', 'AGENTS.md'].sort());
    expect(preview.items.find(item => item.name === 'outside')?.status).toBe('已跳过');
    const ids = new Set(eligible.map(item => item.id));
    const result = await adaptWorkBuddy(project, dest, ids, path.join(source, 'skills'), true);
    expect(result.items.filter(item => item.status === '已导入')).toHaveLength(5);
    const agent = await readFile(path.join(workspace, '.codebuddy/agents/project-reviewer.md'), 'utf8');
    expect(agent).toContain('Review the project');
    expect(agent).toContain('Read, Glob, Grep');
    expect(await readdir(preview.agentDirectory!)).toHaveLength(2);
    expect((await adaptWorkBuddy(project, dest, ids, undefined, true)).items.every(item => item.status === '已跳过')).toBe(true);
  });

  it('previews without writes, merges compatible servers, and skips conflicts on retry', async () => {
    const config = [
      '[mcp_servers.local]', 'command = "node"', 'args = [', '  "server.js",', ']', 'enabled = false',
      '[mcp_servers.local.env]', 'TEST_TOKEN = "private-fixture"',
      '[mcp_servers.remote]', 'url = "https://example.test/mcp"', '[mcp_servers.remote.http_headers]', 'Test = "fixture"',
      '[mcp_servers.existing]', 'command = "different"',
      '[mcp_servers.restricted]', 'command = "tool"', 'enabled_tools = ["read"]'
    ].join('\n');
    await writeFile(path.join(source, 'config.toml'), config);
    await mkdir(target);
    const original = '{"other":true,"mcpServers":{"existing":{"command":"keep"}}}';
    const file = path.join(target, 'mcp.json');
    await writeFile(file, original);
    const preview = await adaptWorkBuddy(source, target);
    expect(JSON.stringify(preview)).not.toContain('private-fixture');
    expect(await readdir(target)).toEqual(['mcp.json']);
    const selected = new Set(preview.items.filter(i => i.status === '待导入').map(i => i.id));
    expect(selected.size).toBe(4);
    const result = await adaptWorkBuddy(source, target, selected);
    expect(result.items.filter(i => i.status === '已导入')).toHaveLength(4);
    expect(await readFile(path.join(target, 'skills/review/resources/template.txt'), 'utf8')).toBe('example');
    const prompt = (await readdir(path.join(target, 'skills'))).find(dir => dir.startsWith('codex-prompt'))!;
    expect(await readFile(path.join(target, 'skills', prompt, 'SKILL.md'), 'utf8')).toContain('生成周报');
    const doc = JSON.parse(await readFile(file, 'utf8'));
    expect(doc).toMatchObject({ other: true, mcpServers: {
      existing: { command: 'keep' }, remote: { type: 'streamableHttp', headers: { Test: 'fixture' } },
      local: { disabled: true, type: 'stdio', env: { TEST_TOKEN: 'private-fixture' }, args: ['server.js'] }
    } });
    expect(doc.mcpServers.restricted).toBeUndefined();
    const backup = (await readdir(target)).find(name => name.endsWith('.bak'))!;
    expect(await readFile(path.join(target, backup), 'utf8')).toBe(original);
    const retry = await adaptWorkBuddy(source, target, selected);
    expect(retry.items.every(i => i.status === '已跳过')).toBe(true);
    expect((await readdir(target)).filter(name => name.endsWith('.bak'))).toHaveLength(1);
  });

  it('preserves malformed target configuration while importing only selected items', async () => {
    await writeFile(path.join(source, 'config.toml'), '[mcp_servers.test]\ncommand = "test"');
    await mkdir(target);
    const file = path.join(target, 'mcp.json');
    await writeFile(file, 'invalid');
    const preview = await adaptWorkBuddy(source, target);
    const result = await adaptWorkBuddy(source, target, new Set(preview.items.filter(i => i.kind === 'Skills').map(i => i.id)));
    expect(result.items.find(i => i.kind === 'MCP')?.status).toBe('失败');
    expect(await readFile(file, 'utf8')).toBe('invalid');
    expect(await readdir(path.join(target, 'skills'))).toEqual(['review']);
  });
});
