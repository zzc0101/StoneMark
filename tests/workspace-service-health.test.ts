import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { Project } from '../src/contracts/index.js';
import type { WorkspaceServiceStatus } from '../src/contracts/workspace-service.js';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import { buildGlobalOverview } from '../src/workspace-service/global-overview.js';
import { managementKeyPath } from '../src/workspace-service/management-key.js';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

const repo = path.resolve('.');

function createTestEndpoint(tag: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\stonemark-${tag}-${process.pid}-${randomUUID().slice(0, 8)}`;
  }
  const dirName = `sm-${tag}-${process.pid}-${randomUUID().slice(0, 6)}`;
  const candidate = path.join(os.tmpdir(), dirName, 'w.sock');
  if (Buffer.byteLength(candidate) <= 96) return candidate;
  return path.join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', dirName, 'w.sock');
}

function makeProject(projectId: string, name: string): Project {
  return {
    schemaVersion: 1,
    projectId,
    name,
    entryPageId: 'page-home',
    modules: [
      {
        id: 'mod-main',
        directory: '.',
        pages: [{ id: 'page-home', path: 'index.html', name: '首页' }],
      },
    ],
  };
}

async function createProjectDir(root: string, folder: string, projectId: string, name: string): Promise<string> {
  const dir = path.join(root, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'index.html'), `<h1>${name}</h1>`);
  await writeFile(path.join(dir, 'stonemark.project.json'), JSON.stringify(makeProject(projectId, name), null, 2));
  return await realpath(dir);
}

async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function startService(
  endpoint: string,
  env: NodeJS.ProcessEnv,
  extraArgs: string[] = [],
): Promise<{ child: ChildProcess; getStderr: () => string }> {
  const child = spawn(
    process.execPath,
    ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', ...extraArgs],
    { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => {
    stderr += chunk;
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`服务提前退出 ${child.exitCode}：${stderr}`);
    try {
      const status = await requestWorkspaceTransport(endpoint, { method: 'service_get_status' }, 500) as WorkspaceServiceStatus;
      if (status.ready) return { child, getStderr: () => stderr };
    } catch {
      // 等待服务完成初始化
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error(`服务启动超时：${stderr}`);
}

async function stopService(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    once(child, 'exit'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('服务进程未退出')), 5000)),
  ]);
}

async function readControlKey(endpoint: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      return (await readFile(managementKeyPath(endpoint), 'utf8')).trim();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('控制凭据未生成');
}

test('service_get_status 声明 global-overview 能力并通过异步 fs 探活识别数据目录异常', async () => {
  await mkdir(path.join(repo, '.artifacts'), { recursive: true });
  const sandbox = await mkdtemp(path.join(repo, '.artifacts', 'svc-health-'));
  const dataDir = path.join(sandbox, 'data');
  const backupDir = path.join(sandbox, 'data-moved');
  const endpoint = createTestEndpoint('health');
  const previousDataDir = process.env.STONEMARK_DATA_DIR;
  process.env.STONEMARK_DATA_DIR = dataDir;
  let child: ChildProcess | undefined;

  try {
    await mkdir(dataDir, { recursive: true });
    const started = await startService(endpoint, {
      ...process.env,
      STONEMARK_DATA_DIR: dataDir,
      STONEMARK_PIPE: endpoint,
    });
    child = started.child;

    const healthy = await requestWorkspaceTransport(endpoint, { method: 'service_get_status' }) as WorkspaceServiceStatus;
    assert.equal(healthy.ready, true);
    assert.ok(healthy.capabilities.includes('global-overview'), 'capabilities 应包含 global-overview');
    assert.ok(healthy.capabilities.includes('workspace-settings'));
    assert.ok(healthy.capabilities.includes('transfer-v1'));

    // 模拟数据根目录不可访问：异步 lstat 探活应失败，不再仅靠内存 initialized 伪报 ready=true
    await rename(dataDir, backupDir);
    const degraded = await requestWorkspaceTransport(endpoint, { method: 'service_get_status' }) as WorkspaceServiceStatus;
    assert.equal(degraded.ready, false);

    // 恢复数据目录后探活应重新返回 ready=true
    await rename(backupDir, dataDir);
    const recovered = await requestWorkspaceTransport(endpoint, { method: 'service_get_status' }) as WorkspaceServiceStatus;
    assert.equal(recovered.ready, true);
  } finally {
    if (child) await stopService(child);
    if (await exists(backupDir) && !(await exists(dataDir))) {
      await rename(backupDir, dataDir).catch(() => undefined);
    }
    await rm(sandbox, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.STONEMARK_DATA_DIR;
    else process.env.STONEMARK_DATA_DIR = previousDataDir;
    if (process.platform !== 'win32') {
      await rm(path.dirname(endpoint), { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

test('服务启动仅打开 active 工作区并跳过 archived 与 deleted 的打开及监控，且生命周期接口保持正常', async () => {
  await mkdir(path.join(repo, '.artifacts'), { recursive: true });
  const sandbox = await mkdtemp(path.join(repo, '.artifacts', 'svc-lifecycle-boot-'));
  const dataDir = path.join(sandbox, 'data');
  const endpoint = createTestEndpoint('boot');
  const previousDataDir = process.env.STONEMARK_DATA_DIR;
  process.env.STONEMARK_DATA_DIR = dataDir;
  let child: ChildProcess | undefined;

  try {
    await mkdir(dataDir, { recursive: true });
    const activeDir = await createProjectDir(sandbox, 'proj-active', 'proj-active', '活跃项目');
    const archivedDir = await createProjectDir(sandbox, 'proj-archived', 'proj-archived', '已归档项目');
    const deletedDir = await createProjectDir(sandbox, 'proj-deleted', 'proj-deleted', '回收站项目');

    // 通过一次启动登记 3 个目录获取平台兼容的真实 identity
    const seed = await startService(
      endpoint,
      { ...process.env, STONEMARK_DATA_DIR: dataDir, STONEMARK_PIPE: endpoint },
      ['--workspace', activeDir, '--workspace', archivedDir, '--workspace', deletedDir],
    );
    child = seed.child;
    let controlKey = await readControlKey(endpoint);
    const allRegistered = await requestWorkspaceTransport(endpoint, {
      method: 'project_list_workspaces',
      controlKey,
    }) as Array<{ workspaceId: string; projectId: string }>;
    const archivedWs = allRegistered.find((item) => item.projectId === 'proj-archived')!;
    const deletedWs = allRegistered.find((item) => item.projectId === 'proj-deleted')!;
    await requestWorkspaceTransport(endpoint, { method: 'project_archive_workspace', workspaceId: archivedWs.workspaceId, controlKey });
    await requestWorkspaceTransport(endpoint, { method: 'project_delete_workspace', workspaceId: deletedWs.workspaceId, controlKey });
    await stopService(child);
    child = undefined;

    // 清理 archived/deleted 的 .stonemark，用于实证重启后不会被 openEntry 重新创建和监控
    await rm(path.join(archivedDir, '.stonemark'), { recursive: true, force: true });
    await rm(path.join(deletedDir, '.stonemark'), { recursive: true, force: true });

    const rebooted = await startService(endpoint, {
      ...process.env,
      STONEMARK_DATA_DIR: dataDir,
      STONEMARK_PIPE: endpoint,
    });
    child = rebooted.child;
    controlKey = await readControlKey(endpoint);

    // 仅打开了 1 个 active 工作区
    assert.match(rebooted.getStderr(), /已授权 1 个工作区/);
    assert.equal(await exists(path.join(activeDir, '.stonemark', 'reviews.sqlite3')), true);
    assert.equal(await exists(path.join(archivedDir, '.stonemark')), false);
    assert.equal(await exists(path.join(deletedDir, '.stonemark')), false);

    // 修改 archived/deleted 目录内文件也不应触发任何打开或修订扫描
    await writeFile(path.join(archivedDir, 'index.html'), '<h1>已归档变更</h1>');
    await writeFile(path.join(deletedDir, 'index.html'), '<h1>回收站变更</h1>');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await exists(path.join(archivedDir, '.stonemark')), false);
    assert.equal(await exists(path.join(deletedDir, '.stonemark')), false);

    // 归档、回收站查询与恢复操作均保持正常
    const activeList = await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }) as Array<{ workspaceId: string }>;
    const archivedList = await requestWorkspaceTransport(endpoint, { method: 'project_list_archived', controlKey }) as Array<{ workspaceId: string }>;
    const trashList = await requestWorkspaceTransport(endpoint, { method: 'project_list_trash', controlKey }) as Array<{ workspaceId: string }>;
    assert.equal(activeList.length, 1);
    assert.equal(archivedList.length, 1);
    assert.equal(trashList.length, 1);

    await requestWorkspaceTransport(endpoint, { method: 'project_unarchive_workspace', workspaceId: archivedWs.workspaceId, controlKey });
    await requestWorkspaceTransport(endpoint, { method: 'project_restore_workspace', workspaceId: deletedWs.workspaceId, controlKey });
    const restoredList = await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }) as Array<{ workspaceId: string }>;
    assert.equal(restoredList.length, 3);
  } finally {
    if (child) await stopService(child);
    await rm(sandbox, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.STONEMARK_DATA_DIR;
    else process.env.STONEMARK_DATA_DIR = previousDataDir;
    if (process.platform !== 'win32') {
      await rm(path.dirname(endpoint), { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

test('WorkspaceDatabase 启用 WAL 模式且 global-overview 在写锁并发下不静默归零并复用目录 stat', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-wal-overview-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);

  try {
    // 1. WAL 模式库：写事务持锁期间，只读 global-overview 仍能无阻塞读出最新已提交数据
    const walDir = await createProjectDir(sandbox, 'wal-proj', 'proj-wal', 'WAL 项目');
    const walStorage = path.join(walDir, '.stonemark');
    await mkdir(walStorage, { recursive: true });
    const wsDb = new WorkspaceDatabase(walStorage, 'ws-wal');
    const walDbPath = path.join(walStorage, 'reviews.sqlite3');

    const writer = new DatabaseSync(walDbPath);
    try {
      const modeRow = writer.prepare('PRAGMA journal_mode').get() as { journal_mode?: string };
      assert.equal(modeRow.journal_mode?.toLowerCase(), 'wal', 'WorkspaceDatabase 初始化应启用 WAL 模式');

      const createdAt = now.toISOString();
      writer.prepare(
        'INSERT INTO review_drafts(review_id, payload, version, created_at, updated_at) VALUES(?, ?, 1, ?, ?)',
      ).run(
        'rev-wal-1',
        JSON.stringify({
          reviewId: 'rev-wal-1',
          fields: { expected: 'WAL 并发可见', severity: 'high' },
          createdAt,
        }),
        createdAt,
        createdAt,
      );

      // 开启写事务并保持不提交，模拟 RevisionMonitor 写库期间的并发读
      writer.exec('BEGIN IMMEDIATE');
      const dirStat = await lstat(walDir, { bigint: true });
      const receivedStats: unknown[] = [];
      const overview = await buildGlobalOverview(
        [{ workspaceId: 'ws-wal', directory: walDir, identity: `${dirStat.dev}:${dirStat.ino}`, projectId: 'proj-wal', lifecycle: 'active' }],
        {
          now,
          verifyDirectoryIdentity: async (_directory, expectedIdentity, stat) => {
            receivedStats.push(stat);
            return stat !== undefined && `${stat.dev}:${stat.ino}` === expectedIdentity;
          },
        },
      );
      writer.exec('COMMIT');

      assert.equal(receivedStats.length, 1);
      assert.ok(receivedStats[0], 'verifyDirectoryIdentity 应收到已校验的目录 stat 以避免重复 IO');
      assert.equal(overview.summary.projectsTotal, 1);
      assert.equal(overview.summary.issuesTotal, 1);
      assert.equal(overview.summary.draftOrReturned, 1);
      assert.equal(overview.projects[0]!.name, 'WAL 项目');
    } finally {
      try { writer.exec('ROLLBACK'); } catch { /* 事务已提交 */ }
      writer.close();
      wsDb.close();
    }

    // 2. 非 WAL 旧库（rollback journal）：写锁短暂占用时，只读连接通过 busy_timeout=3000 等待而非直接静默归零
    const legacyDir = await createProjectDir(sandbox, 'legacy-proj', 'proj-legacy', '旧模式项目');
    const legacyStorage = path.join(legacyDir, '.stonemark');
    await mkdir(legacyStorage, { recursive: true });
    const legacyWsDb = new WorkspaceDatabase(legacyStorage, 'ws-legacy');
    legacyWsDb.close();

    const legacyDbPath = path.join(legacyStorage, 'reviews.sqlite3');
    const legacyWriter = new DatabaseSync(legacyDbPath);
    try {
      legacyWriter.exec('PRAGMA journal_mode = DELETE;');
      const createdAt = now.toISOString();
      legacyWriter.prepare(
        'INSERT INTO review_drafts(review_id, payload, version, created_at, updated_at) VALUES(?, ?, 1, ?, ?)',
      ).run(
        'rev-legacy-1',
        JSON.stringify({
          reviewId: 'rev-legacy-1',
          fields: { expected: '等待写锁释放后读出', severity: 'normal' },
          createdAt,
        }),
        createdAt,
        createdAt,
      );

      // 通过子进程短暂持有 EXCLUSIVE 锁 120ms，验证同线程内的只读查询会等待 busy_timeout 并成功读出
      const lockScript = `
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(process.argv[1]);
        db.exec('BEGIN EXCLUSIVE');
        process.stdout.write('LOCKED\\n');
        setTimeout(() => { db.exec('COMMIT'); db.close(); }, 150);
      `;
      const locker = spawn(process.execPath, ['--experimental-sqlite', '-e', lockScript, legacyDbPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      await new Promise<void>((resolve, reject) => {
        let out = '';
        locker.stdout!.setEncoding('utf8').on('data', (chunk) => {
          out += chunk;
          if (out.includes('LOCKED')) resolve();
        });
        locker.once('exit', (code) => reject(new Error(`锁辅助进程提前退出 ${code}`)));
      });

      const overview = await buildGlobalOverview(
        [{ workspaceId: 'ws-legacy', directory: legacyDir, projectId: 'proj-legacy', lifecycle: 'active' }],
        { now },
      );
      await once(locker, 'exit');

      assert.equal(overview.summary.projectsTotal, 1);
      assert.equal(overview.summary.issuesTotal, 1);
      assert.equal(overview.projects[0]!.total, 1);
    } finally {
      legacyWriter.close();
    }
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
