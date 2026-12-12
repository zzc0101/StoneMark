import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { filterReviewTransferTables } from '../src/workspace-service/review-transfer-filter.js';
import { validateTransferTables } from '../src/workspace-service/transfer-validator.js';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import type { Project } from '../src/contracts/index.js';
import type { ReviewDraftPayload } from '../src/contracts/review-drafts.js';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRunPayload } from '../src/contracts/replay-runs.js';

const allTables = ['workspace_meta','batches','attempts','objects','evidence_objects','revisions','revision_files','demo_baseline','review_drafts','feedback_batches','review_issues','feedback_events','feedback_submissions','recorded_flows','replay_runs','published_flows','published_review_targets','ai_host_configurations','ai_host_runs'];
const emptySnapshot = () => Object.fromEntries(allTables.map(name => [name, []])) as Record<string, unknown[]>;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const testRoot = resolve('.artifacts/d14-review-filter');
const draft = (logical: string, screenshot: string, updatedAt: string, attachment?: string) => ({
  reviewId: 'review-1',
  evidence: { evidenceId: logical, screenshot, workspaceId: 'workspace-1', revisionId: 'R1', path: 'index.html', pageId: 'page-1', target: { kind: 'element', stonemarkId: 'target-1' }, viewport: { width: 1280, height: 720 }, scroll: { x: 0, y: 0 }, capturedAt: updatedAt },
  fields: { expected: '预期行为', actual: '', severity: 'normal', reproduction: '' },
  attachments: attachment ? [{ evidenceId: attachment, fileName: 'note.txt', sizeBytes: 4 }] : [],
  version: 1,
  createdAt: updatedAt,
  updatedAt,
});

test('筛选保留每个批次最终截图，以当前草稿决定logical别名并清掉原始图', () => {
  const tables = emptySnapshot();
  const rawHash = sha('raw image');
  const finalOneHash = sha('final image 1');
  const finalTwoHash = sha('final image 2');
  const attachmentHash = sha('attachment');
  const replayHash = sha('replay failure image');
  const logical = 'logical-capture';
  const first = draft(logical, 'final-1', '2026-01-01T00:00:00.000Z', 'attachment-1');
  const second = draft(logical, 'final-2', '2026-01-02T00:00:00.000Z', 'attachment-1');
  const current = draft(logical, 'final-2', '2026-01-03T00:00:00.000Z', 'attachment-1');
  const put = (name: string, rows: unknown[]) => { tables[name] = rows as Record<string, unknown>[]; };
  put('objects', [rawHash, finalOneHash, finalTwoHash, attachmentHash, replayHash].map(hash => ({ sha256: hash, size_bytes: 10 })));
  put('evidence_objects', [
    { evidence_id: logical, sha256: rawHash }, { evidence_id: 'final-1', sha256: finalOneHash },
    { evidence_id: 'final-2', sha256: finalTwoHash }, { evidence_id: 'attachment-1', sha256: attachmentHash },
    { evidence_id: 'replay-shot', sha256: replayHash },
  ]);
  put('revision_files', [{ revision_id: 'R1', path: 'index.html', sha256: sha('frozen page'), size_bytes: 1 }]);
  put('objects', [...(tables.objects as Record<string, unknown>[]), { sha256: sha('frozen page'), size_bytes: 1 }]);
  put('review_drafts', [{ review_id: 'review-1', payload: JSON.stringify(current), version: 3, created_at: current.createdAt, updated_at: current.updatedAt }]);
  put('feedback_batches', [{ batch_id: 'batch-1', payload: JSON.stringify({ items: [{ draft: first }] }) }, { batch_id: 'batch-2', payload: JSON.stringify({ items: [{ draft: second }] }) }]);
  put('review_issues', [{ payload: JSON.stringify({ draft: second }) }]);
  put('feedback_submissions', [{ result_json: JSON.stringify([{ draft: first }]) }]);
  const flowPayload = { flowId: 'flow-1', workspaceId: 'workspace-1', name: '流程样例', revisionId: 'R1', entryPageId: 'page-1', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 1, steps: [{ kind: 'check', pageId: 'page-1', stepId: 'step-1', offsetMs: 0, expected: { visible: true }, evidenceIds: [logical] }] };
  put('recorded_flows', [{ payload: JSON.stringify(flowPayload) }]);
  put('published_flows', [{ payload: JSON.stringify({ ...flowPayload, version: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }) }]);
  put('replay_runs', [{ payload: JSON.stringify({ runId: 'run-1', workspaceId: 'workspace-1', flow: flowPayload, flowVersion: 1, revisionId: 'R1', mode: 'all', status: 'passed', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', nextStepIndex: 1, results: [{ stepId: 'step-1', index: 0, status: 'passed', startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, message: 'ok', evidenceId: 'replay-shot' }], error: null }) }]);
  put('ai_host_configurations', [{ host: 'codex' }]);
  put('ai_host_runs', [{ run_id: 'run-host' }]);
  const original = structuredClone(tables);
  const filtered = filterReviewTransferTables(tables);
  assert.deepEqual(tables, original);
  assert.equal((filtered.tables.evidence_objects as Array<{evidence_id:string;sha256:string}>).find(row => row.evidence_id === logical)?.sha256, finalTwoHash);
  assert.equal((filtered.tables.evidence_objects as Array<{evidence_id:string;sha256:string}>).find(row => row.evidence_id === 'final-1')?.sha256, finalOneHash);
  assert.ok((filtered.tables.evidence_objects as Array<{evidence_id:string}>).some(row => row.evidence_id === 'attachment-1'));
  assert.ok((filtered.tables.evidence_objects as Array<{evidence_id:string}>).some(row => row.evidence_id === 'replay-shot'));
  assert.ok(!(filtered.tables.objects as Array<{sha256:string}>).some(row => row.sha256 === rawHash));
  assert.deepEqual(filtered.tables.ai_host_configurations, []);
  assert.deepEqual(filtered.tables.ai_host_runs, []);
  assert.deepEqual(filtered.referencedHashes, new Set((filtered.tables.objects as Array<{sha256:string}>).map(row => row.sha256)));
});

test('没有已保存评审时保留冻结项目边界且输出可通过传输验证器', () => {
  const tables = emptySnapshot();
  const project = { schemaVersion: 1, projectId: 'project-1', name: '项目样例', entryPageId: 'page-1', modules: [{ id: 'main', directory: '.', pages: [{ id: 'page-1', path: 'index.html', name: '首页' }] }] };
  const contentSha = createHash('sha256').update('stonemark-revision-v1\0').digest('hex');
  tables.workspace_meta = [{ workspace_id: 'workspace-1', sequence: 0, revision_id: 'R1', saving: 0 }];
  tables.revisions = [{ revision_id: 'R1', parent_revision_id: null, content_sha256: contentSha, created_at: '2026-01-01T00:00:00.000Z', project_json: JSON.stringify(project), file_count: 0 }];
  const filtered = filterReviewTransferTables(tables);
  assert.equal(filtered.tables.workspace_meta?.length, 1);
  assert.deepEqual(filtered.tables.review_drafts, []);
  assert.equal(filtered.tables.revisions?.length, 1);
  assert.doesNotThrow(() => validateTransferTables(filtered.tables, 'workspace-1'));
});

test('真实数据库两轮快照与筛选结果均通过传输验证且保留最终截图', () => {
  mkdirSync(testRoot, { recursive: true });
  const directory = mkdtempSync(join(testRoot, 'db-'));
  const workspaceId = 'ws-review-filter';
  const db = new WorkspaceDatabase(directory, workspaceId);
  try {
    const project: Project = { schemaVersion: 1, projectId: 'project-review-filter', name: '评审筛选', entryPageId: 'detail', modules: [{ id: 'orders', directory: 'orders', pages: [{ id: 'detail', path: 'detail.html', name: '详情' }] }] };
    const makeFile = (path: string, bytes: Buffer) => ({ path, bytes, sha256: sha(bytes.toString()), sizeBytes: bytes.byteLength });
    const manifest = makeFile('stonemark.project.json', Buffer.from(JSON.stringify(project)));
    const pageOne = makeFile('orders/detail.html', Buffer.from('<html>R1</html>'));
    const pageTwo = makeFile('orders/detail.html', Buffer.from('<html>R2</html>'));
    const revisionHash = (files: Array<{ path: string; sha256: string; sizeBytes: number }>) => {
      const hash = createHash('sha256').update('stonemark-revision-v1\0');
      for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
      return hash.digest('hex');
    };
    db.setRevisionState('R17', false);
    db.saveBatch({ batchId: 'legacy-filter', workspaceId, items: [{ reviewId: 'review-filter', evidenceId: 'logical-filter', evidenceRevisionId: 'R0', targetRevisionId: 'R0' }] });
    const legacyAttempt = db.claimBatch('legacy-filter', 'legacy-claim-filter');
    const r1 = db.publishRevision({ project, contentSha256: revisionHash([manifest, pageOne]), files: [manifest, pageOne] });
    db.finishAttempt('legacy-filter', legacyAttempt.attemptId);

    const putEvidence = (evidenceId: string, bytes: Buffer) => db.referenceObject(evidenceId, { sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.byteLength });
    const raw = Buffer.from('原始未遮盖图');
    const finalOne = Buffer.from('第一轮最终遮盖图');
    const finalTwo = Buffer.from('第二轮最终遮盖图');
    const attachment = Buffer.from('支持附件');
    const replayImage = Buffer.from('回放失败截图');
    putEvidence('logical-filter', raw);
    putEvidence('final-filter-1', finalOne);
    putEvidence('final-filter-2', finalTwo);
    putEvidence('attachment-filter', attachment);
    putEvidence('replay-filter', replayImage);
    const makeDraft = (screenshot: string, actual: string): ReviewDraftPayload => ({
      reviewId: 'review-filter',
      evidence: { evidenceId: 'logical-filter', workspaceId, revisionId: r1.revisionId, pageId: 'detail', path: 'orders/detail.html', target: { kind: 'element', stonemarkId: 'orders.submit' }, screenshot, attachments: [], viewport: { width: 1280, height: 720 }, scroll: { x: 0, y: 0 }, capturedAt: '2026-11-18T00:00:00.000Z' },
      fields: { expected: '提交后显示完成', actual, severity: 'normal', reproduction: '点击提交' },
      attachments: [{ evidenceId: 'attachment-filter', fileName: '说明.txt', sizeBytes: attachment.byteLength }],
    });
    const firstDraft = db.saveReviewDraft(makeDraft('final-filter-1', '第一轮现象'), null);
    const flow: RecordedFlowPayload = { flowId: 'flow-filter', workspaceId, name: '复验流程', revisionId: r1.revisionId, entryPageId: 'detail', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 1, steps: [{ stepId: 'step-filter', kind: 'check', pageId: 'detail', expected: { visible: true }, offsetMs: 0, evidenceIds: ['logical-filter'] }] };
    const savedFlow = db.saveRecordedFlow(flow, null);
    const firstBatch = db.createFeedbackBatch({ requestId: 'request-filter-1', host: 'codex', items: [{ reviewId: firstDraft.reviewId, version: firstDraft.version }] });
    const firstAttempt = db.claimBatch(firstBatch.batchId, 'claim-filter-1');
    const r2 = db.publishRevision({ project, contentSha256: revisionHash([manifest, pageTwo]), files: [manifest, pageTwo] });
    db.submitFeedbackFix({ workspaceId, batchId: firstBatch.batchId, attemptId: firstAttempt.attemptId, requestId: 'submit-filter-1', finishAttempt: true, items: [{ reviewId: 'review-filter', result: 'fixed', note: '第一轮完成', targetCheck: { checkedRevisionId: r1.revisionId, evidenceRevisionId: r1.revisionId, targetRevisionId: r1.revisionId, outcome: 'unique', rationale: '核对原定位' }, retestMethod: '重新检查详情', changes: [{ path: 'orders/detail.html', state: 'present', sha256: pageTwo.sha256 }] }] });
    db.decideFeedbackIssue('review-filter', r2.revisionId, 'return', '第二轮复验');
    const returned = db.getReviewDraft('review-filter')!;
    const current = db.saveReviewDraft(makeDraft('final-filter-2', '第二轮现象'), returned.version);
    const secondBatch = db.createFeedbackBatch({ requestId: 'request-filter-2', host: 'dsh', items: [{ reviewId: current.reviewId, version: current.version }] });
    const secondAttempt = db.claimBatch(secondBatch.batchId, 'claim-filter-2');
    db.submitFeedbackFix({ workspaceId, batchId: secondBatch.batchId, attemptId: secondAttempt.attemptId, requestId: 'submit-filter-2', finishAttempt: true, items: [{ reviewId: 'review-filter', result: 'blocked', note: '等待环境', reason: '依赖暂不可用' }] });
    const published = db.getPublishedFlow(firstBatch.batchId, savedFlow.flowId)!;
    assert.equal(typeof published.version, 'number');
    assert.equal(typeof published.createdAt, 'string');
    assert.equal(typeof published.updatedAt, 'string');
    const { version: flowVersion, createdAt: _createdAt, updatedAt: _updatedAt, ...flowPayload } = published;
    const replay: ReplayRunPayload = { runId: 'replay-filter', workspaceId, flow: flowPayload, flowVersion, sourceBatchId: firstBatch.batchId, revisionId: r2.revisionId, mode: 'step', status: 'paused', startedAt: '2026-11-18T00:00:00.000Z', finishedAt: null, nextStepIndex: 0, results: [], error: null };
    db.saveReplayRun(replay, null);
    db.saveReplayRun({ ...replay, status: 'passed', finishedAt: '2026-11-18T00:00:01.000Z', nextStepIndex: 1, results: [{ stepId: 'step-filter', index: 0, status: 'passed', startedAt: '2026-11-18T00:00:00.000Z', durationMs: 1, message: '已检查', evidenceId: 'replay-filter' }] }, 1);
    db.setBaseline({ workspaceId, revisionId: r2.revisionId, entryPageId: 'detail', scenarioId: null });

    const snapshotPath = join(directory, 'snapshot.sqlite3');
    db.createConsistentSnapshot(snapshotPath);
    const snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
    let tables: Record<string, unknown[]>;
    try {
      tables = Object.fromEntries(allTables.map(name => [name, snapshot.prepare(`SELECT * FROM ${name}`).all()]));
    } finally {
      snapshot.close();
    }
    const original = structuredClone(tables);
    assert.doesNotThrow(() => validateTransferTables(tables, workspaceId), '真实数据库源快照应通过传输验证');
    const filtered = filterReviewTransferTables(tables);
    assert.equal(JSON.stringify(tables), JSON.stringify(original), '筛选不能修改传入快照');
    assert.doesNotThrow(() => validateTransferTables(filtered.tables, workspaceId), '筛选后的真实快照应通过传输验证');
    const evidenceRows = filtered.tables.evidence_objects as Array<{ evidence_id: string; sha256: string }>;
    const finalTwoHash = createHash('sha256').update(finalTwo).digest('hex');
    assert.equal(evidenceRows.find(row => row.evidence_id === 'logical-filter')?.sha256, finalTwoHash);
    assert.ok(evidenceRows.some(row => row.evidence_id === 'final-filter-1'), '历史批次的第一轮截图ID仍保留');
    assert.ok(evidenceRows.some(row => row.evidence_id === 'final-filter-2'), '当前最终截图ID仍保留');
    const objectHashes = new Set((filtered.tables.objects as Array<{ sha256: string }>).map(row => row.sha256));
    assert.ok(!objectHashes.has(createHash('sha256').update(raw).digest('hex')), '逻辑别名原始图不得进入传输对象');
    assert.deepEqual(filtered.tables.ai_host_configurations, []);
    assert.deepEqual(filtered.tables.ai_host_runs, []);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('缺少最终图与无当前草稿的同时间异图别名均明确失败', () => {
  const tables = emptySnapshot();
  const one = draft('same-logical', 'final-a', '2026-01-01T00:00:00.000Z');
  const two = draft('same-logical', 'final-b', '2026-01-01T00:00:00.000Z');
  tables.objects = [{ sha256: sha('a'), size_bytes: 1 }, { sha256: sha('b'), size_bytes: 1 }];
  tables.evidence_objects = [{ evidence_id: 'final-a', sha256: sha('a') }, { evidence_id: 'final-b', sha256: sha('b') }];
  tables.feedback_batches = [{ payload: JSON.stringify({ items: [{ draft: one }, { draft: two }] }) }];
  assert.throws(() => filterReviewTransferTables(tables), /时间相同/);
  const missing = emptySnapshot();
  missing.review_drafts = [{ payload: JSON.stringify(draft('logical', 'missing-final', '2026-01-02T00:00:00.000Z')), updated_at: '2026-01-02T00:00:00.000Z' }];
  assert.throws(() => filterReviewTransferTables(missing), /最终截图 .* 缺失/);
});

test('多个当前草稿同时间异图报歧义，同哈希候选可以合并', () => {
  const buildCurrentTables = (hashB: string) => {
    const tables = emptySnapshot();
    const timestamp = '2026-02-01T00:00:00.000Z';
    const currentA = draft('shared-capture', 'final-a', timestamp);
    const currentB = { ...draft('shared-capture', 'final-b', timestamp), reviewId: 'review-2' };
    tables.review_drafts = [
      { review_id: 'review-1', payload: JSON.stringify(currentA), updated_at: timestamp },
      { review_id: 'review-2', payload: JSON.stringify(currentB), updated_at: timestamp },
    ];
    tables.objects = [{ sha256: sha('final bytes'), size_bytes: 1 }, { sha256: hashB, size_bytes: 1 }];
    tables.evidence_objects = [
      { evidence_id: 'final-a', sha256: sha('final bytes') },
      { evidence_id: 'final-b', sha256: hashB },
    ];
    return tables;
  };
  const ambiguous = buildCurrentTables(sha('other final bytes'));
  assert.throws(() => filterReviewTransferTables(ambiguous), /时间相同但最终截图不同/);

  const equivalent = buildCurrentTables(sha('final bytes'));
  const result = filterReviewTransferTables(equivalent);
  assert.equal((result.tables.evidence_objects as Array<{ evidence_id: string; sha256: string }>).find(row => row.evidence_id === 'shared-capture')?.sha256, sha('final bytes'));
});

test('逻辑证据被回放结果直接引用且与遮盖别名冲突时拒绝重绑', () => {
  const tables = emptySnapshot();
  const original = draft('same-id', 'final-shot', '2026-01-01T00:00:00.000Z');
  const flowPayload = { flowId: 'flow-1', workspaceId: 'workspace-1', name: '流程样例', revisionId: 'R1', entryPageId: 'page-1', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 1, steps: [{ stepId: 'step-1', kind: 'check', pageId: 'page-1', expected: { visible: true }, offsetMs: 0, evidenceIds: ['same-id'] }] };
  const run = { runId: 'run-1', workspaceId: 'workspace-1', flow: flowPayload, flowVersion: 1, revisionId: 'R1', mode: 'all', status: 'passed', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', nextStepIndex: 1, results: [{ stepId: 'step-1', index: 0, status: 'passed', startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, message: '检查通过', evidenceId: 'same-id' }], error: null };
  const rawHash = sha('direct original');
  const finalHash = sha('masked final');
  tables.objects = [{ sha256: rawHash, size_bytes: 5 }, { sha256: finalHash, size_bytes: 5 }];
  tables.evidence_objects = [{ evidence_id: 'same-id', sha256: rawHash }, { evidence_id: 'final-shot', sha256: finalHash }];
  tables.review_drafts = [{ payload: JSON.stringify(original), updated_at: original.updatedAt }];
  tables.replay_runs = [{ payload: JSON.stringify(run) }];
  assert.throws(() => filterReviewTransferTables(tables), /回放截图及逻辑别名引用/);

  const attachmentTables = emptySnapshot();
  const attachmentDraft = draft('same-id', 'final-shot', '2026-01-01T00:00:00.000Z');
  attachmentDraft.attachments.push({ evidenceId: 'same-id', fileName: '独立附件.txt', sizeBytes: 5 });
  attachmentTables.objects = [{ sha256: rawHash, size_bytes: 5 }, { sha256: finalHash, size_bytes: 5 }];
  attachmentTables.evidence_objects = [{ evidence_id: 'same-id', sha256: rawHash }, { evidence_id: 'final-shot', sha256: finalHash }];
  attachmentTables.review_drafts = [{ payload: JSON.stringify(attachmentDraft), updated_at: attachmentDraft.updatedAt }];
  assert.throws(() => filterReviewTransferTables(attachmentTables), /独立附件/);
});
