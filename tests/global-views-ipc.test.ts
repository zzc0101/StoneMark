import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { Project } from '../src/contracts/index.js';
import type { ProjectIndex, RegisteredWorkspace } from '../src/contracts/project-index.js';
import type { RecordedFlow } from '../src/contracts/recorded-flows.js';
import type { ReplayRun } from '../src/contracts/replay-runs.js';
import type { ReviewIssue, ReviewStatus } from '../src/contracts/review-feedback.js';
import type { RevisionHistory } from '../src/contracts/revisions.js';

type MainModuleExports = typeof import('../src/desktop/main.js');

let cachedMainExports: Promise<MainModuleExports> | null = null;

const ELECTRON_STUB_SOURCE = `
export const app = {
  disableHardwareAcceleration() {},
  setPath() {},
  getPath() { return '/tmp/stonemark-global-views-test'; },
  getAppPath() { return process.cwd(); },
  whenReady() { return new Promise(() => {}); },
  on() {},
  quit() {},
  exit() {},
  dock: { setIcon() {} },
};
export class BrowserWindow {}
export const Menu = { setApplicationMenu() {}, buildFromTemplate() { return {}; } };
export class View {}
export class WebContentsView {}
export const ipcMain = { handle() {}, on() {} };
export const shell = { showItemInFolder() {}, openExternal() {} };
export const dialog = {
  async showOpenDialog() { return { canceled: true, filePaths: [] }; },
  async showSaveDialog() { return { canceled: true }; },
  async showMessageBox() { return { response: 1 }; },
};
export const nativeImage = { createFromPath() { return { isEmpty() { return true; } }; } };
export const nativeTheme = { shouldUseDarkColors: false };
export const clipboard = { writeText() {} };
export const screen = { getCursorScreenPoint() { return { x: 0, y: 0 }; } };
export default {
  app, BrowserWindow, Menu, View, WebContentsView, ipcMain, shell, dialog, nativeImage, nativeTheme, clipboard, screen,
};
`;

async function loadMainExportsWithElectronMock(): Promise<MainModuleExports> {
  if (cachedMainExports) return cachedMainExports;
  cachedMainExports = (async () => {
    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'electron') {
          return { url: 'stonemark-test:electron', shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'stonemark-test:electron') {
          return { format: 'module', source: ELECTRON_STUB_SOURCE, shortCircuit: true };
        }
        return nextLoad(url, context);
      },
    });
    try {
      return await import('../src/desktop/main.js');
    } finally {
      hook.deregister();
    }
  })();
  return cachedMainExports;
}

function makeIssue(
  workspaceId: string,
  reviewId: string,
  status: ReviewStatus,
  updatedAt: string,
  expected = `期望 ${reviewId}`,
): ReviewIssue {
  return {
    reviewId,
    status,
    batchId: status === 'readyForReview' ? `batch-${reviewId}` : null,
    attemptId: null,
    baseRevisionId: 'R1',
    targetRevisionId: 'R1',
    reviewRevisionId: status === 'readyForReview' || status === 'passed' ? 'R2' : null,
    report: null,
    updatedAt,
    draft: {
      reviewId,
      version: 1,
      createdAt: updatedAt,
      updatedAt,
      evidence: {
        evidenceId: `ev-${reviewId}`,
        workspaceId,
        revisionId: 'R1',
        pageId: 'page-home',
        path: 'index.html',
        target: { kind: 'page' },
        screenshot: `shot-${reviewId}`,
        viewport: { width: 1280, height: 800 },
        scroll: { x: 0, y: 0 },
        capturedAt: updatedAt,
      },
      fields: {
        expected,
        actual: '当前文案不准确',
        severity: 'high',
        reproduction: '',
      },
      attachments: [],
    },
  };
}

function makeFlow(workspaceId: string, flowId: string, name: string, updatedAt: string): RecordedFlow {
  return {
    flowId,
    workspaceId,
    name,
    revisionId: 'R1',
    entryPageId: 'page-home',
    scenarioId: null,
    viewport: { width: 1280, height: 800 },
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 1200,
    steps: [
      {
        kind: 'click',
        pageId: 'page-home',
        stepId: `step-${flowId}-1`,
        offsetMs: 200,
      },
    ],
    version: 1,
    createdAt: updatedAt,
    updatedAt,
  };
}

function makeRun(
  flow: RecordedFlow,
  runId: string,
  status: 'passed' | 'failed',
  updatedAt: string,
): ReplayRun {
  const { version: _v, createdAt: _c, updatedAt: _u, ...flowPayload } = flow;
  return {
    runId,
    workspaceId: flow.workspaceId,
    flow: flowPayload,
    flowVersion: flow.version,
    revisionId: flow.revisionId,
    mode: 'all',
    status,
    startedAt: updatedAt,
    finishedAt: updatedAt,
    nextStepIndex: 1,
    results: [
      {
        stepId: flow.steps[0]!.stepId,
        index: 0,
        status,
        startedAt: updatedAt,
        durationMs: 120,
        message: status === 'passed' ? '通过' : '断言失败',
      },
    ],
    error: status === 'failed' ? '断言失败' : null,
    version: 1,
    createdAt: updatedAt,
    updatedAt,
  };
}

function makeProjectIndex(projectId: string, name: string, pageCount: number): ProjectIndex {
  const pages = Array.from({ length: pageCount }, (_, idx) => ({
    pageId: `page-${idx + 1}`,
    moduleId: 'mod-main',
    name: `页面 ${idx + 1}`,
    path: `page-${idx + 1}.html`,
    status: 'present' as const,
  }));
  const project: Project = {
    schemaVersion: 1,
    projectId,
    name,
    entryPageId: 'page-1',
    modules: [
      {
        id: 'mod-main',
        directory: '.',
        pages: pages.map((page) => ({ id: page.pageId, path: page.path, name: page.name })),
      },
    ],
  };
  return {
    project,
    manifestVersion: '1',
    pages,
    candidates: [],
    resources: [],
    scenarios: [],
  };
}

test('preload.cjs 与 main.ts 完整暴露 3 个全局视图聚合 IPC 且保留 waitForStartupBootstrap', () => {
  const preloadSource = readFileSync('src/desktop/preload.cjs', 'utf8');
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');

  assert.match(preloadSource, /listGlobalIssues:\(options=\{\}\)=>ipcRenderer\.invoke\('d15:global-issues',options\)/u);
  assert.match(preloadSource, /listGlobalFlows:\(options=\{\}\)=>ipcRenderer\.invoke\('d15:global-flows',options\)/u);
  assert.match(preloadSource, /listGlobalDeliveries:\(options=\{\}\)=>ipcRenderer\.invoke\('d15:global-deliveries',options\)/u);
  assert.match(preloadSource, /openRegistered:\(id\)=>ipcRenderer\.invoke\('d03:open-id',id\)/u);

  for (const channel of ['d15:global-issues', 'd15:global-flows', 'd15:global-deliveries', 'd03:open-id']) {
    assert.match(
      mainSource,
      new RegExp(`ipcMain\\.handle\\('${channel}'[\\s\\S]{0,220}await waitForStartupBootstrap\\(\\)`, 'u'),
      `${channel} 应先 await waitForStartupBootstrap()`,
    );
  }
});

test('aggregateGlobalIssues 跨全部活跃项目分页汇总、附加项目元信息、支持按项目/状态筛选及单项目容错', async () => {
  const { aggregateGlobalIssues } = await loadMainExportsWithElectronMock();
  const workspaces: RegisteredWorkspace[] = [
    { workspaceId: 'ws-alpha', projectId: 'alpha', directory: '/projects/alpha', state: 'available', lifecycle: 'active', name: '订单中心' },
    { workspaceId: 'ws-beta', projectId: 'beta', directory: '/projects/beta', state: 'available', lifecycle: 'active' },
    { workspaceId: 'ws-archived', projectId: 'arch', directory: '/projects/arch', state: 'available', lifecycle: 'archived', name: '归档项目' },
    { workspaceId: 'ws-broken', projectId: 'broken', directory: '/projects/broken', state: 'unavailable', lifecycle: 'active', name: '临时异常项目' },
  ];

  const alphaPage0 = [makeIssue('ws-alpha', 'rev-a1', 'draft', '2026-12-20T10:00:00.000Z')];
  const alphaPage1 = [makeIssue('ws-alpha', 'rev-a2', 'readyForReview', '2026-12-22T09:00:00.000Z')];
  const betaPage0 = [makeIssue('ws-beta', 'rev-b1', 'readyForReview', '2026-12-21T12:00:00.000Z')];

  const logs: string[] = [];
  const deps = {
    listWorkspaces: async () => workspaces,
    readRecentProject: async (workspaceId: string) => {
      if (workspaceId === 'ws-alpha') return { name: '订单中心', lastOpenedAt: '2026-12-22T08:00:00.000Z' };
      if (workspaceId === 'ws-beta') return { name: '库存管理', lastOpenedAt: '2026-12-22T10:00:00.000Z' };
      return null;
    },
    listReviewIssues: async (workspaceId: string, status: ReviewStatus | null, offset: number) => {
      if (workspaceId === 'ws-broken') throw new Error('数据库文件锁定');
      const source = workspaceId === 'ws-alpha'
        ? (offset === 0 ? { items: alphaPage0, nextOffset: 1 } : { items: alphaPage1, nextOffset: null })
        : { items: betaPage0, nextOffset: null };
      const filtered = status ? source.items.filter((item) => item.status === status) : source.items;
      return { items: filtered, nextOffset: source.nextOffset };
    },
    log: (message: string) => logs.push(message),
  };

  // 全量汇总：排除 archived，按 updatedAt 降序，单项目异常不影响整体
  const allResult = await aggregateGlobalIssues(deps);
  assert.equal(allResult.serviceError, undefined);
  assert.deepEqual(
    allResult.projects.map((p) => ({ id: p.workspaceId, name: p.projectName })),
    [
      { id: 'ws-beta', name: '库存管理' },
      { id: 'ws-alpha', name: '订单中心' },
      { id: 'ws-broken', name: '临时异常项目' },
    ],
  );
  assert.deepEqual(allResult.items.map((item) => item.reviewId), ['rev-a2', 'rev-b1', 'rev-a1']);
  assert.equal(allResult.items[0]?.workspaceId, 'ws-alpha');
  assert.equal(allResult.items[0]?.projectName, '订单中心');
  assert.equal(allResult.items[0]?.projectPath, '/projects/alpha');
  assert.equal(allResult.items[1]?.projectName, '库存管理');
  assert.ok(logs.some((line) => line.includes('ws-broken')));

  // 按 workspaceId + status 筛选：projects 仍保留全部活跃项目供下拉选择器使用
  const filteredResult = await aggregateGlobalIssues(deps, { workspaceId: 'ws-alpha', status: 'readyForReview' });
  assert.equal(filteredResult.projects.length, 3);
  assert.deepEqual(filteredResult.items.map((item) => item.reviewId), ['rev-a2']);

  // 非法筛选参数抛出明确错误
  await assert.rejects(() => aggregateGlobalIssues(deps, { status: 'invalid-status' }), /问题状态筛选无效/);
  await assert.rejects(() => aggregateGlobalIssues(deps, { workspaceId: '../bad' }), /工作区筛选标识无效/);

  // 底层工作区服务不可用时返回 serviceError
  const offlineResult = await aggregateGlobalIssues({
    ...deps,
    listWorkspaces: async () => { throw new Error('socket connection refused'); },
  });
  assert.deepEqual(offlineResult.projects, []);
  assert.deepEqual(offlineResult.items, []);
  assert.match(offlineResult.serviceError ?? '', /socket connection refused/);
});

test('aggregateGlobalFlows 跨全部活跃项目聚合录制流程与回放历史并回填最近回放摘要', async () => {
  const { aggregateGlobalFlows } = await loadMainExportsWithElectronMock();
  const workspaces: RegisteredWorkspace[] = [
    { workspaceId: 'ws-alpha', projectId: 'alpha', directory: '/projects/alpha', state: 'available', lifecycle: 'active', name: '订单中心' },
    { workspaceId: 'ws-beta', projectId: 'beta', directory: '/projects/beta', state: 'available', lifecycle: 'active', name: '库存管理' },
  ];

  const flowA1 = makeFlow('ws-alpha', 'flow-a1', '下单主路径', '2026-12-22T07:00:00.000Z');
  const flowB1 = makeFlow('ws-beta', 'flow-b1', '入库校验', '2026-12-22T09:00:00.000Z');
  const runA1Old = makeRun(flowA1, 'run-a1-old', 'failed', '2026-12-22T07:10:00.000Z');
  const runA1New = makeRun(flowA1, 'run-a1-new', 'passed', '2026-12-22T08:30:00.000Z');

  const deps = {
    listWorkspaces: async () => workspaces,
    readRecentProject: async () => null,
    listRecordedFlows: async (workspaceId: string) => ({
      items: workspaceId === 'ws-alpha' ? [flowA1] : [flowB1],
      nextOffset: null,
    }),
    listReplayRuns: async (workspaceId: string) => ({
      items: workspaceId === 'ws-alpha' ? [runA1Old, runA1New] : [],
      nextOffset: null,
    }),
  };

  const result = await aggregateGlobalFlows(deps);
  assert.equal(result.serviceError, undefined);
  assert.equal(result.projects.length, 2);
  assert.deepEqual(result.flows.map((flow) => flow.flowId), ['flow-b1', 'flow-a1']);

  const alphaFlow = result.flows.find((flow) => flow.flowId === 'flow-a1');
  assert.ok(alphaFlow);
  assert.equal(alphaFlow.projectName, '订单中心');
  assert.equal(alphaFlow.projectPath, '/projects/alpha');
  assert.equal(alphaFlow.lastRunStatus, 'passed');
  assert.equal(alphaFlow.lastRunId, 'run-a1-new');
  assert.equal(alphaFlow.runCount, 2);

  const betaFlow = result.flows.find((flow) => flow.flowId === 'flow-b1');
  assert.ok(betaFlow);
  assert.equal(betaFlow.lastRunStatus, null);
  assert.equal(betaFlow.runCount, 0);

  assert.deepEqual(result.runs.map((run) => run.runId), ['run-a1-new', 'run-a1-old']);
  assert.equal(result.runs[0]?.projectName, '订单中心');

  // 按项目筛选
  const scoped = await aggregateGlobalFlows(deps, { workspaceId: 'ws-beta' });
  assert.equal(scoped.projects.length, 2);
  assert.deepEqual(scoped.flows.map((flow) => flow.flowId), ['flow-b1']);
  assert.deepEqual(scoped.runs, []);

  // 服务异常返回 serviceError
  const failed = await aggregateGlobalFlows({
    ...deps,
    listWorkspaces: async () => { throw new Error('workspace-service unavailable'); },
  });
  assert.deepEqual(failed.flows, []);
  assert.deepEqual(failed.runs, []);
  assert.match(failed.serviceError ?? '', /workspace-service unavailable/);
});

test('aggregateGlobalDeliveries 汇总各活跃项目版本、问题统计、最近导出与有效分享数', async () => {
  const { aggregateGlobalDeliveries } = await loadMainExportsWithElectronMock();
  const workspaces: RegisteredWorkspace[] = [
    { workspaceId: 'ws-alpha', projectId: 'alpha', directory: '/projects/alpha', state: 'available', lifecycle: 'active', name: '订单中心' },
    { workspaceId: 'ws-beta', projectId: 'beta', directory: '/projects/beta', state: 'available', lifecycle: 'active', name: '库存管理' },
  ];

  const alphaIssues = [
    makeIssue('ws-alpha', 'rev-1', 'draft', '2026-12-22T06:00:00.000Z'),
    makeIssue('ws-alpha', 'rev-2', 'processing', '2026-12-22T07:00:00.000Z'),
    makeIssue('ws-alpha', 'rev-3', 'readyForReview', '2026-12-22T08:00:00.000Z'),
    makeIssue('ws-alpha', 'rev-4', 'passed', '2026-12-22T09:00:00.000Z'),
  ];
  const alphaHistory: RevisionHistory = {
    latestRevisionId: 'R3',
    baseline: {
      workspaceId: 'ws-alpha',
      revisionId: 'R2',
      entryPageId: 'page-1',
      scenarioId: null,
    },
    revisions: [
      { revisionId: 'R3', parentRevisionId: 'R2', contentSha256: 'c3', createdAt: '2026-12-22T05:00:00.000Z', fileCount: 10 },
      { revisionId: 'R2', parentRevisionId: 'R1', contentSha256: 'c2', createdAt: '2026-12-21T05:00:00.000Z', fileCount: 9 },
      { revisionId: 'R1', parentRevisionId: null, contentSha256: 'c1', createdAt: '2026-12-20T05:00:00.000Z', fileCount: 8 },
    ],
    status: { state: 'ready' },
    nextOffset: null,
  };
  const nowMs = Date.parse('2026-12-22T12:00:00.000Z');

  const deps = {
    listWorkspaces: async () => workspaces,
    readRecentProject: async (workspaceId: string) =>
      workspaceId === 'ws-alpha'
        ? { name: '订单中心', lastOpenedAt: '2026-12-22T04:00:00.000Z' }
        : { name: '库存管理', lastOpenedAt: '2026-12-22T11:00:00.000Z' },
    listReviewIssues: async (workspaceId: string) => ({
      items: workspaceId === 'ws-alpha' ? alphaIssues : [],
      nextOffset: null,
    }),
    listRecordedFlows: async (workspaceId: string) => ({
      items: workspaceId === 'ws-alpha' ? [makeFlow('ws-alpha', 'flow-1', '主流程', '2026-12-22T06:00:00.000Z')] : [],
      nextOffset: null,
    }),
    requestRevisionHistory: async (workspaceId: string): Promise<RevisionHistory> => {
      if (workspaceId === 'ws-alpha') return alphaHistory;
      return {
        latestRevisionId: 'R1',
        baseline: null,
        revisions: [
          { revisionId: 'R1', parentRevisionId: null, contentSha256: 'b1', createdAt: '2026-12-22T03:00:00.000Z', fileCount: 4 },
        ],
        status: { state: 'ready' as const },
        nextOffset: null,
      };
    },
    requestProjectIndex: async (workspaceId: string) =>
      workspaceId === 'ws-alpha'
        ? makeProjectIndex('alpha', '订单中心', 5)
        : makeProjectIndex('beta', '库存管理', 2),
    readRecentDeliveries: async () => ({
      'ws-alpha': {
        kind: 'prototype' as const,
        fileName: 'StoneMark-alpha-R3-macos.zip',
        archivePath: '/Users/demo/Documents/StoneMark-alpha-R3-macos.zip',
        revisionId: 'R3',
        platform: 'macos',
        exportedAt: '2026-12-22T10:30:00.000Z',
      },
    }),
    readShareSessions: async () => ({
      'tok-active': {
        token: 'tok-active',
        workspaceId: 'ws-alpha',
        title: '评审链接',
        issues: [],
        previewDataUrl: null,
        createdAt: nowMs - 1000,
        expiresAt: nowMs + 60_000,
        revoked: false,
      },
      'tok-revoked': {
        token: 'tok-revoked',
        workspaceId: 'ws-alpha',
        title: '已撤销',
        issues: [],
        previewDataUrl: null,
        createdAt: nowMs - 2000,
        expiresAt: nowMs + 60_000,
        revoked: true,
      },
      'tok-expired': {
        token: 'tok-expired',
        workspaceId: 'ws-alpha',
        title: '已过期',
        issues: [],
        previewDataUrl: null,
        createdAt: nowMs - 5000,
        expiresAt: nowMs - 1000,
        revoked: false,
      },
    }),
    now: () => nowMs,
  };

  const result = await aggregateGlobalDeliveries(deps);
  assert.equal(result.serviceError, undefined);
  assert.equal(result.projects.length, 2);
  assert.deepEqual(result.items.map((item) => item.workspaceId), ['ws-beta', 'ws-alpha']);

  const alpha = result.items.find((item) => item.workspaceId === 'ws-alpha');
  assert.ok(alpha);
  assert.equal(alpha.projectName, '订单中心');
  assert.equal(alpha.projectPath, '/projects/alpha');
  assert.equal(alpha.pageCount, 5);
  assert.equal(alpha.latestRevisionId, 'R3');
  assert.equal(alpha.revisionCount, 3);
  assert.equal(alpha.baselineRevisionId, 'R2');
  assert.deepEqual(alpha.issues, {
    total: 4,
    draft: 1,
    ai: 1,
    readyForReview: 1,
    passed: 1,
    open: 3,
  });
  assert.equal(alpha.flowsTotal, 1);
  assert.equal(alpha.lastExport?.fileName, 'StoneMark-alpha-R3-macos.zip');
  assert.equal(alpha.activeShareCount, 1);
  assert.equal(alpha.updatedAt, '2026-12-22T10:30:00.000Z');
  assert.equal(alpha.readError, undefined);

  // 按项目筛选
  const scoped = await aggregateGlobalDeliveries(deps, { workspaceId: 'ws-alpha' });
  assert.equal(scoped.projects.length, 2);
  assert.deepEqual(scoped.items.map((item) => item.workspaceId), ['ws-alpha']);

  // 服务异常返回 serviceError
  const failed = await aggregateGlobalDeliveries({
    ...deps,
    listWorkspaces: async () => { throw new Error('service down'); },
  });
  assert.deepEqual(failed.items, []);
  assert.match(failed.serviceError ?? '', /service down/);
});

test('d08:archive-passed IPC/Preload 契约与全局视图 includeArchived 过滤/追溯行为', async () => {
  const preloadSource = readFileSync('src/desktop/preload.cjs', 'utf8');
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');

  assert.match(
    preloadSource,
    /archivePassedIssues:\(input,workspaceId\)=>ipcRenderer\.invoke\('d08:archive-passed',input,workspaceId\)/u,
    'preload.cjs 应暴露 archivePassedIssues(input, workspaceId)',
  );
  assert.match(
    preloadSource,
    /listFeedbackIssues:\(status,offset=0,includeArchived=false\)=>ipcRenderer\.invoke\('d08:list',status,offset,includeArchived\)/u,
  );
  assert.match(
    preloadSource,
    /listFeedbackBatches:\(offset=0,includeArchived=false\)=>ipcRenderer\.invoke\('d08:batches',offset,includeArchived\)/u,
  );
  assert.match(
    mainSource,
    /ipcMain\.handle\('d08:archive-passed'[\s\S]{0,220}senderIsShell\(event\)[\s\S]{0,120}await waitForStartupBootstrap\(\)/u,
    'd08:archive-passed 应具备 senderIsShell 与 waitForStartupBootstrap 防护',
  );
  assert.match(
    mainSource,
    /ipcMain\.handle\('d08:archive-passed'[\s\S]{0,450}ws-orders-demo/u,
    'd08:archive-passed 应拦截演示工作区',
  );

  const { aggregateGlobalIssues, aggregateGlobalHandoffs, aggregateGlobalDeliveries } = await loadMainExportsWithElectronMock();
  const workspaces: RegisteredWorkspace[] = [
    { workspaceId: 'ws-alpha', projectId: 'alpha', directory: '/projects/alpha', state: 'available', lifecycle: 'active', name: '订单中心' },
  ];
  const issueCalls: Array<{ status: ReviewStatus | null; offset: number; includeArchived?: boolean }> = [];
  const batchCalls: Array<{ offset: number; includeArchived?: boolean }> = [];
  const activeIssue = makeIssue('ws-alpha', 'rev-active', 'passed', '2026-12-22T10:00:00.000Z');
  const archivedIssue = { ...makeIssue('ws-alpha', 'rev-archived', 'passed', '2026-12-21T10:00:00.000Z'), archivedAt: '2026-12-22T12:00:00.000Z' };

  const issueDeps = {
    listWorkspaces: async () => workspaces,
    readRecentProject: async () => ({ name: '订单中心', lastOpenedAt: '2026-12-22T12:00:00.000Z' }),
    listReviewIssues: async (_wid: string, status: ReviewStatus | null, offset: number, includeArchived?: boolean) => {
      issueCalls.push({ status, offset, includeArchived });
      const items = includeArchived ? [activeIssue, archivedIssue] : [activeIssue];
      return { items, nextOffset: null };
    },
  };

  // 默认 aggregateGlobalIssues 过滤已移出项
  const defaultIssues = await aggregateGlobalIssues(issueDeps);
  assert.deepEqual(defaultIssues.items.map((i) => i.reviewId), ['rev-active']);
  assert.equal(issueCalls.at(-1)?.includeArchived, undefined);

  // includeArchived: true 透传追溯
  const allIssues = await aggregateGlobalIssues(issueDeps, { includeArchived: true });
  assert.deepEqual(allIssues.items.map((i) => i.reviewId), ['rev-active', 'rev-archived']);
  assert.equal(issueCalls.at(-1)?.includeArchived, true);

  // aggregateGlobalHandoffs 默认过滤已隐藏批次，includeArchived: true 可追溯
  const handoffDeps = {
    listWorkspaces: async () => workspaces,
    readRecentProject: async () => ({ name: '订单中心', lastOpenedAt: '2026-12-22T12:00:00.000Z' }),
    listFeedbackBatches: async (_wid: string, offset: number, includeArchived?: boolean) => {
      batchCalls.push({ offset, includeArchived });
      const visible = [{ batchId: 'b-visible', workspaceId: 'ws-alpha', host: 'codex' as const, createdAt: '2026-12-22T10:00:00.000Z', count: 1, remaining: 0, readyForReviewCount: 1, attemptId: null }];
      const hidden = [{ batchId: 'b-hidden', workspaceId: 'ws-alpha', host: 'codex' as const, createdAt: '2026-12-20T10:00:00.000Z', count: 1, remaining: 0, readyForReviewCount: 0, attemptId: null }];
      return { items: includeArchived ? [...visible, ...hidden] : visible, nextOffset: null };
    },
  };
  const defaultHandoffs = await aggregateGlobalHandoffs(handoffDeps);
  assert.deepEqual(defaultHandoffs.items.map((b) => b.batchId), ['b-visible']);
  assert.equal(batchCalls.at(-1)?.includeArchived, undefined);

  const allHandoffs = await aggregateGlobalHandoffs(handoffDeps, { includeArchived: true });
  assert.deepEqual(allHandoffs.items.map((b) => b.batchId), ['b-visible', 'b-hidden']);
  assert.equal(batchCalls.at(-1)?.includeArchived, true);

  // aggregateGlobalDeliveries 累计统计传入 includeArchived = true 保留完整已通过数
  issueCalls.length = 0;
  const deliveries = await aggregateGlobalDeliveries({
    ...issueDeps,
    listRecordedFlows: async () => ({ items: [], nextOffset: null }),
    requestRevisionHistory: async () => ({
      latestRevisionId: 'R1',
      baseline: null,
      revisions: [{ revisionId: 'R1', parentRevisionId: null, contentSha256: 'b1', createdAt: '2026-12-22T09:00:00.000Z', fileCount: 1 }],
      status: { state: 'ready' as const },
      nextOffset: null,
    }),
    requestProjectIndex: async () => makeProjectIndex('alpha', '订单中心', 1),
    readRecentDeliveries: async () => ({}),
    readShareSessions: async () => ({}),
    now: () => Date.parse('2026-12-22T13:00:00.000Z'),
  });
  assert.equal(issueCalls[0]?.includeArchived, true, '全局交付统计应传 includeArchived=true 保留累计通过留痕');
  assert.equal(deliveries.items[0]?.issues.passed, 2);
});
