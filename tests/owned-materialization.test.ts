import assert from 'node:assert/strict';
import test from 'node:test';
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  directoryIdentity,
  OwnedMaterializationJournal,
  type MaterializationReceipt,
  type MaterializationStatus,
} from '../src/desktop/owned-materialization.js';

async function setup() {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  const dataDirectory = path.join(temporaryDirectory, 'userdata');
  await mkdir(dataDirectory);
  const journalBasePath = path.join(dataDirectory, 'owned-materializations.json');
  const journal = new OwnedMaterializationJournal(journalBasePath, temporaryDirectory, { pid: 2147483000, sessionId: 'owner-dead-a' });
  const { operationId, root, targetDirectory } = await journal.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'export' });
  const receipt = await writeCompleteMaterialization(operationId, root, targetDirectory);
  return { temporaryDirectory, journalBasePath, journalPath: journal.getJournalFilePath(), journal, root, targetDirectory, operationId, receipt };
}

async function writeCompleteMaterialization(operationId: string, root: string, targetDirectory: string, workspaceId = 'workspace-a'): Promise<MaterializationReceipt> {
  await mkdir(targetDirectory);
  const receipt: MaterializationReceipt = {
    operationId,
    workspaceId,
    revisionId: 'R3',
    targetDirectory,
    targetIdentity: await directoryIdentity(targetDirectory),
    parentDirectory: root,
    parentIdentity: await directoryIdentity(root),
    completionMarkerPath: `${targetDirectory}.stonemark-materialization.json`,
  };
  await writeFile(receipt.completionMarkerPath, JSON.stringify({
    format: 'stonemark-materialization-complete',
    version: 1,
    ...receipt,
    serviceInstanceId: 'service-a',
    servicePid: 123,
    completedAt: new Date().toISOString(),
  }));
  return receipt;
}

function completeStatus(receipt: MaterializationReceipt): MaterializationStatus {
  return { ...receipt, state: 'complete', message: null };
}

test('只有服务确认完成且身份一致后才ack并清理桌面自有root', async () => {
  const context = await setup();
  try {
    const order: string[] = [];
    const result = await context.journal.finalize(
      context.operationId,
      async () => completeStatus(context.receipt),
      async (_workspaceId, ack) => {
        order.push('ack');
        assert.equal(ack.operationId, context.operationId);
        order.push('ack-complete');
      },
    );
    assert.equal(result, 'cleaned');
    assert.deepEqual(order, ['ack', 'ack-complete']);
    await assert.rejects(readdir(context.root));
    await assert.rejects(readFile(context.journalPath));
  } finally { await rm(context.temporaryDirectory, { recursive: true, force: true }); }
});

test('writing或RPC断开时保留root与journal，重启后完成状态可恢复清理', async () => {
  const context = await setup();
  try {
    const pending = await context.journal.reconcile(
      context.operationId,
      async () => ({
        operationId: context.operationId,
        state: 'writing',
        workspaceId: 'workspace-a', revisionId: 'R3', targetDirectory: null,
        targetIdentity: null, parentDirectory: null, parentIdentity: null, completionMarkerPath: null,
        message: null,
      }),
      async () => { throw new Error('writing期间不应ack'); },
    );
    assert.equal(pending, 'pending');
    await readFile(path.join(context.root, 'revision.stonemark-materialization.json'));

    const disconnected = await context.journal.reconcile(
      context.operationId,
      async () => { throw new Error('连接中断'); },
      async () => { throw new Error('RPC断开时不应ack'); },
    );
    assert.equal(disconnected, 'pending');

    const restarted = new OwnedMaterializationJournal(context.journalBasePath, context.temporaryDirectory);
    let acknowledged = false;
    const recovered = await restarted.recover(
      'workspace-a',
      async () => completeStatus(context.receipt),
      async () => { acknowledged = true; },
    );
    assert.equal(acknowledged, true);
    assert.deepEqual(recovered, [{ operationId: context.operationId, result: 'cleaned' }]);
    await assert.rejects(readdir(context.root));
  } finally { await rm(context.temporaryDirectory, { recursive: true, force: true }); }
});

test('failed或其他工作区的恢复请求不会清理登记目录', async () => {
  const context = await setup();
  try {
    let queried = false;
    const otherWorkspace = await context.journal.recover(
      'workspace-other',
      async () => { queried = true; throw new Error('不得查询其他工作区操作'); },
      async () => { throw new Error('失败物化不得ack'); },
    );
    assert.deepEqual(otherWorkspace, []);
    assert.equal(queried, false);

    const failed = await context.journal.finalize(
      context.operationId,
      async () => ({
        operationId: context.operationId, state: 'failed', workspaceId: 'workspace-a', revisionId: 'R3',
        targetDirectory: context.targetDirectory, targetIdentity: context.receipt.targetIdentity,
        parentDirectory: context.root, parentIdentity: context.receipt.parentIdentity,
        completionMarkerPath: null, message: '复制失败',
      }),
      async () => { throw new Error('失败物化不得ack'); },
    );
    assert.equal(failed, 'pending');
    await readFile(context.receipt.completionMarkerPath);
  } finally { await rm(context.temporaryDirectory, { recursive: true, force: true }); }
});

test('ack响应丢失后以已持久化完成回执恢复，并拒绝替换过的root身份', async () => {
  const context = await setup();
  try {
    const first = await context.journal.finalize(
      context.operationId,
      async () => completeStatus(context.receipt),
      async () => {
        await rm(context.receipt.completionMarkerPath);
        throw new Error('ack回包丢失');
      },
    );
    assert.equal(first, 'pending');
    const restarted = new OwnedMaterializationJournal(context.journalBasePath, context.temporaryDirectory);
    const recovered = await restarted.recover(
      'workspace-a',
      async () => ({
        operationId: context.operationId,
        state: 'notFound',
        workspaceId: null, revisionId: null, targetDirectory: null,
        targetIdentity: null, parentDirectory: null, parentIdentity: null, completionMarkerPath: null,
        message: null,
      }),
      async () => { throw new Error('已ack的回执不应再ack'); },
    );
    assert.deepEqual(recovered, [{ operationId: context.operationId, result: 'cleaned' }]);
    await assert.rejects(readdir(context.root));
  } finally { await rm(context.temporaryDirectory, { recursive: true, force: true }); }
});

test('服务报完成但桌面root身份已被替换时不删除新目录', async () => {
  const context = await setup();
  try {
    await rm(context.root, { recursive: true, force: false });
    await mkdir(context.root);
    await mkdir(context.targetDirectory);
    await writeFile(context.receipt.completionMarkerPath, JSON.stringify({
      format: 'stonemark-materialization-complete', version: 1, ...context.receipt,
      serviceInstanceId: 'service-a', servicePid: 123, completedAt: new Date().toISOString(),
    }));
    let acked = false;
    const result = await context.journal.finalize(
      context.operationId,
      async () => completeStatus(context.receipt),
      async () => { acked = true; },
    );
    assert.equal(result, 'identity-changed');
    assert.equal(acked, false);
    await readFile(context.receipt.completionMarkerPath);
  } finally { await rm(context.temporaryDirectory, { recursive: true, force: true }); }
});

test('拒绝登记非本应用前缀或越出临时根的路径', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  try {
    const journal = new OwnedMaterializationJournal(path.join(temporaryDirectory, 'journal.json'), temporaryDirectory);
    const ordinary = await mkdtemp(path.join(temporaryDirectory, 'ordinary-'));
    await assert.rejects(journal.register({ workspaceId: 'workspace-a', revisionId: 'R3', root: ordinary, targetDirectory: path.join(ordinary, 'revision') }), /不属于本应用/);
    const owned = await mkdtemp(path.join(temporaryDirectory, 'stonemark-prototype-inspect-'));
    await assert.rejects(journal.register({ workspaceId: 'workspace-a', revisionId: 'R3', root: owned, targetDirectory: path.join(temporaryDirectory, 'revision') }), /不属于登记的临时目录/);
  } finally { await rm(temporaryDirectory, { recursive: true, force: true }); }
});

test('复用共享ID契约接受中文工作区完成回执并清理，拒绝不合法ID', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  const dataDirectory = path.join(temporaryDirectory, 'userdata');
  await mkdir(dataDirectory);
  try {
    const journal = new OwnedMaterializationJournal(
      path.join(dataDirectory, 'owned-materializations.json'),
      temporaryDirectory,
      { pid: 2147483000, sessionId: 'owner-dead-zh' },
    );
    const created = await journal.create({ workspaceId: '工作区-甲', revisionId: 'R3', kind: 'export' });
    const receipt = await writeCompleteMaterialization(created.operationId, created.root, created.targetDirectory, '工作区-甲');
    let ackWorkspaceId: string | undefined;
    const result = await journal.finalize(
      created.operationId,
      async workspaceId => {
        assert.equal(workspaceId, '工作区-甲');
        return completeStatus(receipt);
      },
      async workspaceId => { ackWorkspaceId = workspaceId; },
    );
    assert.equal(result, 'cleaned');
    assert.equal(ackWorkspaceId, '工作区-甲');
    await assert.rejects(readdir(created.root));

    const before = await readdir(temporaryDirectory);
    await assert.rejects(
      journal.create({ workspaceId: '无效/标识', revisionId: 'R3', kind: 'inspect' }),
      /物化清理登记身份无效/,
    );
    assert.deepEqual(await readdir(temporaryDirectory), before);
  } finally { await rm(temporaryDirectory, { recursive: true, force: true }); }
});

test('其他仍存活桌面owner正在使用完成目录时不会被当前桌面回收', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  const dataDirectory = path.join(temporaryDirectory, 'userdata');
  await mkdir(dataDirectory);
  try {
    const base = path.join(dataDirectory, 'owned-materializations.json');
    const firstDesktop = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: process.pid, sessionId: 'desktop-reader-a' });
    const { operationId, root, targetDirectory } = await firstDesktop.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'export' });
    const receipt = await writeCompleteMaterialization(operationId, root, targetDirectory);
    const ownRecovery = await firstDesktop.recover('workspace-a', async () => { throw new Error('活动导出不能查询状态或回收'); }, async () => undefined);
    assert.deepEqual(ownRecovery, []);
    const secondDesktop = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: process.pid, sessionId: 'desktop-reader-b' });
    const recovered = await secondDesktop.recover('workspace-a', async () => completeStatus(receipt), async () => { throw new Error('存活owner仍使用root，不应ack'); });
    assert.deepEqual(recovered, []);
    await readFile(receipt.completionMarkerPath);
  } finally { await rm(temporaryDirectory, { recursive: true, force: true }); }
});

test('每个desktop session使用独立journal，并发登记不会互相覆盖', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  const dataDirectory = path.join(temporaryDirectory, 'userdata');
  await mkdir(dataDirectory);
  try {
    const base = path.join(dataDirectory, 'owned-materializations.json');
    const first = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: process.pid, sessionId: 'desktop-concurrent-a' });
    const second = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: process.pid, sessionId: 'desktop-concurrent-b' });
    const [left, right] = await Promise.all([
      first.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'export' }),
      second.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'inspect' }),
    ]);
    assert.notEqual(first.getJournalFilePath(), second.getJournalFilePath());
    assert.notEqual(left.operationId, right.operationId);
    const leftJournal = JSON.parse(await readFile(first.getJournalFilePath(), 'utf8')) as { entries: unknown[] };
    const rightJournal = JSON.parse(await readFile(second.getJournalFilePath(), 'utf8')) as { entries: unknown[] };
    assert.equal(leftJournal.entries.length, 1);
    assert.equal(rightJournal.entries.length, 1);
    const recovery = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: process.pid, sessionId: 'desktop-reader-c' });
    const recovered = await recovery.recover('workspace-a', async () => { throw new Error('活跃桌面目录不能被查询或回收'); }, async () => undefined);
    assert.deepEqual(recovered, []);
    assert.equal((await lstat(left.root)).isDirectory(), true); // root仍由各自handler持有
    assert.equal((await lstat(right.root)).isDirectory(), true);
  } finally { await rm(temporaryDirectory, { recursive: true, force: true }); }
});

test('服务失败或未登记且root为空时仅删除空目录，含内容或身份变化时保留', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  try {
    const journal = new OwnedMaterializationJournal(path.join(temporaryDirectory, 'userdata', 'owned-materializations.json'), temporaryDirectory);
    const failedEmpty = await journal.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'inspect' });
    const failedEmptyResult = await journal.finalize(failedEmpty.operationId, async () => ({
      operationId: failedEmpty.operationId, state: 'failed', workspaceId: 'workspace-a', revisionId: 'R3',
      targetDirectory: failedEmpty.targetDirectory, targetIdentity: null, parentDirectory: failedEmpty.root,
      parentIdentity: await directoryIdentity(failedEmpty.root), completionMarkerPath: null, message: '物化失败且已停止写入',
    }), async () => { throw new Error('failed空目录不应ack'); });
    assert.equal(failedEmptyResult, 'cleaned');
    await assert.rejects(readdir(failedEmpty.root));

    const empty = await journal.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'inspect' });
    const emptyResult = await journal.finalize(empty.operationId, async () => ({
      operationId: empty.operationId, state: 'notFound', workspaceId: null, revisionId: null, targetDirectory: null,
      targetIdentity: null, parentDirectory: null, parentIdentity: null, completionMarkerPath: null, message: null,
    }), async () => { throw new Error('notFound空目录不应ack'); });
    assert.equal(emptyResult, 'cleaned');
    await assert.rejects(readFile(empty.root));

    const nonempty = await journal.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'export' });
    await writeFile(path.join(nonempty.root, 'partial.zip'), '保留部分输出供后续检查');
    const failedResult = await journal.finalize(nonempty.operationId, async () => ({
      operationId: nonempty.operationId, state: 'failed', workspaceId: 'workspace-a', revisionId: 'R3',
      targetDirectory: nonempty.targetDirectory, targetIdentity: null, parentDirectory: nonempty.root,
      parentIdentity: await directoryIdentity(nonempty.root), completionMarkerPath: null, message: '服务已停止写入',
    }), async () => { throw new Error('failed不应ack'); });
    assert.equal(failedResult, 'pending');
    assert.equal(await readFile(path.join(nonempty.root, 'partial.zip'), 'utf8'), '保留部分输出供后续检查');
  } finally { await rm(temporaryDirectory, { recursive: true, force: true }); }
});

test('明确退出owner的journal可恢复，但同名替换目录仍不会删除', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-owned-test-'));
  const dataDirectory = path.join(temporaryDirectory, 'userdata');
  await mkdir(dataDirectory);
  try {
    const base = path.join(dataDirectory, 'owned-materializations.json');
    const deadOwner = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: 2147483000, sessionId: 'desktop-dead-owner' });
    const created = await deadOwner.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'export' });
    const receipt = await writeCompleteMaterialization(created.operationId, created.root, created.targetDirectory);
    const current = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: process.pid, sessionId: 'desktop-current-owner' });
    const recovered = await current.recover('workspace-a', async () => completeStatus(receipt), async () => undefined);
    assert.deepEqual(recovered, [{ operationId: created.operationId, result: 'cleaned' }]);
    await assert.rejects(readdir(created.root));

    const nextDeadOwner = new OwnedMaterializationJournal(base, temporaryDirectory, { pid: 2147483000, sessionId: 'desktop-dead-owner-2' });
    const changed = await nextDeadOwner.create({ workspaceId: 'workspace-a', revisionId: 'R3', kind: 'inspect' });
    await rm(changed.root, { recursive: true, force: false });
    await mkdir(changed.root);
    const protectedResult = await current.recover('workspace-a', async () => ({
      operationId: changed.operationId, state: 'notFound', workspaceId: null, revisionId: null, targetDirectory: null,
      targetIdentity: null, parentDirectory: null, parentIdentity: null, completionMarkerPath: null, message: null,
    }), async () => undefined);
    assert.deepEqual(protectedResult, [{ operationId: changed.operationId, result: 'identity-changed' }]);
    assert.equal((await lstat(changed.root)).isDirectory(), true);
  } finally { await rm(temporaryDirectory, { recursive: true, force: true }); }
});
