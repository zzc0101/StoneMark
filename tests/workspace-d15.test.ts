import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, lstat, mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import { readSnapshotTransferData } from '../src/workspace-service/workspace-transfer.js';
import { planWorkspaceTransferMerge } from '../src/workspace-service/transfer-merge.js';
import { validateTransferTables } from '../src/workspace-service/transfer-validator.js';
import { workspaceStorageDiagnostic } from '../src/workspace-service/main.js';
import {
  normalizeAllowedOrigins,
  resolveWorkspacePreviewDefaults,
  workspaceSettingsPayloadSchema,
} from '../src/contracts/workspace-settings.js';
import type { Project } from '../src/contracts/index.js';


const project: Project = {
  schemaVersion: 1,
  projectId: 'd15-test-project',
  name: 'D15 默认选择测试',
  entryPageId: 'orders.list',
  defaultScenarioId: 'review',
  resourceRoots: ['fixtures'],
  modules: [{
    id: 'orders',
    directory: 'modules/orders',
    pages: [
      { id: 'orders.list', path: 'list.html', name: '列表' },
      { id: 'orders.detail', path: 'detail.html', name: '详情' },
    ],
  }],
  scenarios: [{ id: 'review', name: '审核', entryPageId: 'orders.list', fixturePath: 'fixtures/review.json' }],
};

test('存储权限和磁盘空间错误携带稳定的code、stage与path', () => {
  const denied = workspaceStorageDiagnostic('objects', 'C:\\fixture\\.stonemark\\objects', Object.assign(new Error('denied'), { code: 'EACCES' }), 'directory');
  assert.deepEqual(denied, {
    code: 'STORAGE_ACCESS_DENIED',
    stage: 'objects',
    path: 'C:\\fixture\\.stonemark\\objects',
    message: '无权扫描存储目录',
  });
  const unavailable = workspaceStorageDiagnostic('filesystem-space', 'D:\\fixture', Object.assign(new Error('full'), { code: 'ENOSPC' }), 'space');
  assert.deepEqual(unavailable, {
    code: 'STORAGE_SPACE_UNAVAILABLE',
    stage: 'filesystem-space',
    path: 'D:\\fixture',
    message: '读取磁盘可用空间失败',
  });
});

test('来源规则规范化并拒绝凭据、路径、查询和片段', () => {
  assert.deepEqual(
    normalizeAllowedOrigins(['HTTPS://Example.COM:443/', 'http://127.0.0.1:3000', 'https://example.com']),
    ['http://127.0.0.1:3000', 'https://example.com'],
  );
  for (const origin of [
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com?',
    'https://example.com#',
    'https://*.example.com',
  ]) {
    assert.throws(() => workspaceSettingsPayloadSchema.parse({ network: { allowedOrigins: [origin] } }));
  }
});

test('默认选择只对失效的存储默认回落，显式选择保持严格', () => {
  const settings = workspaceSettingsPayloadSchema.parse({
    defaultEntryPageId: 'removed.page',
    defaultScenarioId: 'removed-scene',
    network: { allowedOrigins: [] },
  });
  const fallback = resolveWorkspacePreviewDefaults(project, settings);
  assert.equal(fallback.entryPageId, 'orders.list');
  assert.equal(fallback.scenarioId, 'review');
  assert.equal(fallback.diagnostics.length, 2);

  const inherited = resolveWorkspacePreviewDefaults(project, workspaceSettingsPayloadSchema.parse({
    network: { allowedOrigins: [] },
  }), { scenarioId: undefined });
  assert.equal(inherited.scenarioId, 'review');

  assert.equal(resolveWorkspacePreviewDefaults(project, workspaceSettingsPayloadSchema.parse({
    network: { allowedOrigins: [] },
  }), { scenarioId: null }).scenarioId, null);
  assert.throws(() => resolveWorkspacePreviewDefaults(project, settings, { entryPageId: 'missing' }), /显式入口页面/);
  assert.throws(() => resolveWorkspacePreviewDefaults(project, settings, { scenarioId: 'missing' }), /显式场景/);
});

test('工作区设置CAS、幂等与v9迁移保留数据库状态', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-d15-db-'));
  try {
    let database = new WorkspaceDatabase(directory, 'ws-d15-settings');
    assert.equal(database.getWorkspaceSettings().version, null);
    const initialSequence = database.getState().sequence;
    const first = database.saveWorkspaceSettings({
      expectedVersion: null,
      settings: { defaultEntryPageId: 'orders.detail', defaultScenarioId: null, network: { allowedOrigins: ['http://localhost:3000/'] } },
    });
    assert.equal(first.version, 1);
    const unchanged = database.saveWorkspaceSettings({ expectedVersion: 1, settings: first.settings });
    assert.equal(unchanged.version, 1);
    assert.throws(() => database.saveWorkspaceSettings({ expectedVersion: null, settings: first.settings }), { code: 'WORKSPACE_SETTINGS_CONFLICT' });

    database.close();
    const raw = new DatabaseSync(path.join(directory, 'reviews.sqlite3'));
    raw.exec('DROP TABLE workspace_settings; PRAGMA user_version=9');
    raw.close();
    database = new WorkspaceDatabase(directory, 'ws-d15-settings');
    assert.equal(database.getState().sequence, initialSequence + 1);
    assert.equal(database.getWorkspaceSettings().version, null);
    const migrated = new DatabaseSync(path.join(directory, 'reviews.sqlite3'), { readOnly: true });
    assert.equal((migrated.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 10);
    migrated.close();
    database.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function transferSnapshot(options: { saveSettings: boolean }): Promise<{ directory: string; database: WorkspaceDatabase; tables: Record<string, unknown[]> }> {
  const root = path.resolve('.artifacts/d15');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'transfer-'));
  const database = new WorkspaceDatabase(directory, 'ws-d15-transfer');
  try {
    const manifestBytes = Buffer.from(JSON.stringify(project));
    const pageBytes = Buffer.from('<html>D15</html>');
    const fixtureBytes = Buffer.from('{}');
    const manifestHash = createHash('sha256').update(manifestBytes).digest('hex');
    const pageHash = createHash('sha256').update(pageBytes).digest('hex');
    const fixtureHash = createHash('sha256').update(fixtureBytes).digest('hex');
    database.referenceObject('manifest-object', { sha256: manifestHash, sizeBytes: manifestBytes.byteLength });
    database.referenceObject('page-object', { sha256: pageHash, sizeBytes: pageBytes.byteLength });
    database.referenceObject('fixture-object', { sha256: fixtureHash, sizeBytes: fixtureBytes.byteLength });
    const files = [
      { path: 'stonemark.project.json', sha256: manifestHash, sizeBytes: manifestBytes.byteLength },
      { path: 'modules/orders/list.html', sha256: pageHash, sizeBytes: pageBytes.byteLength },
      { path: 'fixtures/review.json', sha256: fixtureHash, sizeBytes: fixtureBytes.byteLength },
    ];
    const contentHash = createHash('sha256').update('stonemark-revision-v1\0');
    for (const file of [...files].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)) {
      contentHash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
    }
    database.publishRevision({ project, contentSha256: contentHash.digest('hex'), files });
    if (options.saveSettings) {
      database.saveWorkspaceSettings({
        expectedVersion: null,
        settings: {
          defaultEntryPageId: 'orders.detail',
          defaultScenarioId: null,
          network: { allowedOrigins: ['https://source.example'] },
        },
      });
    }
    const snapshot = path.join(directory, 'snapshot.sqlite3');
    database.createConsistentSnapshot(snapshot);
    return { directory, database, tables: readSnapshotTransferData(snapshot, 'backup').tables };
  } catch (cause) {
    database.close();
    await rm(directory, { recursive: true, force: true });
    throw cause;
  }
}

test('v10归档保存设置；旧v9归档补默认空设置，合并只保留目标设置', async () => {
  const targetWithSettings = await transferSnapshot({ saveSettings: true });
  const sourceWithOtherSettings = await transferSnapshot({ saveSettings: true });
  const targetWithoutSettings = await transferSnapshot({ saveSettings: false });
  try {
    const currentRows = targetWithSettings.tables.workspace_settings as Array<{ payload: string }>;
    assert.equal(JSON.parse(currentRows[0]!.payload).defaultEntryPageId, 'orders.detail');

    const legacyTables = structuredClone(sourceWithOtherSettings.tables);
    delete legacyTables.workspace_settings;
    const legacyValidated = validateTransferTables(legacyTables, 'ws-d15-transfer', 9);
    assert.deepEqual(legacyValidated.tables.workspace_settings, []);

    const incoming = structuredClone(sourceWithOtherSettings.tables);
    const incomingSettings = incoming.workspace_settings as Array<{ payload: string }>;
    incomingSettings[0]!.payload = JSON.stringify({ network: { allowedOrigins: ['https://incoming.example'] } });
    const plan = planWorkspaceTransferMerge(targetWithSettings.tables, incoming, 'ws-d15-transfer');
    assert.deepEqual(plan.conflicts, []);
    assert.equal(JSON.stringify(plan.mergedTables.workspace_settings), JSON.stringify(currentRows));

    const emptyTargetPlan = planWorkspaceTransferMerge(targetWithoutSettings.tables, sourceWithOtherSettings.tables, 'ws-d15-transfer');
    assert.deepEqual(emptyTargetPlan.conflicts, []);
    assert.deepEqual(emptyTargetPlan.mergedTables.workspace_settings, []);
  } finally {
    targetWithSettings.database.close();
    sourceWithOtherSettings.database.close();
    targetWithoutSettings.database.close();
    await Promise.all([targetWithSettings, sourceWithOtherSettings, targetWithoutSettings].map(value => rm(value.directory, { recursive: true, force: true })));
  }
});

async function waitForService(child: ChildProcess, getOutput: () => string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    if (getOutput().includes('工作区服务启动')) return;
    if (child.exitCode !== null) throw new Error(`工作区服务提前退出：${getOutput()}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`等待工作区服务启动超时：${getOutput()}`);
}

async function stopService(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
}

test('真实服务管道提供状态、设置、预览网络与存储诊断，并在重启后保留设置', async t => {
  if (process.platform === 'win32' && !process.env.STONEMARK_D15_RUN_WINDOWS_PIPE) {
    t.skip('Windows 命名管道集成需设置 STONEMARK_D15_RUN_WINDOWS_PIPE=1');
    return;
  }
  const serviceTestRoot = path.resolve('.artifacts/d15');
  await mkdir(serviceTestRoot, { recursive: true });
  const root = await mkdtemp(path.join(serviceTestRoot, 'service-'));
  const projectDirectory = path.join(root, 'project');
  const secondProjectDirectory = path.join(root, 'second-project');
  const dataDirectory = path.join(root, 'app-data');
  const defaultUnixEndpoint = path.join(root, 'workspace.sock');
  const usesFallbackEndpoint = process.platform !== 'win32' && Buffer.byteLength(defaultUnixEndpoint) > 96;
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\stonemark-d15-${process.pid}-${Date.now()}`
    : (usesFallbackEndpoint
        ? path.join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', `sm-d15-${process.pid}-${randomUUID().slice(0, 6)}`, 'w.sock')
        : defaultUnixEndpoint);
  await mkdir(projectDirectory, { recursive: true });
  await mkdir(secondProjectDirectory, { recursive: true });
  await mkdir(dataDirectory, { recursive: true });
  await cp(path.resolve('samples/orders-r17'), projectDirectory, { recursive: true, filter: source => !source.includes(`${path.sep}.stonemark`) });
  await cp(path.resolve('samples/orders-r17'), secondProjectDirectory, { recursive: true, filter: source => !source.includes(`${path.sep}.stonemark`) });
  process.env.STONEMARK_PIPE = endpoint;
  process.env.STONEMARK_DATA_DIR = dataDirectory;

  const client = await import('../src/workspace-service/client.js');
  let service: ChildProcess | undefined;
  let cleanupLocker: ChildProcess | undefined;
  let output = '';
  const start = async () => {
    service = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', '--workspace', projectDirectory, '--workspace', secondProjectDirectory], {
      cwd: path.resolve('.'),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: dataDirectory },
    });
    service.stderr?.setEncoding('utf8').on('data', chunk => { output += chunk; });
    await waitForService(service, () => output);
  };
  t.after(async () => {
    if (service) await stopService(service);
    if (cleanupLocker) await stopService(cleanupLocker);
    await rm(root, { recursive: true, force: true });
    if (usesFallbackEndpoint) await rm(path.dirname(endpoint), { recursive: true, force: true });
    delete process.env.STONEMARK_PIPE;
    delete process.env.STONEMARK_DATA_DIR;
  });

  await start();
  let status;
  try {
    status = await client.requestServiceStatus();
  } catch (cause) {
    throw new Error(`状态请求失败：${(cause as Error).message}；服务日志：${output}`);
  }
  assert.equal(status.ready, true);
  assert.equal(status.protocolVersion, 1);
  assert.ok(status.capabilities.includes('workspace-settings'));
  const workspace = (await client.listProjectWorkspaces()).find(item => item.directory === projectDirectory);
  assert.ok(workspace);
  const secondWorkspace = (await client.listProjectWorkspaces()).find(item => item.directory === secondProjectDirectory);
  assert.ok(secondWorkspace);
  const context = await client.requestWorkspaceContext(workspace.workspaceId);
  const settings = await client.saveWorkspaceSettings(workspace.workspaceId, {
    expectedVersion: null,
    settings: {
      defaultEntryPageId: 'orders.detail',
      defaultScenarioId: null,
      viewport: { mode: 'custom', width: 1024, height: 768, zoom: 100 },
      network: { allowedOrigins: ['http://localhost:3000/'] },
    },
  });
  assert.equal(settings.version, 1);
  assert.deepEqual(settings.settings.network.allowedOrigins, ['http://localhost:3000']);

  let history = await client.requestRevisionHistory(workspace.workspaceId);
  const started = Date.now();
  while (history.status.state !== 'ready' && Date.now() - started < 15000) {
    await new Promise(resolve => setTimeout(resolve, 100));
    history = await client.requestRevisionHistory(workspace.workspaceId);
  }
  assert.equal(history.status.state, 'ready');
  const firstRevisionId = history.latestRevisionId;
  assert.ok(firstRevisionId);
  const manifestPath = path.join(projectDirectory, 'stonemark.project.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.name = '订单验收样例 D15 后续快照';
  await writeFile(manifestPath, JSON.stringify(manifest));
  await client.requestRevisionRefresh(workspace.workspaceId);
  const secondStarted = Date.now();
  do {
    await new Promise(resolve => setTimeout(resolve, 100));
    history = await client.requestRevisionHistory(workspace.workspaceId);
  } while (history.latestRevisionId === firstRevisionId && Date.now() - secondStarted < 15000);
  assert.notEqual(history.latestRevisionId, firstRevisionId);
  const revisionId = history.latestRevisionId;
  assert.ok(revisionId);
  const baseline = await client.setRevisionBaseline({
    workspaceId: workspace.workspaceId,
    revisionId,
    entryPageId: 'orders.list',
    scenarioId: 'review-failure',
  });
  assert.equal(baseline.revisionId, revisionId);
  const preview = await client.openRevisionPreview(workspace.workspaceId, revisionId);
  const baselineState = await client.requestRevisionHistory(workspace.workspaceId);
  assert.equal(baselineState.baseline?.revisionId, revisionId);
  assert.equal(preview.entryPageId, 'orders.detail', `预览默认入口错误：${JSON.stringify({ settings: await client.getWorkspaceSettings(workspace.workspaceId), project: (await client.requestRevisionInfo(workspace.workspaceId, revisionId)).project.modules.flatMap(module => module.pages.map(page => page.id)), diagnostics: preview.diagnostics })}`);
  assert.equal(preview.scenarioId, null);
  assert.deepEqual(preview.allowedOrigins, ['http://localhost:3000']);
  await client.closeRevisionPreview(workspace.workspaceId, preview.sessionId);
  const materializedDirectory = path.join(root, 'prototype-revision');
  const materialized = await client.materializeRevisionForExport(workspace.workspaceId, {
    revisionId,
    entryPageId: 'orders.detail',
    scenarioId: null,
    destinationDirectory: materializedDirectory,
  });
  assert.equal(materialized.directory, materializedDirectory);
  assert.equal(materialized.completionMarkerPath, null);
  await lstat(path.join(materializedDirectory, 'stonemark.project.json'));
  const operationId = `d15-${randomUUID()}`;
  const ownedDirectory = path.join(root, 'owned-prototype-revision');
  const owned = await client.materializeRevisionForExport(workspace.workspaceId, {
    operationId,
    revisionId,
    entryPageId: 'orders.detail',
    scenarioId: null,
    destinationDirectory: ownedDirectory,
  });
  assert.equal(owned.operationId, operationId);
  assert.equal(owned.completionMarkerPath, `${ownedDirectory}.stonemark-materialization.json`);
  const marker = JSON.parse(await readFile(owned.completionMarkerPath!, 'utf8')) as Record<string, unknown>;
  assert.equal(marker.operationId, operationId);
  assert.equal(marker.targetIdentity, owned.targetIdentity);
  assert.equal(marker.parentIdentity, owned.parentIdentity);
  const completed = await client.getMaterializationStatus(workspace.workspaceId, operationId);
  assert.equal(completed.state, 'complete');
  assert.equal(completed.targetIdentity, owned.targetIdentity);
  await rm(ownedDirectory, { recursive: true, force: false });
  await rm(owned.completionMarkerPath!, { force: false });
  await client.ackMaterializationCleanup(workspace.workspaceId, {
    operationId,
    targetDirectory: ownedDirectory,
    targetIdentity: owned.targetIdentity,
    parentDirectory: owned.parentDirectory,
    parentIdentity: owned.parentIdentity,
    completionMarkerPath: owned.completionMarkerPath!,
  });
  assert.equal((await client.getMaterializationStatus(workspace.workspaceId, operationId)).state, 'notFound');

  const duplicateOperationId = `d15-race-${randomUUID()}`;
  const duplicateTargets = [path.join(root, 'race-target-a'), path.join(root, 'race-target-b')];
  let secondHistory = await client.requestRevisionHistory(secondWorkspace.workspaceId);
  const secondWaitStarted = Date.now();
  while (secondHistory.status.state !== 'ready' && Date.now() - secondWaitStarted < 15000) {
    await new Promise(resolve => setTimeout(resolve, 100));
    secondHistory = await client.requestRevisionHistory(secondWorkspace.workspaceId);
  }
  assert.equal(secondHistory.status.state, 'ready');
  assert.ok(secondHistory.latestRevisionId);
  const duplicateResults = await Promise.all([
    client.materializeRevisionForExport(workspace.workspaceId, {
      operationId: duplicateOperationId,
      revisionId,
      entryPageId: 'orders.detail',
      scenarioId: null,
      destinationDirectory: duplicateTargets[0]!,
    }).then(value => ({ status: 'fulfilled' as const, value, workspaceId: workspace.workspaceId }), error => ({ status: 'rejected' as const, error })),
    client.materializeRevisionForExport(secondWorkspace.workspaceId, {
      operationId: duplicateOperationId,
      revisionId: secondHistory.latestRevisionId,
      entryPageId: 'orders.detail',
      scenarioId: null,
      destinationDirectory: duplicateTargets[1]!,
    }).then(value => ({ status: 'fulfilled' as const, value, workspaceId: secondWorkspace.workspaceId }), error => ({ status: 'rejected' as const, error })),
  ]);
  const duplicateWinners = duplicateResults.filter(result => result.status === 'fulfilled');
  const duplicateLosers = duplicateResults.filter(result => result.status === 'rejected');
  assert.equal(duplicateWinners.length, 1);
  assert.equal(duplicateLosers.length, 1);
  const winner = duplicateWinners[0]!.value;
  const loserTarget = duplicateTargets.find(directory => directory !== winner.directory);
  assert.ok(loserTarget);
  await assert.rejects(lstat(loserTarget), (cause: NodeJS.ErrnoException) => cause.code === 'ENOENT');
  const raceReceipt = await client.getMaterializationStatus(duplicateWinners[0]!.workspaceId, duplicateOperationId);
  assert.equal(raceReceipt.state, 'complete');
  assert.equal(raceReceipt.targetDirectory, winner.directory);
  await rm(winner.directory, { recursive: true, force: false });
  await rm(winner.completionMarkerPath!, { force: false });
  await client.ackMaterializationCleanup(duplicateWinners[0]!.workspaceId, {
    operationId: duplicateOperationId,
    targetDirectory: winner.directory,
    targetIdentity: winner.targetIdentity,
    parentDirectory: winner.parentDirectory,
    parentIdentity: winner.parentIdentity,
    completionMarkerPath: winner.completionMarkerPath!,
  });

  const diagnostics = await client.getWorkspaceDiagnostics(workspace.workspaceId);
  assert.equal(diagnostics.workspaceId, workspace.workspaceId);
  assert.equal(diagnostics.totalBytes, diagnostics.databaseBytes + diagnostics.walBytes + diagnostics.shmBytes + diagnostics.objectsBytes + diagnostics.stagingBytes);
  const overviewDefault = await client.getGlobalOverview();
  assert.equal(overviewDefault.trend14d.length, 14);
  assert.equal(overviewDefault.range?.mode, '14d');
  const overview30d = await client.getGlobalOverview({ days: 30 });
  assert.equal(overview30d.range?.mode, '30d');
  assert.equal(overview30d.trend?.length, 30);
  assert.equal(overview30d.trend14d.length, 14);
  assert.equal(diagnostics.diagnostics.some(item => item.stage === 'transfer-staging' && item.code === 'STORAGE_SCAN_FAILED'), false);
  assert.equal(typeof diagnostics.measuredAt, 'string');
  const materializationStage = path.join(root, '.stonemark-materialize-live-writer');
  const stageMarkerPath = `${materializationStage}.marker`;
  const targetDirectory = path.join(root, 'live-writer-target');
  await mkdir(materializationStage);
  await writeFile(path.join(materializationStage, 'partial.txt'), '仍在写入');
  const parentStat = await stat(root, { bigint: true });
  const stageStat = await stat(materializationStage, { bigint: true });
  const parentIdentity = `${parentStat.dev}:${parentStat.ino}`;
  const stageIdentity = `${stageStat.dev}:${stageStat.ino}`;
  const liveOperationId = 'd15-live-writer';
  const record = {
    operationId: liveOperationId,
    targetDirectory,
    targetIdentity: stageIdentity,
    parentDirectory: root,
    parentIdentity,
    completionMarkerPath: `${targetDirectory}.stonemark-materialization.json`,
    stageDirectory: materializationStage,
    stageIdentity,
    workspaceId: workspace.workspaceId,
    revisionId,
    serviceInstanceId: 'd15-test-old-instance',
    servicePid: process.pid,
    endpoint,
    trackCompletion: true,
    state: 'writing',
    message: null,
    completedAt: null,
  };
  await writeFile(stageMarkerPath, JSON.stringify({
    format: 'stonemark-materialization-stage',
    version: 1,
    operationId: record.operationId,
    workspaceId: record.workspaceId,
    revisionId: record.revisionId,
    stageDirectory: record.stageDirectory,
    stageIdentity: record.stageIdentity,
    parentDirectory: record.parentDirectory,
    parentIdentity: record.parentIdentity,
    serviceInstanceId: record.serviceInstanceId,
    servicePid: record.servicePid,
    endpoint: record.endpoint,
    state: record.state,
  }));
  const deniedOperationId = 'd15-denied-cleanup';
  const startupRecords = [record];
  let deniedStage: string | undefined;
  if (process.platform === 'win32') {
    deniedStage = path.join(root, '.stonemark-materialize-denied-cleanup');
    const deniedStageMarker = `${deniedStage}.marker`;
    await mkdir(deniedStage);
    const lockedFile = path.join(deniedStage, 'partial.txt');
    await writeFile(lockedFile, '占用清理失败');
    const deniedStageStat = await stat(deniedStage, { bigint: true });
    const deadOwner = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', windowsHide: true });
    const deadPid = deadOwner.pid;
    assert.ok(deadPid);
    await once(deadOwner, 'exit');
    const deniedRecord = {
      ...record,
      operationId: deniedOperationId,
      targetDirectory: path.join(root, 'denied-cleanup-target'),
      targetIdentity: `${deniedStageStat.dev}:${deniedStageStat.ino}`,
      completionMarkerPath: `${path.join(root, 'denied-cleanup-target')}.stonemark-materialization.json`,
      stageDirectory: deniedStage,
      stageIdentity: `${deniedStageStat.dev}:${deniedStageStat.ino}`,
      serviceInstanceId: 'd15-test-dead-instance',
      servicePid: deadPid,
    };
    await writeFile(deniedStageMarker, JSON.stringify({
      format: 'stonemark-materialization-stage',
      version: 1,
      operationId: deniedRecord.operationId,
      workspaceId: deniedRecord.workspaceId,
      revisionId: deniedRecord.revisionId,
      stageDirectory: deniedRecord.stageDirectory,
      stageIdentity: deniedRecord.stageIdentity,
      parentDirectory: deniedRecord.parentDirectory,
      parentIdentity: deniedRecord.parentIdentity,
      serviceInstanceId: deniedRecord.serviceInstanceId,
      servicePid: deniedRecord.servicePid,
      endpoint: deniedRecord.endpoint,
      state: deniedRecord.state,
    }));
    const powershellPath = `'${lockedFile.replace(/'/g, "''")}'`;
    cleanupLocker = spawn('powershell.exe', [
      '-NoProfile',
      '-Command',
      `$handle=[System.IO.File]::Open(${powershellPath},[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::None); [Console]::Out.WriteLine('ready'); Start-Sleep -Seconds 60`,
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let lockerOutput = '';
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待测试文件锁定超时')), 5000);
      cleanupLocker!.stdout!.on('data', chunk => {
        lockerOutput += String(chunk);
        if (lockerOutput.includes('ready')) {
          clearTimeout(timer);
          resolve();
        }
      });
      cleanupLocker!.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`文件锁定进程提前退出：${code}`));
      });
    });
    startupRecords.push(deniedRecord);
  }
  const indexPath = path.join(dataDirectory, `materialization-${createHash('sha256').update(endpoint).digest('hex').slice(0, 24)}.json`);
  await writeFile(indexPath, JSON.stringify({ format: 'stonemark-materialization-index', version: 2, endpoint, items: startupRecords }));
  const runningService = service;
  assert.ok(runningService);
  await stopService(runningService);
  service = undefined;
  output = '';
  await start();
  const persisted = await client.getWorkspaceSettings(workspace.workspaceId);
  assert.equal(persisted.version, 1);
  assert.equal(persisted.settings.defaultEntryPageId, 'orders.detail');
  assert.ok(context.workspaceId === workspace.workspaceId);
  assert.equal((await client.getMaterializationStatus(workspace.workspaceId, liveOperationId)).state, 'writing');
  if (deniedStage) {
    assert.equal((await client.getMaterializationStatus(workspace.workspaceId, deniedOperationId)).state, 'writing');
  }
  await lstat(path.join(materializationStage, 'partial.txt'));
  const cleanupDiagnostics = await client.getWorkspaceDiagnostics(workspace.workspaceId);
  assert.equal((await client.requestServiceStatus()).ready, true);
  if (deniedStage) {
    assert.ok(cleanupDiagnostics.diagnostics.some(item => ['EBUSY', 'EACCES', 'EPERM'].includes(item.code) && item.stage === 'materialization-stage-cleanup' && item.path === deniedStage), JSON.stringify(cleanupDiagnostics.diagnostics));
  }
  if (cleanupLocker) {
    await stopService(cleanupLocker);
    cleanupLocker = undefined;
  }
  assert.ok(output.includes('工作区服务启动'));
  const readyRecord = { ...record, state: 'ready' as const };
  await writeFile(indexPath, JSON.stringify({ format: 'stonemark-materialization-index', version: 2, endpoint, items: [readyRecord] }));
  assert.equal((await client.getMaterializationStatus(workspace.workspaceId, liveOperationId)).state, 'writing');
  await writeFile(indexPath, '{损坏索引');
  const damagedIndex = await readFile(indexPath, 'utf8');
  await assert.rejects(client.getMaterializationStatus(workspace.workspaceId, liveOperationId));
  const afterDamagedIndex = await client.getWorkspaceDiagnostics(workspace.workspaceId);
  assert.ok(afterDamagedIndex.diagnostics.some(item => item.code === 'MATERIALIZATION_INDEX_INVALID'), JSON.stringify(afterDamagedIndex.diagnostics));
  assert.equal(await readFile(indexPath, 'utf8'), damagedIndex);
  const objectsDirectory = path.join(projectDirectory, '.stonemark', 'objects');
  const parkedObjectsDirectory = path.join(root, 'objects-parked-for-diagnostic');
  await rename(objectsDirectory, parkedObjectsDirectory);
  const missingObjects = await client.getWorkspaceDiagnostics(workspace.workspaceId);
  assert.ok(missingObjects.diagnostics.some(item => item.code === 'STORAGE_SCAN_FAILED' && item.stage === 'objects' && item.path === objectsDirectory));
  await rm(materializationStage, { recursive: true, force: false });
  await rm(stageMarkerPath, { force: false });
  if (deniedStage) {
    await rm(deniedStage, { recursive: true, force: false });
    await rm(`${deniedStage}.marker`, { force: false });
  }
});
