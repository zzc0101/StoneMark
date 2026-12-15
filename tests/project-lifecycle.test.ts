import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { managementKeyPath } from '../src/workspace-service/management-key.js';

const repo = path.resolve('.');
const endpoint = await (async () => {
  if (process.platform === 'win32') return `\\\\.\\pipe\\stonemark-lifecycle-${process.pid}-${randomUUID().slice(0, 8)}`;
  const dirName = `sm-lc-${process.pid}-${randomUUID().slice(0, 6)}`;
  const candidate = path.join(await realpath(os.tmpdir()), dirName, 's.sock');
  if (Buffer.byteLength(candidate) <= 96) return candidate;
  return path.join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', dirName, 's.sock');
})();

test('项目登记迁移、生命周期和模板初始化保持源目录安全', async () => {
  await mkdir(path.join(repo, '.artifacts'), { recursive: true });
  const sandbox = await mkdtemp(path.join(repo, '.artifacts', 'project-lifecycle-'));
  const data = path.join(sandbox, 'data');
  const previousDataDirectory = process.env.STONEMARK_DATA_DIR;
  process.env.STONEMARK_DATA_DIR = data;
  const source = path.join(sandbox, 'source');
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'index.html'), '<h1>首页</h1>');
  const project = { schemaVersion: 1, projectId: 'project-lifecycle', name: '生命周期项目', entryPageId: 'page-home', modules: [{ id: 'module-main', directory: '.', pages: [{ id: 'page-home', path: 'index.html', name: '首页' }] }] };
  await writeFile(path.join(source, 'stonemark.project.json'), JSON.stringify(project));
  let proc: ChildProcess | undefined;
  const env = { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: data };
  try {
    await mkdir(data, { recursive: true });
    proc = await start(env, ['--workspace', source]);
    let controlKey = await readControlKey();
    const seeded = JSON.parse(await readFile(path.join(data, 'workspaces.json'), 'utf8'));
    await stop(proc); proc = undefined;
    await writeFile(path.join(data, 'workspaces.json'), JSON.stringify({ version: 1, entries: seeded.entries }));
    proc = await start(env);
    controlKey = await readControlKey();
    const active = await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }) as any[];
    assert.equal(active.length, 1);
    const workspaceId = active[0].workspaceId;
    assert.equal(JSON.parse(await readFile(path.join(data, 'workspaces.json'), 'utf8')).version, 2);
    await requestWorkspaceTransport(endpoint, { method: 'project_archive_workspace', workspaceId, controlKey });
    assert.equal((await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }) as any[]).length, 0);
    await requestWorkspaceTransport(endpoint, { method: 'project_unarchive_workspace', workspaceId, controlKey });
    await requestWorkspaceTransport(endpoint, { method: 'project_delete_workspace', workspaceId, controlKey });
    assert.equal((await requestWorkspaceTransport(endpoint, { method: 'project_list_trash', controlKey }) as any[]).length, 1);
    await requestWorkspaceTransport(endpoint, { method: 'project_restore_workspace', workspaceId, controlKey });
    const template = await requestWorkspaceTransport(endpoint, { method: 'project_template_save', input: { workspaceId, name: '生命周期模板' }, controlKey }) as any;
    assert.equal(template.name, '生命周期模板');
    assert.equal((await requestWorkspaceTransport(endpoint, { method: 'project_template_list', controlKey }) as any[]).length, 1);
    const target = path.join(sandbox, 'created-from-template');
    const created = await requestWorkspaceTransport(endpoint, { method: 'project_template_initialize', input: { templateId: template.templateId, destinationDirectory: target }, controlKey }) as any;
    assert.equal(created.project.name, '生命周期模板');
    assert.equal(await exists(path.join(source, 'stonemark.project.json')), true);
    assert.equal(await exists(path.join(source, '.stonemark', 'reviews.sqlite3')), true);
    await assert.rejects(requestWorkspaceTransport(endpoint, { method: 'project_template_initialize', input: { templateId: template.templateId, destinationDirectory: target }, controlKey }), (error: any) => error.code === 'TEMPLATE_DESTINATION_EXISTS');
  } finally {
    if (proc) await stop(proc);
    await removeTree(sandbox);
    if (previousDataDirectory === undefined) delete process.env.STONEMARK_DATA_DIR; else process.env.STONEMARK_DATA_DIR = previousDataDirectory;
    if (process.platform !== 'win32') await rm(path.dirname(endpoint), { recursive: true, force: true }).catch(() => undefined);
  }
});

async function start(env: NodeJS.ProcessEnv, extra: string[] = []): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', ...extra], { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = ''; child.stderr?.setEncoding('utf8'); child.stderr?.on('data', (chunk) => { stderr += chunk; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) { if (child.exitCode !== null) throw new Error(`服务启动失败：${stderr}`); try { await requestWorkspaceTransport(endpoint, { method: 'project_get_context' }, 500); return child; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }
  child.kill(); throw new Error(`服务启动超时：${stderr}`);
}
async function stop(child: ChildProcess): Promise<void> { child.kill(); await Promise.race([once(child, 'exit'), new Promise((_, reject) => setTimeout(() => reject(new Error('服务进程未退出')), 5000))]); }
async function exists(file: string): Promise<boolean> { try { await lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; } }
async function realpath(file: string): Promise<string> { return (await import('node:fs/promises')).realpath(file); }
async function readControlKey(): Promise<string> { for (let attempt = 0; attempt < 100; attempt += 1) { try { return (await readFile(managementKeyPath(endpoint), 'utf8')).trim(); } catch { await new Promise(resolve => setTimeout(resolve, 50)); } } throw new Error('控制凭据未生成'); }
async function removeTree(directory: string): Promise<void> { for (let attempt = 0; attempt < 5; attempt += 1) { try { await rm(directory, { recursive: true, force: true }); return; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error; await new Promise(resolve => setTimeout(resolve, 250)); } } }
