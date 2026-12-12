import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Project } from '../src/contracts/index.js';
import type { ReviewDraftPayload } from '../src/contracts/review-drafts.js';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRunPayload } from '../src/contracts/replay-runs.js';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import { filterReviewTransferTables } from '../src/workspace-service/review-transfer-filter.js';
import { planWorkspaceTransferMerge } from '../src/workspace-service/transfer-merge.js';
import { validateTransferTables } from '../src/workspace-service/transfer-validator.js';

const workspaceId = 'ws-transfer-merge';
const tableNames = ['workspace_meta','batches','attempts','objects','evidence_objects','revisions','revision_files','demo_baseline','review_drafts','feedback_batches','review_issues','feedback_events','feedback_submissions','recorded_flows','replay_runs','published_flows','published_review_targets','ai_host_configurations','ai_host_runs'];
const scratchRoot = resolve('.artifacts/d14-merge-plan');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseKeys(item)]));
  return value;
}

function makeWorkspaceSnapshot(options: { projectId?: string; revisionCount?: number; reviewId?: string; expected?: string; alias?: boolean; twoRounds?: boolean; hostConfig?: boolean }): { tables: Record<string, unknown[]>; close(): void } {
  mkdirSync(scratchRoot, { recursive: true });
  const directory = mkdtempSync(join(scratchRoot, 'db-'));
  const db = new WorkspaceDatabase(directory, workspaceId);
  try {
    const project: Project = {
      schemaVersion: 1,
      projectId: options.projectId ?? 'project-transfer-merge',
      name: '合并规划项目',
      entryPageId: 'detail',
      modules: [{ id: 'orders', directory: 'orders', pages: [{ id: 'detail', path: 'detail.html', name: '详情页' }] }],
    };
    const makeFile = (path: string, bytes: Buffer) => ({ path, bytes, sha256: sha(bytes), sizeBytes: bytes.byteLength });
    const manifest = makeFile('stonemark.project.json', Buffer.from(JSON.stringify(project)));
    const pageOne = makeFile('orders/detail.html', Buffer.from('<html>订单详情 R1</html>'));
    const pageTwo = makeFile('orders/detail.html', Buffer.from('<html>订单详情 R2</html>'));
    const revisionHash = (files: Array<{ path: string; sha256: string; sizeBytes: number }>) => {
      const hash = createHash('sha256').update('stonemark-revision-v1\0');
      for (const file of [...files].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)) {
        hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
      }
      return hash.digest('hex');
    };
    const r1 = db.publishRevision({ project, contentSha256: revisionHash([manifest, pageOne]), files: [manifest, pageOne] });
    let currentRevision = r1.revisionId;
    let secondRevisionId: string | null = null;
    if ((options.revisionCount ?? 1) > 1) {
      const r2 = db.publishRevision({ project, contentSha256: revisionHash([manifest, pageTwo]), files: [manifest, pageTwo] });
      currentRevision = r2.revisionId;
      secondRevisionId = r2.revisionId;
    }
    db.setRevisionState(options.twoRounds ? r1.revisionId : currentRevision, false);
    db.setBaseline({ workspaceId, revisionId: currentRevision, entryPageId: 'detail', scenarioId: null });

    if (options.hostConfig) db.saveAIHostConfiguration({ host: 'codex', command: null, args: [], provider: '本地提供方', model: '测试模型' }, null);
    if (options.reviewId) {
      const reviewId = options.reviewId;
      const logicalId = `${reviewId}-capture`;
      const screenshotId = `${reviewId}-masked-1`;
      const rawBytes = Buffer.from(`${reviewId} 原始截图`);
      const screenshotBytes = Buffer.from(`${reviewId} 遮盖图一`);
      const secondScreenshotId = `${reviewId}-masked-2`;
      const secondScreenshotBytes = Buffer.from(`${reviewId} 遮盖图二`);
      const attachmentBytes = Buffer.from(`${reviewId} 说明附件`);
      db.referenceObject(logicalId, { sha256: sha(rawBytes), sizeBytes: rawBytes.byteLength });
      db.referenceObject(screenshotId, { sha256: sha(screenshotBytes), sizeBytes: screenshotBytes.byteLength });
      if (options.twoRounds) db.referenceObject(secondScreenshotId, { sha256: sha(secondScreenshotBytes), sizeBytes: secondScreenshotBytes.byteLength });
      db.referenceObject(`${reviewId}-attachment`, { sha256: sha(attachmentBytes), sizeBytes: attachmentBytes.byteLength });
      const makeDraft = (imageId: string, actual: string): ReviewDraftPayload => ({
        reviewId,
        evidence: { evidenceId: logicalId, workspaceId, revisionId: r1.revisionId, pageId: 'detail', path: 'orders/detail.html', target: { kind: 'element', stonemarkId: 'orders.submit' }, screenshot: options.alias ? imageId : logicalId, attachments: [], viewport: { width: 1280, height: 720 }, scroll: { x: 0, y: 0 }, capturedAt: '2026-11-18T00:00:00.000Z' },
        fields: { expected: options.expected ?? '提交后显示完成', actual, severity: 'normal', reproduction: '点击提交按钮' },
        attachments: [{ evidenceId: `${reviewId}-attachment`, fileName: '复验说明.txt', sizeBytes: attachmentBytes.byteLength }],
      });
      const draft = makeDraft(screenshotId, '第一轮页面未更新');
      const saved = db.saveReviewDraft(draft, null);
      const flow: RecordedFlowPayload = { flowId: `${reviewId}-flow`, workspaceId, name: '订单复验流程', revisionId: r1.revisionId, entryPageId: 'detail', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 10, steps: [{ stepId: `${reviewId}-step`, kind: 'check', pageId: 'detail', expected: { visible: true }, offsetMs: 0, evidenceIds: [logicalId] }] };
      const flowSaved = db.saveRecordedFlow(flow, null);
      const batch = db.createFeedbackBatch({ requestId: `${reviewId}-batch-request`, host: 'codex', items: [{ reviewId, version: saved.version }] });
      const attempt = db.claimBatch(batch.batchId, `${reviewId}-claim`);
      if (options.twoRounds) {
        if (!secondRevisionId) throw new Error('两轮样例必须包含第二个冻结修订');
        db.setRevisionState(secondRevisionId, false);
        db.submitFeedbackFix({
          workspaceId,
          batchId: batch.batchId,
          attemptId: attempt.attemptId,
          requestId: `${reviewId}-report-first`,
          finishAttempt: true,
          items: [{ reviewId, result: 'fixed', note: '第一轮修复完成', targetCheck: { checkedRevisionId: r1.revisionId, evidenceRevisionId: r1.revisionId, targetRevisionId: r1.revisionId, outcome: 'unique', rationale: '确认原定位' }, retestMethod: '重新检查详情页', changes: [{ path: 'orders/detail.html', state: 'present', sha256: pageTwo.sha256 }] }],
        });
        db.decideFeedbackIssue(reviewId, secondRevisionId, 'return', '请继续第二轮复验');
        const returned = db.getReviewDraft(reviewId)!;
        const nextDraft = db.saveReviewDraft(makeDraft(secondScreenshotId, '第二轮页面仍未更新'), returned.version);
        const secondBatch = db.createFeedbackBatch({ requestId: `${reviewId}-batch-request-2`, host: 'dsh', items: [{ reviewId, version: nextDraft.version }] });
        const secondAttempt = db.claimBatch(secondBatch.batchId, `${reviewId}-claim-2`);
        db.finishAttempt(secondBatch.batchId, secondAttempt.attemptId);
      } else {
        db.finishAttempt(batch.batchId, attempt.attemptId);
      }
      db.addFeedbackComment(reviewId, '请再次核对详情页');
      const publishedFlow = db.getPublishedFlow(batch.batchId, flowSaved.flowId)!;
      const { version, createdAt: _createdAt, updatedAt: _updatedAt, ...flowPayload } = publishedFlow;
      const replay: ReplayRunPayload = { runId: `${reviewId}-replay`, workspaceId, flow: flowPayload, flowVersion: version, sourceBatchId: batch.batchId, revisionId: currentRevision, mode: 'step', status: 'paused', startedAt: '2026-11-18T00:00:00.000Z', finishedAt: null, nextStepIndex: 0, results: [], error: null };
      db.saveReplayRun(replay, null);
    }

    const snapshotPath = join(directory, 'snapshot.sqlite3');
    db.createConsistentSnapshot(snapshotPath);
    const snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
    let tables: Record<string, unknown[]>;
    try {
      tables = Object.fromEntries(tableNames.map(name => [name, snapshot.prepare(`SELECT * FROM ${name}`).all()]));
    } finally {
      snapshot.close();
    }
    return { tables, close: () => { db.close(); rmSync(directory, { recursive: true, force: true }); } };
  } catch (cause) {
    db.close();
    rmSync(directory, { recursive: true, force: true });
    throw cause;
  }
}

test('同项目合并新评审并重排事件，保留目标修订、基线和宿主配置且二次合并幂等', () => {
  const target = makeWorkspaceSnapshot({ revisionCount: 2, reviewId: 'review-target', hostConfig: true });
  const incoming = makeWorkspaceSnapshot({ reviewId: 'review-incoming' });
  try {
    const targetEvents = target.tables.feedback_events as Array<Record<string, unknown>>;
    const incomingEvents = incoming.tables.feedback_events as Array<Record<string, unknown>>;
    const comment = incomingEvents.find(event => event.kind === 'comment')!;
    incomingEvents.push({ ...comment, sequence: Math.max(...incomingEvents.map(event => Number(event.sequence))) + 1 });
    assert.doesNotThrow(() => validateTransferTables(target.tables, workspaceId));
    assert.doesNotThrow(() => validateTransferTables(incoming.tables, workspaceId));
    const beforeTarget = JSON.stringify(target.tables);
    const beforeIncoming = JSON.stringify(incoming.tables);
    const plan = planWorkspaceTransferMerge(target.tables, incoming.tables, workspaceId);
    assert.deepEqual(plan.conflicts, []);
    assert.equal(plan.counts.drafts, 1);
    assert.equal(plan.counts.batches, 1);
    assert.equal(plan.counts.events, incomingEvents.length);
    assert.equal(plan.counts.flows, 1);
    assert.equal(plan.counts.replayRuns, 1);
    assert.equal(plan.counts.revisions, 0, '同內容 R1 可复用，目標 R2 不會被改寫');
    assert.equal(JSON.stringify(target.tables), beforeTarget);
    assert.equal(JSON.stringify(incoming.tables), beforeIncoming);
    assert.doesNotThrow(() => validateTransferTables(plan.mergedTables, workspaceId));
    const meta = plan.mergedTables.workspace_meta[0] as { revision_id: string };
    assert.equal(meta.revision_id, 'R2');
    assert.equal(JSON.stringify(plan.mergedTables.demo_baseline), JSON.stringify(target.tables.demo_baseline));
    assert.equal(JSON.stringify(plan.mergedTables.ai_host_configurations), JSON.stringify(target.tables.ai_host_configurations));
    assert.equal((plan.mergedTables.feedback_events as Array<Record<string, unknown>>).length, targetEvents.length + incomingEvents.length);
    const incomingSequences = (plan.insertions.feedback_events as Array<{ sequence: number }>).map(event => event.sequence);
    assert.deepEqual(incomingSequences, [...incomingSequences].sort((a, b) => a - b));
    const targetLastSequence = Math.max(...targetEvents.map(event => Number(event.sequence)));
    assert.ok(incomingSequences.every(sequence => sequence > targetLastSequence), '输入序号与目标冲突时应追加到目标最大序号之后');
    assert.equal((plan.mergedTables.feedback_events as Array<Record<string, unknown>>).filter(event => event.review_id === 'review-incoming' && event.kind === 'comment').length, 2, '完全相同的两条评论事件必须按出现次数保留');
    const repeated = planWorkspaceTransferMerge(plan.mergedTables, incoming.tables, workspaceId);
    assert.deepEqual(repeated.conflicts, []);
    assert.deepEqual(repeated.counts, { revisions: 0, drafts: 0, batches: 0, events: 0, flows: 0, replayRuns: 0, objects: 0 });
  } finally {
    target.close();
    incoming.close();
  }
});

test('两轮评审过滤包合回原工作区保留历史图、当前图和原始绑定', () => {
  const source = makeWorkspaceSnapshot({ reviewId: 'review-alias', alias: true, twoRounds: true, revisionCount: 2 });
  try {
    const filtered = filterReviewTransferTables(source.tables);
    assert.doesNotThrow(() => validateTransferTables(filtered.tables, workspaceId));
    const plan = planWorkspaceTransferMerge(source.tables, filtered.tables, workspaceId);
    assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.counts, { revisions: 0, drafts: 0, batches: 0, events: 0, flows: 0, replayRuns: 0, objects: 0 });
    const originalLogical = (source.tables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === 'review-alias-capture')!;
    const mergedLogical = (plan.mergedTables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === 'review-alias-capture')!;
    assert.equal(mergedLogical.sha256, originalLogical.sha256);
    const mergedEvidence = plan.mergedTables.evidence_objects as Array<{ evidence_id: string; sha256: string }>;
    for (const evidenceId of ['review-alias-masked-1', 'review-alias-masked-2']) {
      assert.equal(mergedEvidence.find(row => row.evidence_id === evidenceId)?.sha256,
        (source.tables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === evidenceId)?.sha256,
        `${evidenceId} 应保留其原绑定`);
    }
    assert.doesNotThrow(() => validateTransferTables(plan.mergedTables, workspaceId));

    const changedFinalBinding = structuredClone(filtered.tables);
    const evidenceRows = changedFinalBinding.evidence_objects as Array<{ evidence_id: string; sha256: string }>;
    const finalOneHash = evidenceRows.find(row => row.evidence_id === 'review-alias-masked-1')!.sha256;
    evidenceRows.find(row => row.evidence_id === 'review-alias-masked-2')!.sha256 = finalOneHash;
    assert.doesNotThrow(() => validateTransferTables(changedFinalBinding, workspaceId));
    const conflict = planWorkspaceTransferMerge(source.tables, changedFinalBinding, workspaceId);
    assert.ok(conflict.conflicts.some(message => message.includes('evidence_objects')));
    assert.deepEqual(Object.values(conflict.insertions).flat(), []);
  } finally {
    source.close();
  }
});

test('未过滤的备份合并时保留原始逻辑截图绑定并保持最终截图可查', () => {
  const target = makeWorkspaceSnapshot({ revisionCount: 2 });
  const backup = makeWorkspaceSnapshot({ reviewId: 'review-backup-alias', alias: true, twoRounds: true, revisionCount: 2 });
  try {
    const sourceLogical = (backup.tables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === 'review-backup-alias-capture')!;
    const sourceFinal = (backup.tables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === 'review-backup-alias-masked-2')!;
    assert.notEqual(sourceLogical.sha256, sourceFinal.sha256, '备份中的原始图与最终遮盖图应分别保留');

    const first = planWorkspaceTransferMerge(target.tables, backup.tables, workspaceId);
    assert.deepEqual(first.conflicts, []);
    assert.equal((first.mergedTables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === sourceLogical.evidence_id)?.sha256, sourceLogical.sha256);
    assert.equal((first.mergedTables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === sourceFinal.evidence_id)?.sha256, sourceFinal.sha256);
    assert.doesNotThrow(() => validateTransferTables(first.mergedTables, workspaceId));

    const publishedBatch = (first.mergedTables.feedback_batches as Array<{ request_json: string; payload: string }>).find(row => JSON.parse(row.request_json).host === 'dsh')!;
    const batchPayload = JSON.parse(publishedBatch.payload) as { items: Array<{ draft: ReviewDraftPayload }> };
    const frozenScreenshot = batchPayload.items[0]!.draft.evidence.screenshot;
    assert.equal(frozenScreenshot, sourceFinal.evidence_id, '最新发布批次仍引用其最终截图ID');
    assert.equal((first.mergedTables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === frozenScreenshot)?.sha256, sourceFinal.sha256);

    const repeated = planWorkspaceTransferMerge(first.mergedTables, backup.tables, workspaceId);
    assert.deepEqual(repeated.conflicts, []);
    assert.deepEqual(repeated.counts, { revisions: 0, drafts: 0, batches: 0, events: 0, flows: 0, replayRuns: 0, objects: 0 });
  } finally {
    target.close();
    backup.close();
  }
});

test('相同ID的JSON键顺序不同可幂等跳过，草稿差异、修订差异和外部项目明确冲突', () => {
  const target = makeWorkspaceSnapshot({ reviewId: 'review-same' });
  const sameTables = structuredClone(target.tables);
  const differentDraft = makeWorkspaceSnapshot({ reviewId: 'review-same', expected: '另一种预期结果' });
  const differentProject = makeWorkspaceSnapshot({ projectId: 'another-project' });
  const differentRevision = makeWorkspaceSnapshot({ reviewId: 'review-same' });
  try {
    const sameDraftRow = (sameTables.review_drafts as Array<Record<string, unknown>>)[0]!;
    sameDraftRow.payload = JSON.stringify(reverseKeys(JSON.parse(String(sameDraftRow.payload))));
    const canonicalPlan = planWorkspaceTransferMerge(target.tables, sameTables, workspaceId);
    assert.deepEqual(canonicalPlan.conflicts, []);
    assert.equal(canonicalPlan.counts.drafts, 0);

    const draftConflict = planWorkspaceTransferMerge(target.tables, differentDraft.tables, workspaceId);
    assert.ok(draftConflict.conflicts.some(message => message.includes('review_drafts')));
    assert.deepEqual(Object.values(draftConflict.insertions).flat(), []);

    const foreignPlan = planWorkspaceTransferMerge(target.tables, differentProject.tables, workspaceId);
    assert.ok(foreignPlan.conflicts.some(message => message.includes('项目')));

    const changedPage = Buffer.from('<html>不同修订资源</html>');
    const changedHash = sha(changedPage);
    const revisionFiles = differentRevision.tables.revision_files as Array<Record<string, unknown>>;
    const candidate = revisionFiles.find(row => row.revision_id === 'R1' && row.path === 'orders/detail.html')!;
    const oldHash = candidate.sha256;
    candidate.sha256 = changedHash;
    candidate.size_bytes = changedPage.byteLength;
    (differentRevision.tables.objects as Array<Record<string, unknown>>).push({ sha256: changedHash, size_bytes: changedPage.byteLength });
    (differentRevision.tables.objects as Array<Record<string, unknown>>).splice((differentRevision.tables.objects as Array<Record<string, unknown>>).findIndex(row => row.sha256 === oldHash), 1);
    const r1Files = revisionFiles.filter(row => row.revision_id === 'R1') as Array<{ path: string; sha256: string; size_bytes: number }>;
    const contentHash = createHash('sha256').update('stonemark-revision-v1\0');
    for (const file of [...r1Files].sort((left, right) => String(left.path).localeCompare(String(right.path)))) {
      contentHash.update(file.path).update('\0').update(String(file.size_bytes)).update('\0').update(file.sha256).update('\0');
    }
    const revisionRow = (differentRevision.tables.revisions as Array<Record<string, unknown>>).find(row => row.revision_id === 'R1')!;
    revisionRow.content_sha256 = contentHash.digest('hex');
    assert.doesNotThrow(() => validateTransferTables(differentRevision.tables, workspaceId));
    const revisionConflict = planWorkspaceTransferMerge(target.tables, differentRevision.tables, workspaceId);
    assert.ok(revisionConflict.conflicts.some(message => message.includes('修订') || message.includes('文件清单')));
  } finally {
    target.close();
    differentDraft.close();
    differentProject.close();
    differentRevision.close();
  }
});

