import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRunPayload, ReplayStepResult } from '../src/contracts/replay-runs.js';

const root = resolve('.artifacts/d10');
const project = {
  schemaVersion: 1 as const,
  projectId: 'd10-project',
  name: '回放样例',
  entryPageId: 'orders.list',
  defaultScenarioId: 'review-failure',
  resourceRoots: ['fixtures'],
  modules: [{
    id: 'orders',
    directory: 'modules/orders',
    pages: [
      { id: 'orders.list', path: 'list.html', name: '订单列表' },
      { id: 'orders.detail', path: 'detail.html', name: '订单详情' },
    ],
  }],
  scenarios: [{ id: 'review-failure', name: '审核失败', entryPageId: 'orders.list', fixturePath: 'fixtures/review-failure.json' }],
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
    throw new Error('拒绝清理 D10 目录之外的路径');
  }
  rmSync(absolute, { recursive: true, force: true });
}

function publishInitialRevision(db: WorkspaceDatabase): void {
  db.publishRevision({
    project,
    contentSha256: '1'.repeat(64),
    files: [
      { path: 'modules/orders/list.html', sha256: 'a'.repeat(64), sizeBytes: 10 },
      { path: 'modules/orders/detail.html', sha256: 'b'.repeat(64), sizeBytes: 11 },
      { path: 'fixtures/review-failure.json', sha256: 'c'.repeat(64), sizeBytes: 5 },
    ],
  });
}

function publishSecondRevisionWithoutDetail(db: WorkspaceDatabase): void {
  db.publishRevision({
    project: {
      ...project,
      name: '回放样例 R2',
      modules: [
        { id: 'orders', directory: 'modules/orders', pages: [{ id: 'orders.list', path: 'list.html', name: '订单列表' }] },
        { id: 'operations', directory: 'modules/operations', pages: [{ id: 'operations.home', path: 'index.html', name: '运营看板' }] },
      ],
    },
    contentSha256: '2'.repeat(64),
    files: [
      { path: 'modules/orders/list.html', sha256: 'd'.repeat(64), sizeBytes: 10 },
      { path: 'modules/operations/index.html', sha256: 'e'.repeat(64), sizeBytes: 11 },
      { path: 'fixtures/review-failure.json', sha256: 'f'.repeat(64), sizeBytes: 5 },
    ],
  });
}

function publishRevisionWithDifferentScenario(db: WorkspaceDatabase): void {
  const alternateScenario = {
    id: 'review-other',
    name: '其他场景',
    entryPageId: 'orders.list',
    fixturePath: 'fixtures/review-other.json',
  };
  db.publishRevision({
    project: { ...project, name: '回放样例 R3', defaultScenarioId: alternateScenario.id, scenarios: [alternateScenario] },
    contentSha256: '3'.repeat(64),
    files: [
      { path: 'modules/orders/list.html', sha256: '3'.repeat(64), sizeBytes: 10 },
      { path: 'modules/orders/detail.html', sha256: '4'.repeat(64), sizeBytes: 11 },
      { path: 'fixtures/review-other.json', sha256: '5'.repeat(64), sizeBytes: 5 },
    ],
  });
}

function publishRevisionWithDifferentEntry(db: WorkspaceDatabase): void {
  const projectWithoutOrders = {
    ...project,
    name: '回放样例 R4',
    entryPageId: 'operations.home',
    defaultScenarioId: 'operations-default',
    modules: [{ id: 'operations', directory: 'modules/operations', pages: [{ id: 'operations.home', path: 'index.html', name: '运营看板' }] }],
    scenarios: [{ id: 'operations-default', name: '运营场景', entryPageId: 'operations.home', fixturePath: 'fixtures/operations.json' }],
  };
  db.publishRevision({
    project: projectWithoutOrders,
    contentSha256: '6'.repeat(64),
    files: [
      { path: 'modules/operations/index.html', sha256: '7'.repeat(64), sizeBytes: 10 },
      { path: 'fixtures/operations.json', sha256: '8'.repeat(64), sizeBytes: 5 },
    ],
  });
}

function publishRevisionWithMissingEntryFile(db: WorkspaceDatabase): void {
  db.publishRevision({
    project: { ...project, name: '回放样例 R5' },
    contentSha256: '9'.repeat(64),
    files: [
      { path: 'modules/orders/list.html', sha256: '0'.repeat(64), sizeBytes: 12 },
      { path: 'fixtures/review-failure.json', sha256: '6'.repeat(64), sizeBytes: 6 },
    ],
  });
}

function publishRevisionWithMissingScenarioFixture(db: WorkspaceDatabase): void {
  db.publishRevision({
    project: { ...project, name: '回放样例 R6' },
    contentSha256: 'a'.repeat(64),
    files: [
      { path: 'modules/orders/list.html', sha256: '1'.repeat(64), sizeBytes: 13 },
      { path: 'modules/orders/detail.html', sha256: '2'.repeat(64), sizeBytes: 14 },
    ],
  });
}

function createFlow(overrides: Partial<RecordedFlowPayload> = {}): RecordedFlowPayload {
  return {
    flowId: 'flow-orders-1',
    workspaceId: 'ws-d10',
    name: '订单审核流程',
    revisionId: 'R1',
    entryPageId: 'orders.list',
    scenarioId: 'review-failure',
    viewport: { width: 1280, height: 720, scale: 1 },
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 2000,
    steps: [
      { stepId: 'step-1', kind: 'navigate', pageId: 'orders.list', value: '?product=ticket', offsetMs: 100 },
      { stepId: 'step-2', kind: 'click', pageId: 'orders.list', locator: { kind: 'element', stonemarkId: 'orders.list.open-detail' }, offsetMs: 500 },
      { stepId: 'step-3', kind: 'check', pageId: 'orders.detail', offsetMs: 1000, expected: { visible: true, text: '审核失败提示' } },
    ],
    ...overrides,
  };
}

function createResult(step: RecordedFlowPayload['steps'][number], index: number, status: ReplayStepResult['status'] = 'passed'): ReplayStepResult {
  return {
    stepId: step.stepId,
    index,
    status,
    startedAt: `2026-11-18T00:00:${String(index).padStart(2, '0')}.000Z`,
    durationMs: 25,
    message: status === 'passed' ? '步骤已完成' : status === 'failed' ? '步骤执行失败' : '回放已停止',
    actual: { pageId: step.pageId },
  };
}

function createRun(snapshot: RecordedFlowPayload, overrides: Partial<ReplayRunPayload> = {}): ReplayRunPayload {
  const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...flowSnapshot } = snapshot as RecordedFlowPayload & {
    version?: number;
    createdAt?: string;
    updatedAt?: string;
  };
  return {
    runId: 'run-orders-1',
    workspaceId: 'ws-d10',
    flow: flowSnapshot,
    flowVersion: 1,
    revisionId: 'R1',
    mode: 'all',
    status: 'running',
    startedAt: '2026-11-18T00:00:00.000Z',
    finishedAt: null,
    nextStepIndex: 0,
    results: [],
    error: null,
    ...overrides,
  };
}

function saveFlow(db: WorkspaceDatabase, payload = createFlow()) {
  return db.saveRecordedFlow(payload, null);
}

test('D10 保存冻结流程快照、幂等重试、CAS 和重启读取', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    const savedFlow = saveFlow(db);
    const input = createRun(savedFlow);
    const created = db.saveReplayRun(input, null);
    assert.equal(created.version, 1);
    assert.deepEqual(db.saveReplayRun(input, null), created);

    const firstResult = createResult(savedFlow.steps[0]!, 0);
    const paused = db.saveReplayRun({ ...input, status: 'paused', nextStepIndex: 1, results: [firstResult] }, 1);
    assert.equal(paused.version, 2);
    assert.throws(() => db!.saveReplayRun({ ...input, status: 'paused', nextStepIndex: 1, results: [{ ...firstResult, message: '不同载荷' }] }, 1), { code: 'REPLAY_RUN_CONFLICT' });

    const editedFlow = db.saveRecordedFlow({ ...createFlow(), name: '后续改名' }, savedFlow.version);
    assert.equal(editedFlow.version, 2);
    const completedResults = savedFlow.steps.map((step, index) => createResult(step, index));
    const completed = db.saveReplayRun({
      ...input,
      status: 'passed',
      finishedAt: '2026-11-18T00:00:10.000Z',
      nextStepIndex: 3,
      results: completedResults,
    }, 2);
    assert.equal(completed.flow.name, '订单审核流程');
    assert.equal(completed.version, 3);
    assert.throws(() => db!.saveReplayRun({
      ...input,
      status: 'stopped',
      finishedAt: '2026-11-18T00:00:11.000Z',
      nextStepIndex: 1,
      results: [createResult(savedFlow.steps[0]!, 0, 'stopped')],
    }, 3), { code: 'REPLAY_RUN_TERMINAL' });

    db.close();
    db = new WorkspaceDatabase(directory, 'ws-d10');
    assert.equal(db.getReplayRun(input.runId)?.version, 3);
    assert.equal(db.listReplayRuns(savedFlow.flowId, 0).items[0]?.runId, input.runId);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 多客户端 CAS、过期流程快照和跨工作区写入被拒绝', () => {
  const directory = createDirectory();
  let first: WorkspaceDatabase | undefined;
  let second: WorkspaceDatabase | undefined;
  try {
    first = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(first);
    const savedFlow = saveFlow(first);
    const input = createRun(savedFlow);
    first.saveReplayRun(input, null);

    second = new WorkspaceDatabase(directory, 'ws-d10');
    const oldCopy = second.getReplayRun(input.runId)!;
    const { version: oldVersion, createdAt: _createdAt, updatedAt: _updatedAt, ...oldPayload } = oldCopy;
    const firstResult = createResult(savedFlow.steps[0]!, 0);
    first.saveReplayRun({ ...input, status: 'paused', nextStepIndex: 1, results: [firstResult] }, oldVersion);
    assert.throws(() => second!.saveReplayRun({
      ...oldPayload,
      status: 'paused',
      nextStepIndex: 1,
      results: [{ ...firstResult, message: '并发修改的载荷' }],
    }, oldVersion), { code: 'REPLAY_RUN_CONFLICT' });

    first.saveRecordedFlow({ ...createFlow(), name: '版本已变更' }, savedFlow.version);
    assert.throws(() => first!.saveReplayRun(createRun(savedFlow, { runId: 'run-stale-flow' }), null), { code: 'REPLAY_RUN_FLOW_CONFLICT' });
    assert.throws(() => first!.saveReplayRun(createRun(savedFlow, { runId: 'run-other-workspace', workspaceId: 'ws-other' }), null), { code: 'WORKSPACE_MISMATCH' });
  } finally {
    second?.close();
    first?.close();
    cleanDirectory(directory);
  }
});

test('D10 允许 R1 流程在 R2 回放，保留目标修订中的错误页面结果', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    publishSecondRevisionWithoutDetail(db);
    const savedFlow = saveFlow(db);
    const input = createRun(savedFlow, { revisionId: 'R2', status: 'paused' });
    const created = db.saveReplayRun(input, null);
    assert.equal(created.revisionId, 'R2');
    assert.equal(created.flow.revisionId, 'R1');

    const result = { ...createResult(savedFlow.steps[0]!, 0, 'failed'), actual: { pageId: 'operations.home' } };
    const failed = db.saveReplayRun({
      ...input,
      status: 'failed',
      finishedAt: '2026-11-18T00:00:10.000Z',
      nextStepIndex: 1,
      results: [result],
      error: 'R2 实际进入了运营看板',
    }, created.version);
    assert.equal(failed.results[0]?.actual?.pageId, 'operations.home');
    const invalidActualPage = { ...createResult(savedFlow.steps[0]!, 0), actual: { pageId: 'removed.page' } };
    assert.throws(() => db!.saveReplayRun({
      ...input,
      runId: 'run-unregistered-page',
      status: 'paused',
      nextStepIndex: 1,
      results: [invalidActualPage],
    }, null), { code: 'INVALID_REPLAY_RUN' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 不允许回放目标修订缺失冻结入口或场景', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    publishRevisionWithDifferentScenario(db);
    publishRevisionWithDifferentEntry(db);
    publishRevisionWithMissingEntryFile(db);
    publishRevisionWithMissingScenarioFixture(db);
    const savedFlow = saveFlow(db);
    assert.throws(() => db!.saveReplayRun(createRun(savedFlow, { runId: 'run-missing-scenario', revisionId: 'R2' }), null), { code: 'INVALID_REPLAY_RUN' });
    assert.throws(() => db!.saveReplayRun(createRun(savedFlow, { runId: 'run-missing-entry', revisionId: 'R3' }), null), { code: 'INVALID_REPLAY_RUN' });
    const flowWithDetailEntry = saveFlow(db, createFlow({ flowId: 'flow-detail-entry', entryPageId: 'orders.detail' }));
    assert.throws(() => db!.saveReplayRun(createRun(flowWithDetailEntry, { runId: 'run-entry-file-missing', revisionId: 'R4' }), null), { code: 'INVALID_REPLAY_RUN' });
    assert.throws(() => db!.saveReplayRun(createRun(savedFlow, { runId: 'run-fixture-missing', revisionId: 'R5' }), null), { code: 'INVALID_REPLAY_RUN' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 回放保留用户明确选择的入口，允许入口不同于场景默认值或无场景', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    const scenarioFlow = saveFlow(db, createFlow({ flowId: 'flow-explicit-scene-entry', entryPageId: 'orders.detail' }));
    const noScenarioFlow = saveFlow(db, createFlow({ flowId: 'flow-explicit-no-scene-entry', entryPageId: 'orders.detail', scenarioId: null }));
    const scenarioRun = db.saveReplayRun(createRun(scenarioFlow, { runId: 'run-explicit-scene-entry' }), null);
    const noScenarioRun = db.saveReplayRun(createRun(noScenarioFlow, { runId: 'run-explicit-no-scene-entry' }), null);
    assert.equal(scenarioRun.flow.entryPageId, 'orders.detail');
    assert.equal(scenarioRun.flow.scenarioId, 'review-failure');
    assert.equal(noScenarioRun.flow.entryPageId, 'orders.detail');
    assert.equal(noScenarioRun.flow.scenarioId, null);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 步骤结果只追加连续前缀，证据必须在工作区落盘，终态不可修改', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    db.referenceObject('evidence-run', { sha256: 'd'.repeat(64), sizeBytes: 12 });
    const savedFlow = saveFlow(db);
    const input = createRun(savedFlow);
    db.saveReplayRun(input, null);
    const passed = { ...createResult(savedFlow.steps[0]!, 0), evidenceId: 'evidence-run' };
    const paused = { ...input, status: 'paused' as const, nextStepIndex: 1, results: [passed] };
    db.saveReplayRun(paused, 1);

    assert.throws(() => db!.saveReplayRun({
      ...paused,
      results: [{ ...passed, message: '篡改既有结果' }],
    }, 2), { code: 'REPLAY_RUN_PREFIX_CONFLICT' });
    assert.throws(() => db!.saveReplayRun({
      ...input,
      runId: 'run-skip',
      status: 'paused',
      nextStepIndex: 2,
      results: [passed, createResult(savedFlow.steps[2]!, 2)],
    }, null), { code: 'INVALID_REPLAY_RUN' });
    assert.throws(() => db!.saveReplayRun({
      ...input,
      runId: 'run-evidence',
      status: 'paused',
      nextStepIndex: 1,
      results: [{ ...passed, evidenceId: 'missing-evidence' }],
    }, null), { code: 'INVALID_REPLAY_RUN' });

    const failed = db.saveReplayRun({
      ...input,
      status: 'failed',
      finishedAt: '2026-11-18T00:00:10.000Z',
      nextStepIndex: 2,
      results: [passed, createResult(savedFlow.steps[1]!, 1, 'failed')],
      error: '第二步失败',
    }, 2);
    const { version, createdAt: _createdAt, updatedAt: _updatedAt, ...terminalPayload } = failed;
    assert.throws(() => db!.saveReplayRun({ ...terminalPayload, error: '修改终态' }, version), { code: 'REPLAY_RUN_TERMINAL' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 服务重启恢复已完成前缀并停止未执行步骤', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    const savedFlow = saveFlow(db);
    const input = createRun(savedFlow, { status: 'paused' });
    const firstResult = createResult(savedFlow.steps[0]!, 0);
    db.saveReplayRun(input, null);
    db.saveReplayRun({ ...input, nextStepIndex: 1, results: [firstResult] }, 1);
    assert.equal(db.recoverInterruptedReplayRuns(), 1);

    const recovered = db.getReplayRun(input.runId)!;
    assert.equal(recovered.status, 'stopped');
    assert.equal(recovered.version, 3);
    assert.equal(recovered.results.length, 2);
    assert.deepEqual(recovered.results[0], firstResult);
    assert.equal(recovered.results[1]?.status, 'stopped');
    assert.equal(db.recoverInterruptedReplayRuns(), 0);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 V5 升级保留 D09 流程并创建回放表', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  let raw: DatabaseSync | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    const savedFlow = saveFlow(db);
    db.close();
    db = undefined;

    raw = new DatabaseSync(join(directory, 'reviews.sqlite3'));
    const currentSchemaVersion = Number((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    raw.exec('DROP TABLE ai_host_runs; DROP TABLE ai_host_configurations; DROP TABLE transfer_merge_receipts; DROP TABLE published_review_targets; DROP TABLE published_flows; DROP TABLE replay_runs; PRAGMA user_version=5');
    raw.close();
    raw = undefined;

    db = new WorkspaceDatabase(directory, 'ws-d10');
    assert.equal(db.getRecordedFlow(savedFlow.flowId)?.version, 1);
    assert.equal(db.saveReplayRun(createRun(savedFlow), null).version, 1);
    raw = new DatabaseSync(join(directory, 'reviews.sqlite3'));
    assert.equal(Number((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), currentSchemaVersion);
    assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='transfer_merge_receipts'").get());
  } finally {
    raw?.close();
    db?.close();
    cleanDirectory(directory);
  }
});

test('D10 列表按流程筛选并稳定分页 50 项', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d10');
    publishInitialRevision(db);
    const savedFlow = saveFlow(db);
    for (let index = 0; index < 52; index++) {
      const input = createRun(savedFlow, {
        runId: `run-${String(index).padStart(2, '0')}`,
        startedAt: `2026-11-18T00:${String(index).padStart(2, '0')}:00.000Z`,
      });
      db.saveReplayRun(input, null);
    }

    const firstPage = db.listReplayRuns(savedFlow.flowId, 0);
    assert.equal(firstPage.items.length, 50);
    assert.equal(firstPage.nextOffset, 50);
    assert.equal(db.listReplayRuns('other-flow', 0).items.length, 0);
    assert.equal(db.listReplayRuns(savedFlow.flowId, 50).items.length, 2);
    assert.deepEqual(db.listReplayRuns(savedFlow.flowId, 0).items.map(item => item.runId), firstPage.items.map(item => item.runId));
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});
