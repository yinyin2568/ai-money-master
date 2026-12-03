import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createLocalToolsService } from '../localToolsService.js';
import { createCliVersionCheck } from '../cliVersions.js';
import type { LocalCliTool } from '../../../src/shared/types.js';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function tool(id: string, version: string): LocalCliTool {
  return { id, command: id, name: id, version, installed: true, configFiles: [] };
}

it('checks shared releases once and keeps failures distinct from current or newer versions', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ tag_name: 'v0.10.0' }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetch);
  const check = createCliVersionCheck(async () => '');
  const results = await Promise.all([
    check(tool('uv', 'uv 0.9.9')), check(tool('uvx', 'uvx 0.10.0')), check(tool('uv', 'uv 0.11.0')),
    check(tool('uv', '版本读取失败')), check(tool('gh', 'gh version 1.2.3'))
  ]);
  expect(results.map(row => row.update?.status)).toEqual(['available', 'current', 'ahead', 'unknown', 'unknown']);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('only installs the approved version into the verified global CLI after confirmation', async () => {
  const prefix = await mkdtemp(path.join(os.tmpdir(), 'cli update '));
  const windows = process.platform === 'win32';
  const bin = windows ? prefix : path.join(prefix, 'bin');
  const pkg = path.join(prefix, windows ? '' : 'lib', 'node_modules', 'openclaw');
  const manifest = path.join(pkg, 'package.json');
  const entry = path.join(pkg, 'cli.cjs');
  const npmMock = path.join(prefix, 'fake-npm.cjs');
  const target = path.join(bin, windows ? 'openclaw.cmd' : 'openclaw');
  const argsLog = path.join(prefix, 'args.json');
  try {
    await mkdir(bin, { recursive: true });
    await mkdir(pkg, { recursive: true });
    await writeFile(manifest, JSON.stringify({ name: 'openclaw', version: '1.0.0', bin: { openclaw: 'cli.cjs' } }));
    await writeFile(entry, `#!${process.execPath}\nconsole.log(require('./package.json').version)`, { mode: 0o755 });
    await writeFile(npmMock, `#!${process.execPath}
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === 'prefix') console.log(__dirname);
      else if (args[0] === 'install') {
        fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args));
        const file = ${JSON.stringify(manifest)};
        fs.writeFileSync(file, JSON.stringify({ ...require(file), version: '2.0.0' }));
      } else process.exit(1);`, { mode: 0o755 });
    if (windows) {
      await writeFile(target, `@"${process.execPath}" "%~dp0node_modules\\openclaw\\cli.cjs" %*`);
      await writeFile(path.join(bin, 'npm.cmd'), `@"${process.execPath}" "%~dp0fake-npm.cjs" %*`);
    } else {
      await symlink(entry, target);
      await symlink(npmMock, path.join(bin, 'npm'));
    }
    vi.stubEnv('PATH', windows ? bin + path.delimiter + path.join(process.env.SystemRoot!, 'System32') : bin);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: '2.0.0' })));
    const service = createLocalToolsService();
    const upgrade = (confirm: () => Promise<boolean>, version = '2.0.0') =>
      service.upgradeLocalCli('openclaw', '1.0.0', version, target, confirm);
    const cancel = vi.fn(async () => false);
    await expect(upgrade(cancel, '3.0.0')).rejects.toThrow('重新检查');
    expect(cancel).not.toHaveBeenCalled();
    await expect(upgrade(cancel)).resolves.toBe(false);
    await expect(readFile(argsLog)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(upgrade(async () => true)).resolves.toBe(true);
    expect(JSON.parse(await readFile(argsLog, 'utf8'))).toEqual(['install', '--global', 'openclaw@2.0.0', '--registry=https://registry.npmjs.org']);
    await expect(upgrade(async () => true)).rejects.toThrow('重新检查');
  } finally {
    await rm(prefix, { recursive: true, force: true });
  }
});
