import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import type { ReviewDraftPayload } from '../src/contracts/review-drafts.js';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRunPayload } from '../src/contracts/replay-runs.js';

const root = resolve('.artifacts/d13');
const workspaceId = 'ws-d13';
const project = {
  schemaVersion: 1 as const,
  projectId: 'd13-project',
  name: 'D13 复验样例',
  entryPageId: 'orders.detail',
  modules: [{ id: 'orders', directory: 'modules/orders', pages: [{ id: 'orders.detail', path: 'detail.html', name: '订单详情' }] }],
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
    throw new Error('拒绝清理 D13 目录之外的路径');
  }
  rmSync(absolute, { recursive: true, force: true });
}

function draft(): ReviewDraftPayload {
  return {
    reviewId: 'review-d13',
    evidence: {
      evidenceId: 'evidence-d13',
      workspaceId,
      revisionId: 'R1',
      path: 'modules/orders/detail.html',
      screenshot: 'evidence-d13',
      target: { kind: 'element', stonemarkId: 'orders.submit' },
      viewport: { width: 1280, height: 720 },
      scroll: { x: 0, y: 100 },
      capturedAt: '2026-11-18T00:00:00.000Z',
    },
    fields: { expected: '显示成功', actual: '没有提示', severity: 'normal', reproduction: '点击提交' },
    attachments: [],
  };
}

function flow(): RecordedFlowPayload {
  return {
    flowId: 'flow-d13',
    workspaceId,
    name: '发布时冻结流程',
    revisionId: 'R1',
    entryPageId: 'orders.detail',
    scenarioId: null,
    viewport: { width: 1280, height: 720 },
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 100,
    steps: [{ stepId: 'step-d13', kind: 'check', pageId: 'orders.detail', expected: { visible: true }, evidenceIds: ['evidence-d13'], offsetMs: 50 }],
  };
}

function run(snapshot: RecordedFlowPayload, sourceBatchId?: string): ReplayRunPayload {
  return {
    runId: sourceBatchId ? `run-${sourceBatchId}` : 'run-local-d13',
    workspaceId,
    flow: snapshot,
    flowVersion: 1,
    ...(sourceBatchId ? { sourceBatchId } : {}),
    revisionId: 'R1',
    mode: 'step',
    status: 'paused',
    startedAt: '2026-11-18T00:00:00.000Z',
    finishedAt: null,
    nextStepIndex: 0,
    results: [],
    error: null,
  };
}

test('D13 指定批次只能启动该批冻结流程，后续本地编辑不替换流程快照', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    db.publishRevision({ project, contentSha256: '1'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'a'.repeat(64), sizeBytes: 12 }] });
    db.referenceObject('evidence-d13', { sha256: 'b'.repeat(64), sizeBytes: 24 });
    const savedDraft = db.saveReviewDraft(draft(), null);
    const savedFlow = db.saveRecordedFlow(flow(), null);
    const batch = db.createFeedbackBatch({ requestId: 'batch-d13', host: 'codex', items: [{ reviewId: savedDraft.reviewId, version: savedDraft.version }] });
    const frozen = db.getPublishedFlow(batch.batchId, savedFlow.flowId)!;
    const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...snapshot } = frozen;

    db.saveRecordedFlow({ ...flow(), name: '后来本地改名' }, savedFlow.version);
    const created = db.saveReplayRun(run(snapshot, batch.batchId), null);
    assert.equal(created.flow.name, '发布时冻结流程');
    assert.equal(created.sourceBatchId, batch.batchId);
    assert.throws(() => db!.saveReplayRun(run(snapshot, 'wrong-batch'), null), { code: 'INVALID_REPLAY_RUN' });
    assert.throws(() => db!.saveReplayRun({ ...run(snapshot, batch.batchId), runId: 'tampered-run', flow: { ...snapshot, name: '篡改快照' } }, null), { code: 'REPLAY_RUN_FLOW_CONFLICT' });

    const localFlow = db.getRecordedFlow(savedFlow.flowId)!;
    const { version: _localVersion, createdAt: _localCreatedAt, updatedAt: _localUpdatedAt, ...localSnapshot } = localFlow;
    assert.throws(() => db!.saveReplayRun({ ...run(localSnapshot), runId: 'local-stale' }, null), { code: 'REPLAY_RUN_FLOW_CONFLICT' });
    const verification = db.getReviewVerification(savedDraft.reviewId, batch.batchId);
    assert.equal(verification?.sourceDraft.fields.expected, '显示成功');
    assert.equal(verification?.flowSummaries[0]?.flowId, savedFlow.flowId);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D13 旧回放载荷不增加 sourceBatchId，未发布上下文只返回已保存草稿', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    db.publishRevision({ project, contentSha256: '1'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'a'.repeat(64), sizeBytes: 12 }] });
    const savedFlow = db.saveRecordedFlow({ ...flow(), steps: [{ stepId: 'local-step', kind: 'check', pageId: 'orders.detail', expected: { visible: true }, offsetMs: 50 }] }, null);
    const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...snapshot } = savedFlow;
    const payload = run(snapshot);
    const saved = db.saveReplayRun(payload, null);
    assert.equal(Object.hasOwn(saved, 'sourceBatchId'), false);
    const context = db.getReviewVerification('missing-review');
    assert.equal(context, null);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D13 指定旧批次保留原报告、修订与证据，不泄漏新批次草稿', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    db.publishRevision({ project, contentSha256: '1'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'a'.repeat(64), sizeBytes: 12 }] });
    db.referenceObject('evidence-d13', { sha256: 'b'.repeat(64), sizeBytes: 24 });
    const firstDraft = db.saveReviewDraft(draft(), null);
    db.saveRecordedFlow(flow(), null);
    const firstBatch = db.createFeedbackBatch({ requestId: 'batch-d13-first', host: 'codex', items: [{ reviewId: firstDraft.reviewId, version: firstDraft.version }] });
    db.addFeedbackComment(firstDraft.reviewId, '旧批次评论一');
    db.publishRevision({ project: { ...project, name: 'D13 R2' }, contentSha256: '2'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'c'.repeat(64), sizeBytes: 12 }] });
    db.setBaseline({ workspaceId, revisionId: 'R2', entryPageId: 'orders.detail', scenarioId: null });
    const attempt = db.claimBatch(firstBatch.batchId, 'claim-d13-first');
    db.submitFeedbackFix({
      workspaceId,
      batchId: firstBatch.batchId,
      attemptId: attempt.attemptId,
      requestId: 'report-d13-first',
      items: [{
        reviewId: firstDraft.reviewId,
        result: 'noChange',
        note: 'R2 核查仍复现',
        targetCheck: { checkedRevisionId: 'R2', evidenceRevisionId: 'R1', targetRevisionId: 'R1', outcome: 'manuallyConfirmed', rationale: '按原截图步骤复核' },
        retestMethod: '重新提交订单',
        checkedFiles: [{ path: 'modules/orders/detail.html', sha256: 'c'.repeat(64) }],
      }],
    });
    db.finishAttempt(firstBatch.batchId, attempt.attemptId);
    db.addFeedbackComment(firstDraft.reviewId, '旧批次评论二');
    assert.throws(() => db!.decideFeedbackIssue(firstDraft.reviewId, 'R2', 'return', '错误批次', 'wrong-batch'), { code: 'REVIEW_BATCH_CONFLICT' });
    assert.throws(() => db!.decideFeedbackIssue(firstDraft.reviewId, 'R2', 'return', '草稿空批次', null), { code: 'REVIEW_BATCH_CONFLICT' });
    assert.equal(db.getReviewIssue(firstDraft.reviewId)?.item.status, 'readyForReview');
    db.decideFeedbackIssue(firstDraft.reviewId, 'R2', 'return', '仍有问题', firstBatch.batchId);
    db.publishRevision({ project: { ...project, name: 'D13 R3' }, contentSha256: '3'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'd'.repeat(64), sizeBytes: 13 }] });
    assert.equal(db.getBaseline()?.revisionId, 'R2');
    const edited = db.getReviewDraft(firstDraft.reviewId)!;
    db.saveReviewDraft({ ...draft(), evidence: edited.evidence, fields: { ...edited.fields, actual: '仅新批次可见的草稿内容' } }, edited.version);
    const secondDraft = db.getReviewDraft(firstDraft.reviewId)!;
    const secondBatch = db.createFeedbackBatch({ requestId: 'batch-d13-second', host: 'dsh', items: [{ reviewId: secondDraft.reviewId, version: secondDraft.version }] });
    db.addFeedbackComment(firstDraft.reviewId, '新批次评论三');

    const oldContext = db.getReviewVerification(firstDraft.reviewId, firstBatch.batchId)!;
    assert.equal(oldContext.sourceDraft.fields.actual, firstDraft.fields.actual);
    assert.equal(oldContext.item?.report?.result, 'noChange');
    assert.equal(oldContext.item?.status, 'returned');
    assert.equal(oldContext.item?.reviewRevisionId, 'R2');
    assert.equal(oldContext.evidenceRevisionId, 'R1');
    assert.equal(oldContext.targetRevisionId, 'R1');
    assert.equal(oldContext.baseRevisionId, 'R2');
    assert.ok(oldContext.history.some(event => event.kind === 'returned' && event.revisionId === 'R2'));
    assert.ok(oldContext.history.some(event => event.message === '旧批次评论一'));
    assert.ok(oldContext.history.some(event => event.message === '旧批次评论二'));
    assert.equal(oldContext.history.some(event => event.message === '新批次评论三'), false);
    assert.equal(oldContext.flowSummaries[0]?.flowId, 'flow-d13');
    assert.notEqual(oldContext.sourceDraft.fields.actual, '仅新批次可见的草稿内容');
    const newContext = db.getReviewVerification(firstDraft.reviewId, secondBatch.batchId)!;
    assert.ok(newContext.history.some(event => event.message === '新批次评论三'));
    assert.equal(newContext.history.some(event => event.message === '旧批次评论一'), false);
    assert.equal(newContext.history.some(event => event.message === '旧批次评论二'), false);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D13 当前批次人工重关联修订不会被旧提交状态倒退', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    db.publishRevision({ project, contentSha256: '1'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'a'.repeat(64), sizeBytes: 12 }] });
    db.referenceObject('evidence-d13', { sha256: 'b'.repeat(64), sizeBytes: 24 });
    const saved = db.saveReviewDraft(draft(), null);
    db.saveRecordedFlow(flow(), null);
    const batch = db.createFeedbackBatch({ requestId: 'batch-d13-relink', host: 'codex', items: [{ reviewId: saved.reviewId, version: saved.version }] });
    const attempt = db.claimBatch(batch.batchId, 'claim-d13-relink');
    db.publishRevision({ project: { ...project, name: 'D13 R2' }, contentSha256: '2'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'c'.repeat(64), sizeBytes: 12 }] });
    db.submitFeedbackFix({
      workspaceId,
      batchId: batch.batchId,
      attemptId: attempt.attemptId,
      requestId: 'report-d13-relink',
      items: [{
        reviewId: saved.reviewId,
        result: 'noChange',
        note: 'R2 已核查',
        targetCheck: { checkedRevisionId: 'R2', evidenceRevisionId: 'R1', targetRevisionId: 'R1', outcome: 'manuallyConfirmed', rationale: '按现场复核' },
        retestMethod: '再次提交',
        checkedFiles: [{ path: 'modules/orders/detail.html', sha256: 'c'.repeat(64) }],
      }],
    });
    db.finishAttempt(batch.batchId, attempt.attemptId);
    db.publishRevision({ project: { ...project, name: 'D13 R3' }, contentSha256: '3'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'd'.repeat(64), sizeBytes: 12 }] });
    const linked = db.resolveFeedbackRevision(saved.reviewId, 'R3', '人工选择 R3', batch.batchId);
    assert.equal(linked.status, 'readyForReview');
    const context = db.getReviewVerification(saved.reviewId, batch.batchId)!;
    assert.equal(context.item?.status, 'readyForReview');
    assert.equal(context.item?.reviewRevisionId, 'R3');
    assert.equal(context.reviewRevisionId, 'R3');
    assert.deepEqual(context.history.filter(event => event.kind === 'revision-linked').map(event => event.revisionId), ['R3']);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D13 同批次重新领取后上下文保留 processing 和新尝试信息', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    db.publishRevision({ project, contentSha256: '1'.repeat(64), files: [{ path: 'modules/orders/detail.html', sha256: 'a'.repeat(64), sizeBytes: 12 }] });
    db.referenceObject('evidence-d13', { sha256: 'b'.repeat(64), sizeBytes: 24 });
    const saved = db.saveReviewDraft(draft(), null);
    db.saveRecordedFlow(flow(), null);
    const batch = db.createFeedbackBatch({ requestId: 'batch-d13-reclaim', host: 'codex', items: [{ reviewId: saved.reviewId, version: saved.version }] });
    const firstAttempt = db.claimBatch(batch.batchId, 'claim-d13-first-reclaim');
    db.submitFeedbackFix({
      workspaceId,
      batchId: batch.batchId,
      attemptId: firstAttempt.attemptId,
      requestId: 'report-d13-waiting',
      items: [{
        reviewId: saved.reviewId,
        result: 'fixed',
        note: '等待对应修订发布',
        changes: [{ path: 'modules/orders/detail.html', state: 'present', sha256: 'f'.repeat(64) }],
        targetCheck: { checkedRevisionId: 'R1', evidenceRevisionId: 'R1', targetRevisionId: 'R1', outcome: 'manuallyConfirmed', rationale: '核对原基线' },
        retestMethod: '重新提交订单',
      }],
    });
    db.finishAttempt(batch.batchId, firstAttempt.attemptId);
    db.resolveFeedbackRevision(saved.reviewId, null, '取消旧关联', batch.batchId);
    const secondAttempt = db.claimBatch(batch.batchId, 'claim-d13-second-reclaim');
    assert.notEqual(secondAttempt.attemptId, firstAttempt.attemptId);

    const context = db.getReviewVerification(saved.reviewId, batch.batchId)!;
    assert.equal(context.item?.status, 'processing');
    assert.equal(context.item?.attemptId, secondAttempt.attemptId);
    assert.equal(context.item?.baseRevisionId, 'R1');
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});
