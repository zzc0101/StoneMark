import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  pathSchema,
  validateProject,
  reconcileFiles,
  relocateByPageId,
  claimAttempt,
  fixReportSchema,
  reviewSubmitSchema,
  reviewBatchSchema,
  batchAttemptSchema,
  revisionSnapshotSchema,
  firstMatchingRevision,
  submitAttempt,
  continueBatch,
  demoBaselineSchema,
  evidenceSchema,
  flowSchema,
} from '../src/contracts/index.js';

const project = {
  schemaVersion: 1 as const,
  projectId: 'orders-demo',
  name: '商品订单',
  entryPageId: 'orders.list',
  defaultScenarioId: 'review-failure',
  modules: [{ id: 'orders', directory: 'modules/orders', pages: [
    { id: 'orders.list', path: 'list.html', name: '订单列表' },
    { id: 'orders.detail', path: '详情页.html', name: '订单详情' },
  ] }],
  resourceRoots: ['shared', 'fixtures'],
  scenarios: [{ id: 'review-failure', name: '审核失败', entryPageId: 'orders.list', fixturePath: 'fixtures/审核失败.json' }],
};
const attempt = {
  workspaceId: 'w1', batchId: 'b1', claimRequestId: 'claim-1', attemptId: 'attempt-1',
  baseRevisionId: 'R18', itemIds: ['r1'], status: 'active' as const,
};
const targetCheck = {
  checkedRevisionId: 'R18', evidenceRevisionId: 'R17', targetRevisionId: 'R18',
  outcome: 'manuallyConfirmed' as const, rationale: '用户确认重新定位后的同一订单弹窗',
};

async function readFixture<T>(name: string): Promise<T> {
  const text = (await readFile(`samples/contracts/${name}`, 'utf8')).replace(/^\uFEFF/, '');
  return JSON.parse(text) as T;
}

test('允许中文和空格路径，拒绝路径逃逸、私有配置、编码分隔符及 Windows 别名', () => {
  for (const value of ['../secret', 'C:/secret', '/root', '//server/share', 'modules/.stonemark/x', 'modules/.codex/config', '.mcp.json', 'dir/.mcp.json', '%2e%2e/secret', 'a%2fb', 'a%5cb', '%ZZ', 'a\\b', 'foo./x', 'CON.txt']) {
    assert.equal(pathSchema.safeParse(value).success, false, value);
  }
  assert.equal(pathSchema.parse('模块 1/订单 列表.html'), '模块 1/订单 列表.html');
});

test('校验唯一页面身份、实际路径、HTML、场景和默认场景引用', () => {
  assert.equal(validateProject(project).projectId, 'orders-demo');
  assert.throws(() => validateProject({ ...project, modules: [...project.modules, { id: 'other', directory: 'modules/orders', pages: [{ id: 'orders.copy', path: 'list.html', name: '重复物理路径' }] }] }));
  assert.throws(() => validateProject({ ...project, modules: [...project.modules, { id: 'other', directory: 'MODULES/orders', pages: [{ id: 'orders.copy', path: 'LIST.html', name: 'Windows 大小写冲突' }] }] }));
  assert.throws(() => validateProject({ ...project, modules: [...project.modules, { id: 'other', directory: 'modules/other', pages: [{ id: 'orders.list', path: 'again.html', name: '重复 ID' }] }] }));
  assert.throws(() => validateProject({ ...project, entryPageId: 'missing' }));
  assert.throws(() => validateProject({ ...project, defaultScenarioId: 'missing' }));
  assert.throws(() => validateProject({ ...project, modules: [{ ...project.modules[0]!, pages: [{ ...project.modules[0]!.pages[0]!, path: 'readme.txt' }] }] }));
});

test('扫描报告区分已登记、未登记和缺失页面', () => {
  assert.deepEqual(reconcileFiles(validateProject(project), ['modules/orders/list.html', 'modules/orders/new.html']), {
    registered: ['modules/orders/list.html'], unregistered: ['modules/orders/new.html'], missing: ['modules/orders/详情页.html'],
  });
});

test('旧标注按稳定 pageId 唯一迁移，缺失或歧义要求重定位', () => {
  const old = { pageId: 'p', path: 'old.html' };
  assert.deepEqual(relocateByPageId(old, [{ pageId: 'p', path: 'new.html' }]), { status: 'matched', value: { pageId: 'p', path: 'new.html' } });
  assert.deepEqual(relocateByPageId(old, []), { status: 'needsRelocation', reason: 'missing' });
  assert.deepEqual(relocateByPageId(old, [old, { pageId: 'p', path: 'copy.html' }]), { status: 'needsRelocation', reason: 'ambiguous' });
});

test('领取分别绑定 claim requestId 与 attemptId，并检查 workspace 和有效尝试', () => {
  assert.deepEqual(claimAttempt({ workspaceId: 'w2', expectedWorkspaceId: 'w1', saving: false, requestId: 'claim-2', attempt }), { ok: false, error: 'WORKSPACE_MISMATCH' });
  assert.deepEqual(claimAttempt({ workspaceId: 'w1', expectedWorkspaceId: 'w1', saving: true, requestId: 'claim-1', attempt }), { ok: false, error: 'WORKSPACE_SAVING' });
  assert.deepEqual(claimAttempt({ workspaceId: 'w1', expectedWorkspaceId: 'w1', saving: false, requestId: 'claim-2', existing: attempt, attempt: { ...attempt, claimRequestId: 'claim-2', attemptId: 'attempt-2' } }), { ok: false, error: 'ATTEMPT_ACTIVE' });
  assert.deepEqual(claimAttempt({ workspaceId: 'w1', expectedWorkspaceId: 'w1', saving: false, requestId: 'claim-1', existing: attempt, attempt: { ...attempt, batchId: 'another-batch' } }), { ok: false, error: 'ATTEMPT_ACTIVE' });
  assert.deepEqual(claimAttempt({ workspaceId: 'w1', expectedWorkspaceId: 'w1', saving: false, requestId: 'claim-1', existing: attempt, attempt }), { ok: true, attempt, duplicate: true });
  const finishedAttempt = { ...attempt, status: 'finished' as const };
  assert.deepEqual(claimAttempt({ workspaceId: 'w1', expectedWorkspaceId: 'w1', saving: true, requestId: 'claim-1', attempt, accepted: { workspaceId: 'w1', batchId: 'b1', requestId: 'claim-1', attempt: finishedAttempt } }), { ok: true, attempt: finishedAttempt, duplicate: true });
  assert.equal(batchAttemptSchema.safeParse({ ...attempt, workspaceId: 'wrong' }).success, true);
  assert.equal(batchAttemptSchema.safeParse({ ...attempt, itemIds: [] }).success, false);
  assert.equal(reviewBatchSchema.safeParse({ batchId: 'b', workspaceId: 'w', items: [{ reviewId: 'r1', evidenceId: 'e1', evidenceRevisionId: 'R17', targetRevisionId: 'R18' }, { reviewId: 'r2', evidenceId: 'e2', evidenceRevisionId: 'R16', targetRevisionId: 'R18' }] }).success, true);
});

test('逐项回报约束目标核对、复验和文件状态互斥', () => {
  assert.equal(fixReportSchema.safeParse({ reviewId: 'r', result: 'fixed', note: '完成' }).success, false);
  assert.equal(fixReportSchema.safeParse({ reviewId: 'r', result: 'fixed', targetCheck, note: '修复弹窗', retestMethod: '失败场景提交', changes: [{ path: 'a.html', state: 'present', sha256: 'a'.repeat(64) }] }).success, true);
  assert.equal(fixReportSchema.safeParse({ reviewId: 'r', result: 'fixed', targetCheck, note: '删除旧脚本', retestMethod: '失败场景提交', changes: [{ path: 'old.js', state: 'deleted', sha256: 'a'.repeat(64) }] }).success, false);
  assert.equal(fixReportSchema.safeParse({ reviewId: 'r', result: 'noChange', targetCheck, note: '已符合预期', retestMethod: '回放失败场景', checkedFiles: [] }).success, true);
  assert.equal(fixReportSchema.safeParse({ reviewId: 'r', result: 'blocked', note: '阻塞', reason: '缺少源文件' }).success, true);
  assert.equal(fixReportSchema.safeParse({ reviewId: 'r', result: 'needsRelocation', note: '请确认', reason: 'ambiguous', evidenceRevisionId: 'R17' }).success, true);
  assert.equal(reviewSubmitSchema.safeParse({ workspaceId: 'w', batchId: 'b', attemptId: 'a', requestId: 'req-1', items: [], finishAttempt: true }).success, true);
});

test('首次匹配需包含所有修订内容，删除按缺失验证', async () => {
  const fixture = await readFixture<{ fixedChanges: unknown[]; observedRevisions: unknown[] }>('claim-recovery-r17-r19.json');
  const changes = fixture.fixedChanges as Parameters<typeof firstMatchingRevision>[0];
  const observed = fixture.observedRevisions.map((value) => revisionSnapshotSchema.parse(value));
  assert.equal(firstMatchingRevision(changes, observed), 'R19');
  assert.equal(firstMatchingRevision([{ path: 'shared/old-dialog.js', state: 'deleted' }], observed), 'R19');
  assert.equal(firstMatchingRevision([], observed), null);
  assert.equal(firstMatchingRevision([{ path: 'Modules/orders/review/detail.html', state: 'present', sha256: 'a'.repeat(64) }], observed), null);
});

test('恢复夹具保留 R17 原证据、重定位状态、重试幂等與只续未处理项', async () => {
  const fixture = await readFixture<{
    workspaceId: string; batchId: string; claim: { requestId: string; attemptId: string; baseRevisionId: string; status: 'active' };
    reports: unknown[]; acceptedSubmit: unknown; continuation: { claimRequestId: string; attemptId: string; baseRevisionId: string; itemIds: string[]; confirmedTargetRevisionId: string };
    relocationBeforeConfirmation: Parameters<typeof continueBatch>[0][number]; relocationAfterConfirmation: Parameters<typeof continueBatch>[0][number];
    progress: Parameters<typeof continueBatch>[0];
  }>('claim-recovery-r17-r19.json');
  const batch = reviewBatchSchema.parse({ batchId: fixture.batchId, workspaceId: fixture.workspaceId, items: [{ reviewId: 'review-modal', evidenceId: 'evidence-r17-modal', evidenceRevisionId: 'R17', targetRevisionId: 'R17', pageId: 'orders.detail' }] });
  assert.equal(batch.items[0]!.evidenceRevisionId, 'R17');
  for (const report of fixture.reports) assert.equal(fixReportSchema.safeParse(report).success, true);
  const attemptValue = batchAttemptSchema.parse({ workspaceId: fixture.workspaceId, batchId: fixture.batchId, claimRequestId: fixture.claim.requestId, attemptId: fixture.claim.attemptId, baseRevisionId: fixture.claim.baseRevisionId, itemIds: ['review-modal', 'review-old-target'], status: fixture.claim.status });
  const request = reviewSubmitSchema.parse(fixture.acceptedSubmit);
  assert.deepEqual(submitAttempt({ attempt: { ...attemptValue, status: 'finished' }, request, accepted: [] }), { ok: false, error: 'ATTEMPT_FINISHED' });
  const priorResponse = { accepted: true, matchedRevisionId: 'R19' };
  assert.deepEqual(submitAttempt({ attempt: { ...attemptValue, status: 'finished' }, request, accepted: [{ request, response: priorResponse }] }), { ok: true, replayed: true, response: priorResponse });
  assert.deepEqual(submitAttempt({ attempt: { ...attemptValue, status: 'finished' }, request, accepted: [{ request: { ...request, workspaceId: 'other' }, response: { leaked: true } }] }), { ok: false, error: 'ATTEMPT_FINISHED' });
  const continuation = batchAttemptSchema.parse({ workspaceId: fixture.workspaceId, batchId: fixture.batchId, claimRequestId: fixture.continuation.claimRequestId, attemptId: fixture.continuation.attemptId, baseRevisionId: fixture.continuation.baseRevisionId, itemIds: fixture.continuation.itemIds, status: 'active' });
  assert.deepEqual(continueBatch([fixture.relocationBeforeConfirmation]).map((item) => item.reviewId), []);
  assert.equal(fixture.relocationBeforeConfirmation.evidenceId, 'evidence-r17-old');
  assert.equal(fixture.relocationBeforeConfirmation.evidenceRevisionId, 'R17');
  assert.equal(fixture.relocationBeforeConfirmation.targetRevisionId, 'R17');
  assert.deepEqual(continueBatch([fixture.relocationAfterConfirmation]).map((item) => item.reviewId), ['review-old-target']);
  assert.equal(fixture.relocationAfterConfirmation.evidenceId, fixture.relocationBeforeConfirmation.evidenceId);
  assert.equal(fixture.relocationAfterConfirmation.evidenceRevisionId, 'R17');
  assert.equal(fixture.relocationAfterConfirmation.targetRevisionId, fixture.continuation.confirmedTargetRevisionId);
  assert.deepEqual(continuation.itemIds, continueBatch(fixture.progress).map((item) => item.reviewId));
  const baselineFixture = await readFixture<{ baseline: unknown }>('demo-baseline-r18-r19.json');
  assert.equal(demoBaselineSchema.parse(baselineFixture.baseline).revisionId, 'R18');
});

test('证据与可执行订单审核流程共享页面、场景和修订身份', () => {
  const evidence = evidenceSchema.parse({
    evidenceId: 'evidence-r17-submit', workspaceId: 'orders-workspace', revisionId: 'R17',
    pageId: 'orders.detail', path: 'modules/orders/detail.html',
    target: { kind: 'element', stonemarkId: 'review.submit' },
    viewport: { width: 1280, height: 800 }, scroll: { x: 0, y: 0 }, capturedAt: '2026-11-17T10:00:00.000Z',
    scenarioId: 'review-failure',
  });
  assert.equal(evidence.revisionId, 'R17');
  const flow = flowSchema.parse({
    flowId: 'flow-order-review', workspaceId: evidence.workspaceId, name: '订单审核失败', revisionId: evidence.revisionId,
    entryPageId: 'orders.list', scenarioId: 'review-failure', viewport: { width: 1280, height: 800 },
    steps: [
      { kind: 'navigate', pageId: 'orders.list' },
      { kind: 'click', pageId: 'orders.list', target: 'orders.list.open-detail' },
      { kind: 'click', pageId: 'orders.detail', target: 'orders.detail.open-review' },
      { kind: 'fill', pageId: 'orders.detail', target: 'review.reason', value: '用户输入样例' },
      { kind: 'click', pageId: 'orders.detail', target: 'review.submit' },
      { kind: 'check', pageId: 'orders.detail', target: 'review.dialog', expected: { visible: true } },
    ],
  });
  assert.equal(flow.steps.length, 6);
  assert.equal(flow.steps.at(-1)?.expected?.visible, true);
});
