import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import { aiHostRunPayloadSchema } from '../src/contracts/ai-hosts.js';
import { validateTransferTables } from '../src/workspace-service/transfer-validator.js';
import type { BatchAttempt, ReviewSubmit } from '../src/contracts/index.js';
import type { ReviewDraftPayload } from '../src/contracts/review-drafts.js';
import type { AIHostRunCreateInput } from '../src/contracts/ai-hosts.js';

const root = resolve('.artifacts/d12');
const workspaceId = 'ws-d12';
const project = {
  schemaVersion: 1 as const,
  projectId: 'd12-project',
  name: 'D12 宿主运行样例',
  entryPageId: 'orders.detail',
  modules: [{ id: 'orders', directory: '订单 模块', pages: [{ id: 'orders.detail', path: 'detail.html', name: '订单详情' }] }],
};

function createDirectory(): string {
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, 'case-'));
}

function cleanDirectory(directory: string): void {
  const absolute = realpathSync(directory);
  const relativePath = relative(realpathSync(root), absolute);
  const parentPrefix = `..${process.platform === 'win32' ? '\\' : '/'}`;
  if (!relativePath || relativePath === '..' || relativePath.startsWith(parentPrefix) || isAbsolute(relativePath)) {
    throw new Error('拒绝清理 D12 目录之外的路径');
  }
  rmSync(absolute, { recursive: true, force: true });
}

function revisionContentHash(files: Array<{ path: string; sha256: string; sizeBytes: number }>): string {
  const hash = createHash('sha256').update('stonemark-revision-v1\0');
  for (const file of [...files].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)) {
    hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
  }
  return hash.digest('hex');
}

function setup(db: WorkspaceDatabase, host: 'codex' | 'claude-code' | 'dsh' = 'codex', count = 1) {
  const files = [{ path: '订单 模块/detail.html', sha256: 'a'.repeat(64), sizeBytes: 10 }];
  db.publishRevision({
    project,
    contentSha256: revisionContentHash(files),
    files,
  });
  const items = [];
  for (let index = 0; index < count; index++) {
    const reviewId = `review-${index + 1}`;
    const evidenceId = `evidence-${index + 1}`;
    db.referenceObject(evidenceId, { sha256: String(index + 2).repeat(64), sizeBytes: 20 });
    const draft: ReviewDraftPayload = {
      reviewId,
      evidence: {
        evidenceId,
        workspaceId,
        revisionId: 'R1',
        pageId: 'orders.detail',
        path: '订单 模块/detail.html',
        screenshot: evidenceId,
        target: { kind: 'element', stonemarkId: 'orders.submit' },
        viewport: { width: 1280, height: 720 },
        scroll: { x: 0, y: 0 },
        capturedAt: '2026-11-18T00:00:00.000Z',
      },
      fields: { expected: '应显示结果', actual: '没有结果', severity: 'normal', reproduction: '点击提交' },
      attachments: [],
    };
    const saved = db.saveReviewDraft(draft, null);
    items.push({ reviewId, version: saved.version });
  }
  return db.createFeedbackBatch({ requestId: `batch-request-${host}`, host, items });
}

function createRun(batchId: string, overrides: Partial<AIHostRunCreateInput> = {}): AIHostRunCreateInput {
  return {
    runId: 'run-d12-one',
    requestId: 'run-request-one',
    batchId,
    host: 'codex',
    sourceDirectory: 'E:\\项目 样例\\orders',
    ...overrides,
  };
}

function submitReports(
  db: WorkspaceDatabase,
  batchId: string,
  attempt: BatchAttempt,
  items: ReviewSubmit['items'],
  finishAttempt = false,
  requestId = `submit-${attempt.attemptId}`,
) {
  return db.submitFeedbackFix({
    workspaceId,
    batchId,
    attemptId: attempt.attemptId,
    requestId,
    items,
    finishAttempt,
  });
}

function blockedReport(reviewId: string) {
  return { reviewId, result: 'blocked' as const, note: '本轮无法处理', reason: '测试夹具阻塞' };
}

function readTransferTables(db: WorkspaceDatabase): Record<string, unknown[]> {
  const rawDb = (db as unknown as { db: DatabaseSync }).db;
  const names = [
    'workspace_meta', 'batches', 'attempts', 'objects', 'evidence_objects', 'revisions', 'revision_files', 'demo_baseline',
    'review_drafts', 'feedback_batches', 'review_issues', 'feedback_events', 'feedback_submissions', 'recorded_flows',
    'replay_runs', 'published_flows', 'published_review_targets', 'ai_host_configurations', 'ai_host_runs', 'workspace_settings',
  ];
  return Object.fromEntries(names.map(name => [name, rawDb.prepare(`SELECT * FROM ${name}`).all()]));
}

test('D12 配置三宿主 CAS、幂等和严格字段', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const config = { host: 'codex' as const, command: null, args: ['--profile', '中文 工作区'], provider: 'OpenAI', model: '模型 A' };
    assert.equal(db.getAIHostConfiguration('codex'), null);
    const first = db.saveAIHostConfiguration(config, null);
    assert.equal(first.version, 1);
    assert.equal(db.saveAIHostConfiguration(config, 0).version, 1);
    assert.throws(() => db!.saveAIHostConfiguration({ ...config, model: '模型 B' }, null), { code: 'AI_HOST_CONFIG_CONFLICT' });
    assert.throws(() => db!.saveAIHostConfiguration({ ...config, apiKey: '禁止' } as never, 1), { code: 'INVALID_AI_HOST_CONFIG' });
    const updated = db.saveAIHostConfiguration({ ...config, host: 'dsh', command: 'node' }, null);
    assert.equal(updated.host, 'dsh');
    const agy = db.saveAIHostConfiguration({ ...config, host: 'antigravity', command: null, provider: null, model: 'pro' }, null);
    assert.equal(agy.host, 'antigravity');
    assert.equal(db.getAIHostConfiguration('antigravity')?.model, 'pro');
    assert.equal(db.getAIHostConfiguration('claude-code'), null);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 run 创建幂等且不领取评审，工作区并发只能存在一个非终态运行', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db, 'codex', 2);
    const input = createRun(batch.batchId);
    const created = db.createAIHostRun(input);
    assert.equal(created.created, true);
    assert.equal(created.run.claimRequestId, input.requestId);
    assert.equal(created.run.status, 'starting');
    assert.equal(created.run.startedAt.length > 0, true);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt, null);
    assert.deepEqual(db.createAIHostRun(input), { ...created, created: false });
    assert.throws(() => db!.createAIHostRun({ ...input, sourceDirectory: 'E:\\其它项目' }), { code: 'AI_HOST_REQUEST_CONFLICT' });
    assert.throws(() => db!.createAIHostRun(createRun(batch.batchId, { runId: 'run-duplicate-request', requestId: 'run-request-two' })), { code: 'AI_HOST_RUN_ACTIVE' });
    assert.equal(db.listAIHostRuns(0, batch.batchId).items[0]?.runId, input.runId);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 有效尝试、错误批次宿主和无效续接均阻止启动', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const codex = setup(db, 'codex');
    assert.throws(() => db!.createAIHostRun(createRun(codex.batchId, { host: 'dsh' })), { code: 'AI_HOST_BATCH_UNAVAILABLE' });
    const attempt = db.claimBatch(codex.batchId, 'external-request');
    assert.equal(attempt.status, 'active');
    assert.throws(() => db!.createAIHostRun(createRun(codex.batchId, { runId: 'run-active-attempt', requestId: 'request-active-attempt', host: 'codex' })), { code: 'AI_HOST_ATTEMPT_ACTIVE' });
    db.finishAttempt(codex.batchId, attempt.attemptId);
    assert.throws(() => db!.createAIHostRun(createRun(codex.batchId, { runId: 'run-wrong-previous', requestId: 'request-wrong-previous', host: 'codex', previousRunId: 'missing-run' })), { code: 'AI_HOST_PREVIOUS_RUN_INVALID' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 状态 CAS、会话不可换、终态不可复活且旧终态可幂等续接', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const running = db.updateAIHostRun({ runId: created.runId, expectedVersion: 1, patch: { status: 'running', sessionId: 'session-中 文', pid: 1234 } });
    assert.equal(running.version, 2);
    assert.throws(() => db!.updateAIHostRun({ runId: created.runId, expectedVersion: 2, patch: { sessionId: 'other-session' } }), { code: 'AI_HOST_RUN_CONFLICT' });
    const terminal = db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: 2, status: 'failed', message: '退出码非零', exitCode: 1 });
    assert.equal(terminal.finishedAt !== null, true);
    assert.equal(terminal.exitConfirmation, undefined);
    assert.equal(db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: 2, status: 'failed', message: '退出码非零', exitCode: 1 }).version, terminal.version);
    assert.throws(() => db!.updateAIHostRun({ runId: created.runId, expectedVersion: terminal.version, patch: { status: 'running' } }), { code: 'AI_HOST_RUN_CONFLICT' });
    const resumed = db.createAIHostRun(createRun(batch.batchId, { runId: 'run-d12-resumed', requestId: 'run-request-resumed', previousRunId: created.runId }));
    assert.equal(resumed.run.previousRunId, created.runId);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 服务重开把非终态标记 unknown 并继续占位；只结束自己精确匹配的尝试', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db, 'codex', 2);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    db.close();
    db = new WorkspaceDatabase(directory, workspaceId);
    assert.equal(db.getAIHostRun(created.runId)?.status, 'starting');
    assert.equal(db.recoverInterruptedAIHostRuns(), 1);
    assert.equal(db.getAIHostRun(created.runId)?.status, 'unknown');
    assert.throws(() => db!.createAIHostRun(createRun(batch.batchId, { runId: 'run-after-recovery', requestId: 'request-after-recovery' })), { code: 'AI_HOST_RUN_ACTIVE' });
    const otherAttempt = db.claimBatch(batch.batchId, 'different-external-request');
    const stopped = db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: 2, status: 'stopped', message: '已人工确认宿主退出', exitCode: null });
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.exitConfirmation, undefined);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt?.claimRequestId, 'different-external-request');
    db.finishAttempt(batch.batchId, otherAttempt.attemptId);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 匹配的领取及全量处理回报才允许宿主运行成功', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const attempt = db.claimBatch(batch.batchId, created.claimRequestId);
    assert.equal(attempt.claimRequestId, created.requestId);
    db.updateAIHostRun({ runId: created.runId, expectedVersion: 1, patch: { status: 'running', sessionId: 'session-matching' } });
    submitReports(db, batch.batchId, attempt, [blockedReport('review-1')], true);
    const run = db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: 2, status: 'succeeded', message: '已完成', exitCode: 0 });
    assert.equal(run.status, 'succeeded');
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt, null);
    assert.equal(db.getReviewIssue('review-1')?.item.status, 'continuable');
    assert.equal(run.exitConfirmation, undefined);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 没有对应领取时将原始 succeeded 降级并保留退出码和幂等确认', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const input = { runId: created.runId, expectedVersion: created.version, status: 'succeeded' as const, message: '宿主正常退出', exitCode: 0 };
    const result = db.confirmAIHostRunExit(input);
    assert.equal(result.status, 'failed');
    assert.equal(result.exitCode, 0);
    assert.match(result.message, /没有匹配的批次领取记录/);
    assert.deepEqual(result.exitConfirmation, { status: 'succeeded', message: '宿主正常退出', exitCode: 0 });
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt, null);
    assert.equal(db.confirmAIHostRunExit(input).version, result.version);

    db.close();
    db = new WorkspaceDatabase(directory, workspaceId);
    assert.equal(db.confirmAIHostRunExit(input).version, result.version);
    const transferred = validateTransferTables(readTransferTables(db), workspaceId);
    assert.equal(transferred.tables.ai_host_runs?.length, 1);
    assert.throws(() => db!.confirmAIHostRunExit({ ...input, message: '不同的原始退出消息' }), { code: 'AI_HOST_RUN_CONFLICT' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 只有领取没有回报时不能报告成功，结束后未处理问题可继续', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const attempt = db.claimBatch(batch.batchId, created.claimRequestId);
    const result = db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: created.version, status: 'succeeded', message: '宿主正常退出', exitCode: 0 });
    assert.equal(result.status, 'failed');
    assert.equal(result.exitCode, 0);
    assert.match(result.message, /1\/1 项缺少本轮处理回报/);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt, null);
    assert.equal(db.getReviewIssue('review-1')?.item.status, 'continuable');
    const attemptRow = (db as unknown as { db: DatabaseSync }).db.prepare('SELECT status FROM attempts WHERE attempt_id=?').get(attempt.attemptId) as { status: string };
    assert.equal(attemptRow.status, 'finished');
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 提前结束领取不能单独作为成功凭据', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const attempt = db.claimBatch(batch.batchId, created.claimRequestId);
    db.finishAttempt(batch.batchId, attempt.attemptId);
    const result = db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: created.version, status: 'succeeded', message: '提前结束后正常退出', exitCode: 0 });
    assert.equal(result.status, 'failed');
    assert.match(result.message, /1\/1 项缺少本轮处理回报/);
    assert.equal(db.getReviewIssue('review-1')?.item.status, 'continuable');
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 部分回报降级 succeeded 并保留尚未处理项目', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db, 'codex', 2);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const attempt = db.claimBatch(batch.batchId, created.claimRequestId);
    submitReports(db, batch.batchId, attempt, [blockedReport('review-1')]);
    const result = db.confirmAIHostRunExit({ runId: created.runId, expectedVersion: created.version, status: 'succeeded', message: '进程退出码为零', exitCode: 0 });
    assert.equal(result.status, 'failed');
    assert.equal(result.exitCode, 0);
    assert.match(result.message, /1\/2 项缺少本轮处理回报/);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt, null);
    assert.equal(db.getReviewIssue('review-1')?.item.status, 'continuable');
    assert.equal(db.getReviewIssue('review-2')?.item.status, 'continuable');
    assert.equal(db.getReviewIssue('review-1')?.item.report?.result, 'blocked');
    assert.equal(db.getReviewIssue('review-2')?.item.report, null);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 其它 attempt 的历史回报不能满足当前 run 的成功条件', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const firstInput = createRun(batch.batchId);
    const first = db.createAIHostRun(firstInput).run;
    const firstAttempt = db.claimBatch(batch.batchId, first.claimRequestId);
    submitReports(db, batch.batchId, firstAttempt, [blockedReport('review-1')], true, 'submit-first-attempt');
    db.confirmAIHostRunExit({ runId: first.runId, expectedVersion: first.version, status: 'failed', message: '首轮任务结束', exitCode: 1 });

    const secondInput = createRun(batch.batchId, { runId: 'run-d12-second', requestId: 'run-request-second' });
    const second = db.createAIHostRun(secondInput).run;
    const secondAttempt = db.claimBatch(batch.batchId, second.claimRequestId);
    assert.equal(secondAttempt.itemIds.includes('review-1'), true);
    const result = db.confirmAIHostRunExit({ runId: second.runId, expectedVersion: second.version, status: 'succeeded', message: '第二轮正常退出', exitCode: 0 });
    assert.equal(result.status, 'failed');
    assert.match(result.message, /1\/1 项缺少本轮处理回报/);
    const rawDb = (db as unknown as { db: DatabaseSync }).db;
    const oldEvents = rawDb.prepare("SELECT COUNT(*) AS count FROM feedback_events WHERE attempt_id=? AND kind LIKE 'report-%'").get(firstAttempt.attemptId) as { count: number };
    const currentEvents = rawDb.prepare("SELECT COUNT(*) AS count FROM feedback_events WHERE attempt_id=? AND kind LIKE 'report-%'").get(secondAttempt.attemptId) as { count: number };
    assert.equal(oldEvents.count > 0, true);
    assert.equal(currentEvents.count, 0);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 全部项目真实回报可成功，确认原文在重开后幂等且冲突仍拒绝', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db, 'codex', 4);
    const created = db.createAIHostRun(createRun(batch.batchId)).run;
    const attempt = db.claimBatch(batch.batchId, created.claimRequestId);
    const revisionFiles = [{ path: '订单 模块/detail.html', sha256: 'f'.repeat(64), sizeBytes: 12 }];
    db.publishRevision({
      project,
      contentSha256: revisionContentHash(revisionFiles),
      files: revisionFiles,
    });
    submitReports(db, batch.batchId, attempt, [
      { reviewId: 'review-1', result: 'fixed', note: '已修复', targetCheck: { checkedRevisionId: 'R1', evidenceRevisionId: 'R1', targetRevisionId: 'R1', outcome: 'unique', rationale: '原定位唯一' }, retestMethod: '重新打开详情', changes: [{ path: '订单 模块/detail.html', state: 'present', sha256: 'f'.repeat(64) }] },
      { reviewId: 'review-2', result: 'noChange', note: '确认无需更改', targetCheck: { checkedRevisionId: 'R1', evidenceRevisionId: 'R1', targetRevisionId: 'R1', outcome: 'manuallyConfirmed', rationale: '核对原页面' }, retestMethod: '重新核对页面', checkedFiles: [{ path: '订单 模块/detail.html', sha256: 'a'.repeat(64) }] },
      blockedReport('review-3'),
      { reviewId: 'review-4', result: 'needsRelocation', note: '等待重新定位', reason: 'missing', evidenceRevisionId: 'R1' },
    ], true, 'submit-all-four-reports');
    const rawDb = (db as unknown as { db: DatabaseSync }).db;
    const attemptRow = rawDb.prepare('SELECT payload,status FROM attempts WHERE attempt_id=?').get(attempt.attemptId) as { payload: string; status: string };
    assert.equal(attemptRow.status, 'finished');
    const finishedPayload = { ...JSON.parse(attemptRow.payload) as BatchAttempt, status: 'finished' as const };
    rawDb.prepare('UPDATE attempts SET payload=? WHERE attempt_id=?').run(JSON.stringify(finishedPayload), attempt.attemptId);
    const confirmation = { runId: created.runId, expectedVersion: created.version, status: 'succeeded' as const, message: '宿主处理完成', exitCode: 0 };
    const result = db.confirmAIHostRunExit(confirmation);
    assert.equal(result.status, 'succeeded');
    assert.equal(result.exitCode, 0);
    assert.equal(result.exitConfirmation, undefined);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.attempt, null);

    db.close();
    db = new WorkspaceDatabase(directory, workspaceId);
    const reopened = db.getAIHostRun(created.runId);
    assert.equal(reopened?.status, 'succeeded');
    assert.ok(reopened);
    const { version: _version, updatedAt: _updatedAt, ...persistedPayload } = reopened;
    assert.deepEqual(aiHostRunPayloadSchema.parse(persistedPayload), persistedPayload);
    const transferred = validateTransferTables(readTransferTables(db), workspaceId);
    assert.equal(transferred.tables.ai_host_runs?.length, 1);
    assert.equal(db.confirmAIHostRunExit(confirmation).version, result.version);
    assert.throws(() => db!.confirmAIHostRunExit({ ...confirmation, exitCode: 9 }), { code: 'AI_HOST_RUN_CONFLICT' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 读取时拒绝损坏的运行与配置存储', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const run = db.createAIHostRun(createRun(batch.batchId)).run;
    const rawDb = (db as unknown as { db: DatabaseSync }).db;
    rawDb.prepare('UPDATE ai_host_runs SET payload=? WHERE run_id=?').run('{"status":"unexpected"}', run.runId);
    assert.throws(() => db!.getAIHostRun(run.runId), { code: 'INVALID_AI_HOST_RUN' });

    db.saveAIHostConfiguration({ host: 'codex', command: null, args: [], provider: null, model: null }, null);
    rawDb.prepare('UPDATE ai_host_configurations SET payload=? WHERE host=?').run('{"args":"invalid"}', 'codex');
    assert.throws(() => db!.getAIHostConfiguration('codex'), { code: 'INVALID_AI_HOST_CONFIG' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 V7 升级保留 D11 草稿和发布数据', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  let raw: DatabaseSync | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db);
    const draft = db.getReviewDraft('review-1');
    assert.ok(draft);
    db.createAIHostRun(createRun(batch.batchId));
    db.close();
    db = undefined;

    raw = new DatabaseSync(join(directory, 'reviews.sqlite3'));
    raw.exec('DROP TABLE ai_host_runs; DROP TABLE ai_host_configurations; PRAGMA user_version=7');
    raw.close();
    raw = undefined;

    db = new WorkspaceDatabase(directory, workspaceId);
    assert.equal(db.getReviewDraft('review-1')?.version, 1);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.items[0]?.reviewId, 'review-1');
    assert.equal(db.listAIHostRuns().items.length, 0);
  } finally {
    raw?.close();
    db?.close();
    cleanDirectory(directory);
  }
});

test('D12 降级退出保留宿主实质输出摘要、忽略通用文案并限制在 4000 字符内', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    const batch = setup(db, 'codex', 2);

    // 1. 无匹配领取且包含实质摘要（带通用前缀）
    const runNoClaim = db.createAIHostRun(createRun(batch.batchId, { runId: 'run-diag-no-claim', requestId: 'req-diag-no-claim' })).run;
    const noClaimInput = {
      runId: runNoClaim.runId,
      expectedVersion: runNoClaim.version,
      status: 'succeeded' as const,
      message: 'Antigravity 已完成任务；输出摘要：未检测到 stonemark MCP 服务',
      exitCode: 0,
    };
    const noClaimResult = db.confirmAIHostRunExit(noClaimInput);
    assert.equal(noClaimResult.status, 'failed');
    assert.match(noClaimResult.message, /^宿主已退出（退出码 0）。本轮没有匹配的批次领取记录。/);
    assert.match(noClaimResult.message, /输出摘要：未检测到 stonemark MCP 服务/);
    assert.doesNotMatch(noClaimResult.message, /Antigravity 已完成任务/);
    assert.deepEqual(noClaimResult.exitConfirmation, {
      status: 'succeeded',
      message: noClaimInput.message,
      exitCode: 0,
    });
    assert.equal(db.confirmAIHostRunExit(noClaimInput).version, noClaimResult.version);

    // 2. 缺少本轮回报且包含实质摘要
    const runMissingReport = db.createAIHostRun(createRun(batch.batchId, { runId: 'run-diag-missing', requestId: 'req-diag-missing' })).run;
    const attempt = db.claimBatch(batch.batchId, runMissingReport.claimRequestId);
    submitReports(db, batch.batchId, attempt, [blockedReport('review-1')], false, 'submit-diag-missing');
    const missingResult = db.confirmAIHostRunExit({
      runId: runMissingReport.runId,
      expectedVersion: runMissingReport.version,
      status: 'succeeded',
      message: '输出摘要：第 2 项等待人工确认',
      exitCode: 0,
    });
    assert.equal(missingResult.status, 'failed');
    assert.match(missingResult.message, /^宿主已退出（退出码 0）。本轮有 1\/2 项缺少本轮处理回报。可从原批次继续。/);
    assert.match(missingResult.message, /输出摘要：第 2 项等待人工确认/);

    // 3. 默认通用文案不重复附加
    const genericMessages = [
      '宿主已正常退出',
      'Antigravity 已完成任务',
      'Codex 已完成任务',
      'Claude 已完成任务',
      'DSH 已完成任务',
    ];
    for (const [index, genericMessage] of genericMessages.entries()) {
      const genericRun = db.createAIHostRun(createRun(batch.batchId, {
        runId: `run-diag-generic-${index}`,
        requestId: `req-diag-generic-${index}`,
      })).run;
      const genericResult = db.confirmAIHostRunExit({
        runId: genericRun.runId,
        expectedVersion: genericRun.version,
        status: 'succeeded',
        message: genericMessage,
        exitCode: 0,
      });
      assert.equal(genericResult.status, 'failed');
      assert.equal(genericResult.message, '宿主已退出（退出码 0）。本轮没有匹配的批次领取记录。');
    }

    // 4. 超长实质内容截断到 4000 字符以内，匹配 contract schema
    const longRun = db.createAIHostRun(createRun(batch.batchId, { runId: 'run-diag-long', requestId: 'req-diag-long' })).run;
    const longMessage = `输出摘要：${'测'.repeat(3995)}`;
    assert.equal(longMessage.length, 4000);
    const longResult = db.confirmAIHostRunExit({
      runId: longRun.runId,
      expectedVersion: longRun.version,
      status: 'succeeded',
      message: longMessage,
      exitCode: 0,
    });
    assert.equal(longResult.status, 'failed');
    assert.ok(longResult.message.length <= 4000);
    assert.match(longResult.message, /^宿主已退出（退出码 0）。本轮没有匹配的批次领取记录。/);
    assert.match(longResult.message, /输出摘要：/);
    const { version: _version, updatedAt: _updatedAt, ...payload } = longResult;
    assert.deepEqual(aiHostRunPayloadSchema.parse(payload), payload);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});
