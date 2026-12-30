import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, realpath as fsRealpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { GlobalOverview, Project } from '../src/contracts/index.js';
import {
  createEmptyGlobalOverview,
  formatLocalDateKey,
  parseGlobalOverviewRangeInput,
} from '../src/contracts/global-overview.js';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import {
  buildGlobalOverview,
  type GlobalOverviewWorkspaceEntry,
} from '../src/workspace-service/global-overview.js';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { managementKeyPath } from '../src/workspace-service/management-key.js';

const repo = path.resolve('.');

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

async function createWorkspaceFixture(
  rootDir: string,
  dirName: string,
  workspaceId: string,
  projectId: string,
  projectName: string,
  initDatabase = true,
): Promise<{ directory: string; dbPath: string }> {
  const directory = path.join(rootDir, dirName);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'index.html'), `<h1>${projectName}</h1>`);
  await writeFile(
    path.join(directory, 'stonemark.project.json'),
    JSON.stringify(makeProject(projectId, projectName), null, 2),
  );
  const storageDir = path.join(directory, '.stonemark');
  const dbPath = path.join(storageDir, 'reviews.sqlite3');
  if (initDatabase) {
    await mkdir(storageDir, { recursive: true });
    const db = new WorkspaceDatabase(storageDir, workspaceId);
    db.close();
  }
  return { directory: await fsRealpath(directory), dbPath };
}

function makeDraftPayload(
  workspaceId: string,
  reviewId: string,
  expected: string,
  severity: 'low' | 'normal' | 'high' | 'blocking',
  capturedAt: string,
) {
  return {
    reviewId,
    evidence: {
      evidenceId: `ev-${reviewId}`,
      workspaceId,
      revisionId: 'R1',
      pageId: 'page-home',
      path: 'index.html',
      target: { kind: 'page' as const },
      screenshot: `shot-${reviewId}`,
      viewport: { width: 1280, height: 800 },
      scroll: { x: 0, y: 0 },
      capturedAt,
    },
    fields: {
      expected,
      actual: '现状描述',
      severity,
      reproduction: '',
    },
    attachments: [],
  };
}

function insertDraft(
  db: DatabaseSync,
  workspaceId: string,
  reviewId: string,
  expected: string,
  severity: 'low' | 'normal' | 'high' | 'blocking',
  createdAt: string,
  updatedAt = createdAt,
): void {
  const payload = makeDraftPayload(workspaceId, reviewId, expected, severity, createdAt);
  db.prepare(
    'INSERT INTO review_drafts(review_id, payload, version, created_at, updated_at) VALUES(?, ?, ?, ?, ?)',
  ).run(reviewId, JSON.stringify(payload), 1, createdAt, updatedAt);
}

function insertIssue(
  db: DatabaseSync,
  workspaceId: string,
  reviewId: string,
  expected: string,
  severity: 'low' | 'normal' | 'high' | 'blocking',
  status: string,
  batchId: string | null,
  createdAt: string,
  updatedAt: string,
  draftUpdatedAt = createdAt,
): void {
  insertDraft(db, workspaceId, reviewId, expected, severity, createdAt, draftUpdatedAt);
  const draft = {
    ...makeDraftPayload(workspaceId, reviewId, expected, severity, createdAt),
    version: 1,
    createdAt,
    updatedAt: draftUpdatedAt,
  };
  const issuePayload = { reviewId, draft };
  db.prepare(
    `INSERT INTO review_issues(
      review_id, payload, status, batch_id, attempt_id, base_revision_id,
      target_revision_id, review_revision_id, report_json, updated_at
    ) VALUES(?, ?, ?, ?, NULL, 'R1', 'R1', NULL, NULL, ?)`,
  ).run(reviewId, JSON.stringify(issuePayload), status, batchId, updatedAt);
}

function insertEvent(
  db: DatabaseSync,
  reviewId: string,
  at: string,
  kind: string,
  message = '事件说明',
): void {
  db.prepare(
    'INSERT INTO feedback_events(review_id, at, kind, message, revision_id, attempt_id) VALUES(?, ?, ?, ?, NULL, NULL)',
  ).run(reviewId, at, kind, message);
}

function insertFlow(db: DatabaseSync, workspaceId: string, flowId: string, updatedAt: string): void {
  const payload = {
    flowId,
    workspaceId,
    name: `流程 ${flowId}`,
    revisionId: 'R1',
    entryPageId: 'page-home',
    scenarioId: null,
    viewport: { width: 1280, height: 800 },
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 1000,
    steps: [{ stepId: 's1', kind: 'click', pageId: 'page-home', offsetMs: 100 }],
  };
  db.prepare(
    'INSERT INTO recorded_flows(flow_id, payload, version, created_at, updated_at) VALUES(?, ?, 1, ?, ?)',
  ).run(flowId, JSON.stringify(payload), updatedAt, updatedAt);
}

function insertReplayRun(
  db: DatabaseSync,
  workspaceId: string,
  runId: string,
  flowId: string,
  status: string,
  updatedAt: string,
): void {
  const payload = { runId, workspaceId, flowId, status };
  db.prepare(
    'INSERT INTO replay_runs(run_id, flow_id, status, payload, version, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, ?)',
  ).run(runId, flowId, status, JSON.stringify(payload), updatedAt, updatedAt);
}

function localTimeIso(baseNow: Date, daysOffset: number, hours: number, minutes = 0): string {
  const date = new Date(
    baseNow.getFullYear(),
    baseNow.getMonth(),
    baseNow.getDate() + daysOffset,
    hours,
    minutes,
    0,
    0,
  );
  return date.toISOString();
}

test('空工作区列表返回结构完整且无数据的全局汇总', async () => {
  const now = new Date(2026, 4, 15, 14, 30, 0, 0);
  const overview = await buildGlobalOverview([], { now });
  const empty = createEmptyGlobalOverview(now);

  assert.deepEqual(overview, empty);
  assert.equal(overview.generatedAt, now.toISOString());
  assert.equal(overview.summary.projectsTotal, 0);
  assert.equal(overview.summary.projectsActive7d, 0);
  assert.equal(overview.summary.issuesTotal, 0);
  assert.equal(overview.summary.avgCloseMinutes, null);
  assert.equal(overview.summary.medianCloseMinutes, null);
  assert.equal(overview.summary.firstPassRate, null);
  assert.deepEqual(overview.priorities, [
    { key: 'high', total: 0, open: 0 },
    { key: 'medium', total: 0, open: 0 },
    { key: 'low', total: 0, open: 0 },
  ]);
  assert.equal(overview.trend14d.length, 14);
  assert.equal(overview.trend14d[0]!.date, '2026-05-02');
  assert.equal(overview.trend14d[13]!.date, '2026-05-15');
  assert.equal(overview.heatmap28d.length, 28);
  assert.equal(overview.heatmap28d[0]!.date, '2026-04-18');
  assert.equal(overview.heatmap28d[27]!.date, '2026-05-15');
  assert.deepEqual(overview.closeHistogram, [
    { bucket: '<10m', count: 0 },
    { bucket: '10-30m', count: 0 },
    { bucket: '30-60m', count: 0 },
    { bucket: '1-3h', count: 0 },
    { bucket: '>3h', count: 0 },
  ]);
  assert.deepEqual(overview.reviewQueue, []);
});

test('跨多项目聚合状态分组、优先级、闭环耗时直方图、一次通过率、趋势热力图、流程及排序规则', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-global-overview-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);

  try {
    // 项目 1（活跃）：覆盖草稿/退回/重定位/续接/AI 处理/待复验/通过 + 流程回放
    const p1 = await createWorkspaceFixture(sandbox, 'proj-alpha', 'ws-alpha', 'proj-alpha', '阿尔法商城');
    const db1 = new DatabaseSync(p1.dbPath);
    try {
      // 1. 纯草稿（仅在 review_drafts，不在 review_issues），今天新建
      insertDraft(db1, 'ws-alpha', 'rev-draft', '修复顶部导航对齐', 'blocking', localTimeIso(now, 0, 9, 0));

      // 2. returned（草稿与 issue 同时存在，不应重复计数；以 draft_updated_at 为准）
      insertIssue(
        db1, 'ws-alpha', 'rev-returned', '结算按钮点击无反馈', 'high', 'returned', 'batch-1',
        localTimeIso(now, -2, 10, 0),
        localTimeIso(now, -2, 11, 0),
        localTimeIso(now, -1, 14, 0),
      );

      // 3. needsRelocation
      insertIssue(
        db1, 'ws-alpha', 'rev-reloc', '弹窗遮罩层级错乱', 'normal', 'needsRelocation', 'batch-1',
        localTimeIso(now, -3, 10, 0),
        localTimeIso(now, -3, 12, 0),
      );

      // 4. continuable
      insertIssue(
        db1, 'ws-alpha', 'rev-cont', '列表分页切换闪烁', 'low', 'continuable', 'batch-1',
        localTimeIso(now, -4, 10, 0),
        localTimeIso(now, -4, 10, 30),
      );

      // 5. unclaimed (AI)
      insertIssue(
        db1, 'ws-alpha', 'rev-unclaimed', '搜索框缺少防抖', 'normal', 'unclaimed', 'batch-2',
        localTimeIso(now, -1, 9, 0),
        localTimeIso(now, -1, 9, 0),
      );

      // 6. processing (AI)
      insertIssue(
        db1, 'ws-alpha', 'rev-proc', '表单校验文案不清', 'high', 'processing', 'batch-2',
        localTimeIso(now, -1, 10, 0),
        localTimeIso(now, -1, 10, 15),
      );

      // 7. waitingRevision (AI)
      insertIssue(
        db1, 'ws-alpha', 'rev-wait', '暗黑模式分割线过亮', 'low', 'waitingRevision', 'batch-2',
        localTimeIso(now, 0, 10, 0),
        localTimeIso(now, 0, 10, 20),
      );

      // 8. readyForReview
      insertIssue(
        db1, 'ws-alpha', 'rev-ready-1', '订单详情页金额换行', 'blocking', 'readyForReview', 'batch-3',
        localTimeIso(now, -1, 11, 0),
        localTimeIso(now, 0, 15, 0),
      );

      // 9. passed #1：闭环 5 分钟（<10m），一次通过
      const pass1Create = localTimeIso(now, 0, 11, 0);
      const pass1Done = localTimeIso(now, 0, 11, 5);
      insertIssue(db1, 'ws-alpha', 'rev-pass-1', '标题间距过窄', 'low', 'passed', 'batch-3', pass1Create, pass1Done);
      insertEvent(db1, 'rev-pass-1', pass1Done, 'passed', '复验通过');

      // 10. passed #2：闭环 20 分钟（10-30m），曾被退回 -> 非一次通过
      const pass2Create = localTimeIso(now, -2, 14, 0);
      const pass2Return = localTimeIso(now, -2, 14, 10);
      const pass2Done = localTimeIso(now, -2, 14, 20);
      insertIssue(db1, 'ws-alpha', 'rev-pass-2', '价格小数位缺失', 'high', 'passed', 'batch-3', pass2Create, pass2Done);
      insertEvent(db1, 'rev-pass-2', pass2Return, 'returned', '首次复验不通过');
      insertEvent(db1, 'rev-pass-2', pass2Done, 'passed', '二次复验通过');

      // 流程与回放（共 4 条：1 pass、1 fail、2 unrun）
      insertFlow(db1, 'ws-alpha', 'flow-1', localTimeIso(now, -2, 9, 0));
      insertReplayRun(db1, 'ws-alpha', 'run-1a', 'flow-1', 'failed', localTimeIso(now, -2, 9, 10));
      insertReplayRun(db1, 'ws-alpha', 'run-1b', 'flow-1', 'passed', localTimeIso(now, -1, 9, 10));

      insertFlow(db1, 'ws-alpha', 'flow-2', localTimeIso(now, -2, 9, 5));
      insertReplayRun(db1, 'ws-alpha', 'run-2a', 'flow-2', 'passed', localTimeIso(now, -2, 9, 15));
      insertReplayRun(db1, 'ws-alpha', 'run-2b', 'flow-2', 'failed', localTimeIso(now, -1, 9, 15));

      insertFlow(db1, 'ws-alpha', 'flow-3', localTimeIso(now, -2, 9, 20)); // 未运行
      insertFlow(db1, 'ws-alpha', 'flow-4', localTimeIso(now, -2, 9, 25));
      insertReplayRun(db1, 'ws-alpha', 'run-4a', 'flow-4', 'stopped', localTimeIso(now, -1, 9, 25)); // 非 pass/fail 计入 unrun
    } finally {
      db1.close();
    }

    // 项目 2（活跃）：补充 30-60m / 1-3h / >3h 三个直方图桶 + 20 天前热力点（在 28d 内、14d 外）
    const p2 = await createWorkspaceFixture(sandbox, 'proj-beta', 'ws-beta', 'proj-beta', '贝塔工作台');
    const db2 = new DatabaseSync(p2.dbPath);
    try {
      // passed #3：45 分钟（30-60m），一次通过，在 20 天前（仅进 heatmap28d，不进 trend14d）
      const p3Create = localTimeIso(now, -20, 10, 0);
      const p3Done = localTimeIso(now, -20, 10, 45);
      insertIssue(db2, 'ws-beta', 'rev-b1', '表格列宽错位', 'normal', 'passed', 'batch-b', p3Create, p3Done);
      insertEvent(db2, 'rev-b1', p3Done, 'passed', '通过');

      // passed #4：120 分钟（1-3h），一次通过，今天通过
      const p4Create = localTimeIso(now, 0, 8, 0);
      const p4Done = localTimeIso(now, 0, 10, 0);
      insertIssue(db2, 'ws-beta', 'rev-b2', '导出编码乱码', 'high', 'passed', 'batch-b', p4Create, p4Done);
      insertEvent(db2, 'rev-b2', p4Done, 'passed', '通过');

      // passed #5：240 分钟（>3h），一次通过，今天通过
      const p5Create = localTimeIso(now, 0, 6, 0);
      const p5Done = localTimeIso(now, 0, 10, 0);
      insertIssue(db2, 'ws-beta', 'rev-b3', '侧边栏收起异常', 'low', 'passed', 'batch-b', p5Create, p5Done);
      insertEvent(db2, 'rev-b3', p5Done, 'passed', '通过');

      // readyForReview（更新时间比项目 1 更新）
      insertIssue(
        db2, 'ws-beta', 'rev-ready-b', '权限提示文案优化', 'normal', 'readyForReview', 'batch-b2',
        localTimeIso(now, -1, 8, 0),
        localTimeIso(now, 0, 16, 30),
      );
    } finally {
      db2.close();
    }

    // 项目 3（活跃，超过 7 天无打开且无数据更新，测试 projectsActive7d 与排序）
    const p3 = await createWorkspaceFixture(sandbox, 'proj-gamma', 'ws-gamma', 'proj-gamma', '伽马旧项目');
    const db3 = new DatabaseSync(p3.dbPath);
    try {
      const oldTime = localTimeIso(now, -40, 10, 0);
      insertIssue(db3, 'ws-gamma', 'rev-g1', '历史已通过问题', 'low', 'passed', 'batch-g', oldTime, oldTime);
      insertEvent(db3, 'rev-g1', oldTime, 'passed', '历史通过');
    } finally {
      db3.close();
    }

    // 项目 4（活跃，空项目但 1 天前打开过，验证 lastOpenedAt 触发 projectsActive7d 与排序优先级）
    const p4 = await createWorkspaceFixture(sandbox, 'proj-delta', 'ws-delta', 'proj-delta', '德尔塔新项目');

    // 项目 5（已归档）和项目 6（回收站），必须被过滤排除
    const pArchived = await createWorkspaceFixture(sandbox, 'proj-arch', 'ws-arch', 'proj-arch', '已归档项目');
    const dbArch = new DatabaseSync(pArchived.dbPath);
    try {
      insertDraft(dbArch, 'ws-arch', 'rev-arch', '不应统计', 'blocking', localTimeIso(now, 0, 12, 0));
    } finally {
      dbArch.close();
    }
    const pDeleted = await createWorkspaceFixture(sandbox, 'proj-del', 'ws-del', 'proj-del', '回收站项目');
    const dbDel = new DatabaseSync(pDeleted.dbPath);
    try {
      insertDraft(dbDel, 'ws-del', 'rev-del', '不应统计', 'blocking', localTimeIso(now, 0, 12, 0));
    } finally {
      dbDel.close();
    }

    const entries: GlobalOverviewWorkspaceEntry[] = [
      { workspaceId: 'ws-delta', directory: p4.directory, projectId: 'proj-delta', lifecycle: 'active', lastOpenedAt: localTimeIso(now, -1, 12, 0) },
      { workspaceId: 'ws-gamma', directory: p3.directory, projectId: 'proj-gamma', lifecycle: 'active', lastOpenedAt: localTimeIso(now, -30, 12, 0) },
      { workspaceId: 'ws-beta', directory: p2.directory, projectId: 'proj-beta', lifecycle: 'active', lastOpenedAt: localTimeIso(now, -10, 12, 0) },
      { workspaceId: 'ws-alpha', directory: p1.directory, projectId: 'proj-alpha', lifecycle: 'active', lastOpenedAt: localTimeIso(now, -2, 12, 0) },
      { workspaceId: 'ws-arch', directory: pArchived.directory, projectId: 'proj-arch', lifecycle: 'archived', lastOpenedAt: localTimeIso(now, 0, 12, 0) },
      { workspaceId: 'ws-del', directory: pDeleted.directory, projectId: 'proj-del', lifecycle: 'deleted', lastOpenedAt: localTimeIso(now, 0, 12, 0) },
    ];

    const overview = await buildGlobalOverview(entries, { now });

    // 汇总验证
    assert.equal(overview.summary.projectsTotal, 4);
    // alpha(有今天更新)、beta(有今天更新)、delta(1天前打开) 活跃；gamma 40天前更新且30天前打开 -> 不活跃
    assert.equal(overview.summary.projectsActive7d, 3);
    // alpha 10 + beta 4 + gamma 1 + delta 0 = 15
    assert.equal(overview.summary.issuesTotal, 15);
    assert.equal(overview.summary.draftOrReturned, 4); // draft + returned + needsRelocation + continuable
    assert.equal(overview.summary.aiProcessing, 3);    // unclaimed + processing + waitingRevision
    assert.equal(overview.summary.readyForReview, 2);  // rev-ready-1 + rev-ready-b
    assert.equal(overview.summary.passed, 6);          // alpha 2 + beta 3 + gamma 1
    assert.equal(
      overview.summary.draftOrReturned + overview.summary.aiProcessing + overview.summary.readyForReview + overview.summary.passed,
      overview.summary.issuesTotal,
    );

    // 闭环耗时：6 个已通过问题分别为 [0(gamma), 5, 20, 45, 120, 240] 分钟
    // 平均：(0+5+20+45+120+240)/6 = 430/6 = 71.666... -> 72
    // 中位数：(20 + 45) / 2 = 32.5 -> 33
    assert.equal(overview.summary.avgCloseMinutes, 72);
    assert.equal(overview.summary.medianCloseMinutes, 33);
    // 6 个已通过问题中仅 rev-pass-2 被退回过 -> 5/6 = 83.33% -> 83
    assert.equal(overview.summary.firstPassRate, 83);

    // 直方图分布：<10m 有 2 个(0m, 5m)，其余 4 桶各 1 个
    assert.deepEqual(overview.closeHistogram, [
      { bucket: '<10m', count: 2 },
      { bucket: '10-30m', count: 1 },
      { bucket: '30-60m', count: 1 },
      { bucket: '1-3h', count: 1 },
      { bucket: '>3h', count: 1 },
    ]);

    // 流程统计
    assert.equal(overview.summary.flowsTotal, 4);
    assert.equal(overview.summary.flowsPass, 1);
    assert.equal(overview.summary.flowsFail, 1);
    assert.equal(overview.summary.flowsUnrun, 2);

    // 优先级统计：
    // high(blocking+high): alpha(draft:blocking, returned:high, proc:high, ready1:blocking, pass2:high) + beta(pass4:high) = 6 total, 4 open
    // medium(normal): alpha(reloc, unclaimed) + beta(pass3, ready-b) = 4 total, 3 open
    // low: alpha(cont, wait, pass1) + beta(pass5) + gamma(g1) = 5 total, 2 open
    assert.deepEqual(overview.priorities, [
      { key: 'high', total: 6, open: 4 },
      { key: 'medium', total: 4, open: 3 },
      { key: 'low', total: 5, open: 2 },
    ]);

    // 项目排序：未闭环数降序(alpha=8, beta=1, gamma=0, delta=0) -> 总问题数降序(gamma=1 > delta=0)
    assert.deepEqual(
      overview.projects.map((p) => p.workspaceId),
      ['ws-alpha', 'ws-beta', 'ws-gamma', 'ws-delta'],
    );
    assert.equal(overview.projects[0]!.name, '阿尔法商城');
    assert.equal(overview.projects[0]!.highOpen, 4);
    assert.equal(overview.projects[0]!.flowsPass, 1);
    assert.equal(overview.projects[0]!.flowsTotal, 4);

    // 14 天趋势：今天 created = rev-draft + rev-wait + rev-pass-1 + rev-b2 + rev-b3 = 5；今天 passed = rev-pass-1 + rev-b2 + rev-b3 = 3
    const todayKey = formatLocalDateKey(now);
    const todayTrend = overview.trend14d.find((d) => d.date === todayKey);
    assert.deepEqual(todayTrend, { date: todayKey, created: 5, passed: 3 });

    // 20 天前不在 trend14d 中，但在 heatmap28d 中（rev-b1 创建 + 更新 + passed 事件 = 3）
    const day20Key = formatLocalDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 20));
    assert.equal(overview.trend14d.some((d) => d.date === day20Key), false);
    const day20Heat = overview.heatmap28d.find((d) => d.date === day20Key);
    assert.equal(day20Heat?.count, 3);

    // reviewQueue 按 updatedAt 降序（beta 16:30 在 alpha 15:00 前）
    assert.equal(overview.reviewQueue.length, 2);
    assert.equal(overview.reviewQueue[0]!.reviewId, 'rev-ready-b');
    assert.equal(overview.reviewQueue[0]!.projectName, '贝塔工作台');
    assert.equal(overview.reviewQueue[0]!.priority, 'medium');
    assert.equal(overview.reviewQueue[1]!.reviewId, 'rev-ready-1');
    assert.equal(overview.reviewQueue[1]!.priority, 'high');
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('reviewQueue 按 updatedAt 降序截取前 12 条，同未闭环与总问题数项目按 lastOpenedAt 降序', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-global-queue-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);

  try {
    const p1 = await createWorkspaceFixture(sandbox, 'q1', 'ws-q1', 'proj-q1', '队列项目一');
    const p2 = await createWorkspaceFixture(sandbox, 'q2', 'ws-q2', 'proj-q2', '队列项目二');
    const db1 = new DatabaseSync(p1.dbPath);
    const db2 = new DatabaseSync(p2.dbPath);
    try {
      for (let i = 1; i <= 8; i += 1) {
        const ts = new Date(now.getTime() - i * 60_000).toISOString();
        insertIssue(db1, 'ws-q1', `q1-${i}`, `项目一待复验 #${i}`, 'high', 'readyForReview', 'b1', ts, ts);
      }
      for (let i = 1; i <= 7; i += 1) {
        const ts = new Date(now.getTime() - (i * 60_000 + 30_000)).toISOString();
        insertIssue(db2, 'ws-q2', `q2-${i}`, `项目二待复验 #${i}`, 'normal', 'readyForReview', 'b2', ts, ts);
      }
    } finally {
      db1.close();
      db2.close();
    }

    const pEmptyOld = await createWorkspaceFixture(sandbox, 'empty-old', 'ws-e1', 'proj-e1', '空项目早');
    const pEmptyNew = await createWorkspaceFixture(sandbox, 'empty-new', 'ws-e2', 'proj-e2', '空项目晚');

    const overview = await buildGlobalOverview([
      { workspaceId: 'ws-q1', directory: p1.directory, projectId: 'proj-q1', lifecycle: 'active' },
      { workspaceId: 'ws-q2', directory: p2.directory, projectId: 'proj-q2', lifecycle: 'active' },
      { workspaceId: 'ws-e1', directory: pEmptyOld.directory, projectId: 'proj-e1', lifecycle: 'active', lastOpenedAt: localTimeIso(now, -5, 10) },
      { workspaceId: 'ws-e2', directory: pEmptyNew.directory, projectId: 'proj-e2', lifecycle: 'active', lastOpenedAt: localTimeIso(now, -1, 10) },
    ], { now });

    assert.equal(overview.reviewQueue.length, 12);
    for (let i = 1; i < overview.reviewQueue.length; i += 1) {
      assert.ok(Date.parse(overview.reviewQueue[i - 1]!.updatedAt) >= Date.parse(overview.reviewQueue[i]!.updatedAt));
    }
    assert.equal(overview.reviewQueue[0]!.reviewId, 'q1-1');
    assert.equal(overview.reviewQueue[1]!.reviewId, 'q2-1');

    assert.deepEqual(
      overview.projects.map((p) => p.workspaceId),
      ['ws-q1', 'ws-q2', 'ws-e2', 'ws-e1'],
    );
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('损坏单库、未初始化库、目录丢失和符号链接数据库均安全容错并计入 projectsTotal', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-global-resilience-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);

  try {
    // 1. 正常项目
    const ok = await createWorkspaceFixture(sandbox, 'ok', 'ws-ok', 'proj-ok', '健康项目');
    const dbOk = new DatabaseSync(ok.dbPath);
    try {
      insertDraft(dbOk, 'ws-ok', 'rev-ok', '健康草稿', 'high', localTimeIso(now, 0, 10, 0));
    } finally {
      dbOk.close();
    }

    // 2. 未初始化 .stonemark/reviews.sqlite3 的项目
    const uninit = await createWorkspaceFixture(sandbox, 'uninit', 'ws-uninit', 'proj-uninit', '未初始化项目', false);

    // 3. 目录丢失项目
    const missingDir = path.join(sandbox, 'does-not-exist');

    // 4. 数据库损坏项目
    const corrupt = await createWorkspaceFixture(sandbox, 'corrupt', 'ws-corrupt', 'proj-corrupt', '损坏库项目', false);
    await mkdir(path.join(corrupt.directory, '.stonemark'), { recursive: true });
    await writeFile(corrupt.dbPath, 'NOT A VALID SQLITE FILE CORRUPTED BYTES');

    // 5. 符号链接数据库项目（安全校验必须拒绝跟随，绝不能读取健康项目的数据库）
    const symlinkProj = await createWorkspaceFixture(sandbox, 'symlink-proj', 'ws-symlink', 'proj-symlink', '符号链接项目', false);
    await mkdir(path.join(symlinkProj.directory, '.stonemark'), { recursive: true });
    await symlink(ok.dbPath, symlinkProj.dbPath);

    const overview = await buildGlobalOverview([
      { workspaceId: 'ws-ok', directory: ok.directory, projectId: 'proj-ok', lifecycle: 'active' },
      { workspaceId: 'ws-uninit', directory: uninit.directory, projectId: 'proj-uninit', lifecycle: 'active' },
      { workspaceId: 'ws-missing', directory: missingDir, projectId: 'proj-missing', lifecycle: 'active' },
      { workspaceId: 'ws-corrupt', directory: corrupt.directory, projectId: 'proj-corrupt', lifecycle: 'active' },
      { workspaceId: 'ws-symlink', directory: symlinkProj.directory, projectId: 'proj-symlink', lifecycle: 'active' },
    ], { now });

    assert.equal(overview.summary.projectsTotal, 5);
    assert.equal(overview.summary.issuesTotal, 1);
    assert.equal(overview.summary.draftOrReturned, 1);
    assert.equal(overview.projects.length, 5);
    assert.equal(overview.projects[0]!.workspaceId, 'ws-ok');
    assert.equal(overview.projects[0]!.total, 1);

    for (const id of ['ws-uninit', 'ws-missing', 'ws-corrupt', 'ws-symlink']) {
      const item = overview.projects.find((p) => p.workspaceId === id);
      assert.ok(item, `缺少容错项目 ${id}`);
      assert.equal(item.total, 0);
      assert.equal(item.flowsTotal, 0);
      assert.equal(item.updatedAt, null);
    }
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('buildGlobalOverview 支持 7/14/30 天与自定义起止日期趋势聚合，并严格校验非法日期范围', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-global-range-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);

  try {
    const proj = await createWorkspaceFixture(sandbox, 'range-proj', 'ws-range', 'proj-range', '周期统计项目');
    const db = new DatabaseSync(proj.dbPath);
    try {
      // 25 天前创建、24 天前通过（落入 30d，不落入 trend14d）
      insertIssue(
        db, 'ws-range', 'rev-25d', '25 天前问题', 'high', 'passed', 'b-range',
        localTimeIso(now, -25, 9, 0),
        localTimeIso(now, -24, 10, 0),
      );
      insertEvent(db, 'rev-25d', localTimeIso(now, -24, 10, 0), 'passed', '通过');

      // 60 天前创建且当天通过（仅落入自定义历史区间）
      insertIssue(
        db, 'ws-range', 'rev-60d', '60 天前问题', 'normal', 'passed', 'b-range',
        localTimeIso(now, -60, 11, 0),
        localTimeIso(now, -60, 12, 0),
      );
      insertEvent(db, 'rev-60d', localTimeIso(now, -60, 12, 0), 'passed', '通过');
    } finally {
      db.close();
    }

    const entries: GlobalOverviewWorkspaceEntry[] = [
      { workspaceId: 'ws-range', directory: proj.directory, projectId: 'proj-range', lifecycle: 'active' },
    ];

    const ov30 = await buildGlobalOverview(entries, { now, range: { days: 30 } });
    assert.equal(ov30.trend14d.length, 14);
    assert.deepEqual(ov30.range, { mode: '30d', days: 30, startDate: '2026-04-16', endDate: '2026-05-15' });
    assert.equal(ov30.trend?.length, 30);
    const day25Key = formatLocalDateKey(new Date(2026, 4, 15 - 25));
    const day24Key = formatLocalDateKey(new Date(2026, 4, 15 - 24));
    assert.deepEqual(ov30.trend?.find((d) => d.date === day25Key), { date: day25Key, created: 1, passed: 0 });
    assert.deepEqual(ov30.trend?.find((d) => d.date === day24Key), { date: day24Key, created: 0, passed: 1 });
    assert.equal(ov30.trend14d.some((d) => d.date === day25Key), false);

    const day60Key = formatLocalDateKey(new Date(2026, 4, 15 - 60));
    const ovCustom = await buildGlobalOverview(entries, {
      now,
      range: { startDate: '2026-03-15', endDate: '2026-03-20' },
    });
    assert.equal(ovCustom.trend14d.length, 14);
    assert.deepEqual(ovCustom.range, { mode: 'custom', days: 6, startDate: '2026-03-15', endDate: '2026-03-20' });
    assert.equal(ovCustom.trend?.length, 6);
    assert.deepEqual(ovCustom.trend?.find((d) => d.date === day60Key), { date: day60Key, created: 1, passed: 1 });

    // 非法范围校验：非 YYYY-MM-DD / 不存在日期 / 开始晚于结束 / 超过 365 天上限
    assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2026-02-30', endDate: '2026-03-01' }), /日期格式无效/);
    assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2026-05-15', endDate: '2026-05-01' }), /开始日期不能晚于结束日期/);
    assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2025-05-15', endDate: '2026-05-15' }), /不能超过 365 天/);
    assert.throws(() => parseGlobalOverviewRangeInput({ days: 21 }), /仅支持 7、14 或 30 天/);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('已通过问题调用 archivePassedIssues 移出默认列表后，buildGlobalOverview 首页累计统计、解决趋势与耗时分布完整保留', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-global-archived-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);

  try {
    const proj = await createWorkspaceFixture(sandbox, 'arch-proj', 'ws-arch', 'proj-arch', '留痕统计项目');
    const db = new DatabaseSync(proj.dbPath);
    try {
      const createdAt = localTimeIso(now, -1, 10, 0);
      const passedAt = localTimeIso(now, -1, 10, 20); // 20 分钟关闭 -> 落入 10-30m
      insertIssue(db, 'ws-arch', 'rev-arch-1', '已通过并移出列表的问题', 'high', 'passed', 'b-arch', createdAt, passedAt);
      insertEvent(db, 'rev-arch-1', passedAt, 'passed', '验收通过');
    } finally {
      db.close();
    }

    const entries: GlobalOverviewWorkspaceEntry[] = [
      { workspaceId: 'ws-arch', directory: proj.directory, projectId: 'proj-arch', lifecycle: 'active' },
    ];
    const before = await buildGlobalOverview(entries, { now });

    const wsDb = new WorkspaceDatabase(path.join(proj.directory, '.stonemark'), 'ws-arch');
    try {
      const res = wsDb.archivePassedIssues(['rev-arch-1']);
      assert.deepEqual(res.archivedIds, ['rev-arch-1']);
      assert.equal(wsDb.listReviewIssues(null, 0).items.length, 0, '默认列表应已隐藏该问题');
    } finally {
      wsDb.close();
    }

    const after = await buildGlobalOverview(entries, { now });
    assert.equal(after.summary.issuesTotal, before.summary.issuesTotal);
    assert.equal(after.summary.passed, 1, '移出列表后首页累计已通过数必须完整保留');
    assert.equal(after.projects[0]?.passed, 1);
    assert.equal(after.projects[0]?.total, 1);
    assert.equal(after.summary.firstPassRate, before.summary.firstPassRate);
    assert.deepEqual(after.closeHistogram, before.closeHistogram);
    assert.deepEqual(after.trend14d, before.trend14d);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('workspace-service 进程提供 /v1/global-overview 鉴权端点并跨项目汇总', async () => {
  await mkdir(path.join(repo, '.artifacts'), { recursive: true });
  const sandbox = await mkdtemp(path.join(repo, '.artifacts', 'global-overview-svc-'));
  const dataDir = path.join(sandbox, 'data');
  const dirName = `sm-go-${process.pid}-${randomUUID().slice(0, 6)}`;
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\stonemark-go-${process.pid}-${randomUUID().slice(0, 8)}`
    : (() => {
        const candidate = path.join(os.tmpdir(), dirName, 's.sock');
        if (Buffer.byteLength(candidate) <= 96) return candidate;
        return path.join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', dirName, 's.sock');
      })();

  const previousDataDir = process.env.STONEMARK_DATA_DIR;
  process.env.STONEMARK_DATA_DIR = dataDir;

  const p1 = await createWorkspaceFixture(sandbox, 'svc-p1', 'ws-placeholder-1', 'svc-proj-1', '服务端项目一', false);
  const p2 = await createWorkspaceFixture(sandbox, 'svc-p2', 'ws-placeholder-2', 'svc-proj-2', '服务端项目二', false);

  let proc: ChildProcess | undefined;
  const env = { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: dataDir };
  try {
    await mkdir(dataDir, { recursive: true });
    proc = await startService(endpoint, env, ['--workspace', p1.directory, '--workspace', p2.directory]);
    const controlKey = await readControlKey(endpoint);

    // 缺少控制凭据应被拒绝
    await assert.rejects(
      requestWorkspaceTransport(endpoint, { method: '/v1/global-overview' }),
      (error: { code?: string }) => error.code === 'CONTROL_KEY_REQUIRED',
    );

    const active = await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }) as Array<{ workspaceId: string; projectId: string }>;
    assert.equal(active.length, 2);
    const ws1 = active.find((w) => w.projectId === 'svc-proj-1')!;
    const ws2 = active.find((w) => w.projectId === 'svc-proj-2')!;

    // 给项目 1 写入一条草稿，把项目 2 归档
    const db1 = new DatabaseSync(path.join(p1.directory, '.stonemark', 'reviews.sqlite3'));
    try {
      insertDraft(db1, ws1.workspaceId, 'svc-rev-1', '服务端跨项目校验', 'high', new Date().toISOString());
    } finally {
      db1.close();
    }
    await requestWorkspaceTransport(endpoint, { method: 'project_archive_workspace', workspaceId: ws2.workspaceId, controlKey });

    const overview = await requestWorkspaceTransport(endpoint, { method: '/v1/global-overview', controlKey }) as GlobalOverview;
    assert.equal(overview.summary.projectsTotal, 1);
    assert.equal(overview.summary.projectsActive7d, 1);
    assert.equal(overview.summary.issuesTotal, 1);
    assert.equal(overview.summary.draftOrReturned, 1);
    assert.equal(overview.projects[0]!.workspaceId, ws1.workspaceId);
    assert.equal(overview.projects[0]!.name, '服务端项目一');
    assert.equal(overview.projects[0]!.highOpen, 1);

    // 兼容别名 global_overview_get
    const aliasOverview = await requestWorkspaceTransport(endpoint, { method: 'global_overview_get', controlKey }) as GlobalOverview;
    assert.equal(aliasOverview.summary.projectsTotal, 1);
    assert.equal(aliasOverview.summary.issuesTotal, 1);
    assert.equal(aliasOverview.range?.mode, '14d');
    assert.equal(aliasOverview.trend?.length, 14);

    // 扩展参数：30 天与自定义范围，以及非法范围拒绝
    const overview30 = await requestWorkspaceTransport(endpoint, { method: '/v1/global-overview', days: 30, controlKey }) as GlobalOverview;
    assert.equal(overview30.range?.mode, '30d');
    assert.equal(overview30.trend?.length, 30);
    assert.equal(overview30.trend14d.length, 14);

    const todayStr = formatLocalDateKey(new Date());
    const overviewCustom = await requestWorkspaceTransport(endpoint, {
      method: 'global_overview_get',
      startDate: todayStr,
      endDate: todayStr,
      controlKey,
    }) as GlobalOverview;
    assert.deepEqual(overviewCustom.range, { mode: 'custom', days: 1, startDate: todayStr, endDate: todayStr });
    assert.equal(overviewCustom.trend?.length, 1);
    assert.equal(overviewCustom.trend?.[0]?.created, 1);

    await assert.rejects(
      requestWorkspaceTransport(endpoint, {
        method: '/v1/global-overview',
        startDate: '2026-05-20',
        endDate: '2026-05-10',
        controlKey,
      }),
      (error: { code?: string }) => error.code === 'INVALID_GLOBAL_OVERVIEW_RANGE',
    );
  } finally {
    if (proc) await stopService(proc);
    await rm(sandbox, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.STONEMARK_DATA_DIR;
    else process.env.STONEMARK_DATA_DIR = previousDataDir;
    if (process.platform !== 'win32') await rm(path.dirname(endpoint), { recursive: true, force: true }).catch(() => undefined);
  }
});

async function startService(endpoint: string, env: NodeJS.ProcessEnv, extra: string[] = []): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', ...extra],
    { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => { stderr += chunk; });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`服务启动失败：${stderr}`);
    try {
      await requestWorkspaceTransport(endpoint, { method: 'project_get_context' }, 500);
      return child;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  child.kill();
  throw new Error(`服务启动超时：${stderr}`);
}

async function stopService(child: ChildProcess): Promise<void> {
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
