import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project } from '../src/contracts/index.js';
import { workspaceSettingsPayloadSchema } from '../src/contracts/workspace-settings.js';
import {
  capturePreviewRecoverySnapshot,
  capturePreviewRecoveryFromCandidates,
  describePreviewRendererFailure,
  makePreviewRecoveryNotice,
  parsePreviewRecoveryLocation,
  resolveOrdinaryPreviewDefaults,
  restorePreviewEntry,
  restorePreviewLocation,
  selectPreviewRecoveryForRetry,
  shouldClearPreviewRecoveryAfterNavigation,
} from '../src/desktop/preview-recovery.js';

const project: Project = {
  schemaVersion: 1,
  projectId: 'recovery-project',
  name: '恢复测试原型',
  entryPageId: 'orders.list',
  modules: [{
    id: 'orders',
    directory: 'modules/orders',
    pages: [
      { id: 'orders.list', path: 'list.html', name: '订单列表' },
      { id: 'orders.detail', path: 'detail.html', name: '订单详情' },
    ],
  }],
  scenarios: [
    { id: 'review', name: '默认审核', entryPageId: 'orders.list', fixturePath: 'fixtures/review.json' },
    { id: 'baseline', name: '保存基线场景', entryPageId: 'orders.detail', fixturePath: 'fixtures/baseline.json' },
  ],
};

test('普通预览在latest恰好等于baseline时仍按工作区默认值，显式baseline使用完整tuple', () => {
  const settings = workspaceSettingsPayloadSchema.parse({
    defaultEntryPageId: 'orders.detail',
    defaultScenarioId: 'review',
    network: { allowedOrigins: [] },
  });
  // latestRevisionId与baselineRevisionId都为R3时，普通resolver仍只消费settings。
  const latestRevisionId = 'R3';
  const baselineRevisionId = 'R3';
  assert.equal(latestRevisionId, baselineRevisionId);
  const ordinary = resolveOrdinaryPreviewDefaults(project, settings);
  assert.equal(ordinary.entryPageId, 'orders.detail');
  assert.equal(ordinary.scenarioId, 'review');

  const explicitBaseline = resolveOrdinaryPreviewDefaults(project, settings, {
    entryPageId: 'orders.list',
    scenarioId: 'baseline',
  });
  assert.equal(explicitBaseline.entryPageId, 'orders.list');
  assert.equal(explicitBaseline.scenarioId, 'baseline');
});

test('恢复保留重复业务查询与hash，但不重复内部stonemarkScenario', () => {
  const url = 'http://127.0.0.1:43210/modules/orders/detail.html?session=one&ticket=业务值&session=two&stonemarkScenario=baseline&x=1#section';
  const location = parsePreviewRecoveryLocation(url, 'http://127.0.0.1:43210');
  assert.deepEqual(location, {
    pagePath: 'modules/orders/detail.html',
    search: [['session', 'one'], ['ticket', '业务值'], ['session', 'two'], ['x', '1']],
    hash: '#section',
  });

  const restored = restorePreviewLocation(
    'http://127.0.0.1:43210/modules/orders/detail.html?stonemarkScenario=baseline',
    location!.search,
    location!.hash,
    'http://127.0.0.1:43210',
  );
  const restoredUrl = new URL(restored);
  assert.deepEqual([...restoredUrl.searchParams.entries()], [
    ['stonemarkScenario', 'baseline'], ['session', 'one'], ['ticket', '业务值'], ['session', 'two'], ['x', '1'],
  ]);
  assert.equal(restoredUrl.hash, '#section');
});

test('恢复通知不包含查询参数或hash值', () => {
  const notice = makePreviewRecoveryNotice({
    workspaceId: 'workspace-a',
    revisionId: 'R3',
    entryPageId: 'orders.list',
    pageId: 'orders.detail',
    pagePath: 'modules/orders/detail.html',
    scenarioId: 'review',
    viewport: { mode: 'custom', width: 1280, height: 720, zoom: 100 },
    reason: '原型渲染进程已退出',
  });
  const serialized = JSON.stringify(notice);
  assert.equal(serialized.includes('业务值'), false);
  assert.equal(serialized.includes('#section'), false);
  assert.equal(Object.hasOwn(notice, 'search'), false);
  assert.equal(Object.hasOwn(notice, 'hash'), false);
});

test('服务实例更换时可保存原修订入口、当前页面、查询和视口供手动恢复', () => {
  const snapshot = capturePreviewRecoverySnapshot({
    token: 'recovery-token',
    workspaceId: 'workspace-a',
    revisionId: 'R6',
    entryPageId: 'orders.list',
    scenarioId: 'review',
    project,
    viewport: { mode: 'custom', width: 1280, height: 720, zoom: 75 },
    reason: describePreviewRendererFailure('service-restarted'),
    origin: 'http://127.0.0.1:43210',
    url: 'http://127.0.0.1:43210/modules/orders/detail.html?session=keep&ticket=business&session=again&stonemarkScenario=review#dialog',
  });

  assert.deepEqual(snapshot, {
    token: 'recovery-token',
    workspaceId: 'workspace-a',
    revisionId: 'R6',
    entryPageId: 'orders.list',
    pageId: 'orders.detail',
    pagePath: 'modules/orders/detail.html',
    scenarioId: 'review',
    viewport: { mode: 'custom', width: 1280, height: 720, zoom: 75 },
    reason: describePreviewRendererFailure('service-restarted'),
    search: [['session', 'keep'], ['ticket', 'business'], ['session', 'again']],
    hash: '#dialog',
  });
  const notice = makePreviewRecoveryNotice(snapshot!);
  const serialized = JSON.stringify(notice);
  assert.equal(serialized.includes('business'), false);
  assert.equal(serialized.includes('keep'), false);
  assert.equal(serialized.includes('#dialog'), false);
});

test('服务重启提示可继续恢复，且不会误报画布崩溃或退出', () => {
  const message = describePreviewRendererFailure('service-restarted');
  assert.match(message, /服务已重新连接/);
  assert.match(message, /确认后可重新打开当前页/);
  assert.doesNotMatch(message, /崩溃|退出/);
});

test('失败导航优先用经过验证的URL，而不是chrome-error页；不安全URL回落到最后固定页面', () => {
  const base = {
    token: 'recovery-failed-load',
    workspaceId: 'workspace-a',
    revisionId: 'R6',
    entryPageId: 'orders.list',
    scenarioId: 'review',
    project,
    viewport: { mode: 'custom' as const, width: 1280, height: 720, zoom: 100 as const },
    reason: describePreviewRendererFailure('load-failed'),
    origin: 'http://127.0.0.1:43210',
  };
  const validated = 'http://127.0.0.1:43210/modules/orders/detail.html?session=秘密查询值&session=重复#dialog';
  const failedNavigation = capturePreviewRecoveryFromCandidates({
    ...base,
    urlCandidates: [validated, 'chrome-error://chromewebdata/'],
  });
  assert.equal(failedNavigation?.pageId, 'orders.detail');
  assert.equal(failedNavigation?.pagePath, 'modules/orders/detail.html');
  assert.deepEqual(failedNavigation?.search, [['session', '秘密查询值'], ['session', '重复']]);
  assert.equal(failedNavigation?.hash, '#dialog');

  const fallback = capturePreviewRecoveryFromCandidates({
    ...base,
    token: 'recovery-last-known',
    urlCandidates: ['chrome-error://chromewebdata/', 'https://outside.invalid/page.html', validated],
  });
  assert.equal(fallback?.pagePath, 'modules/orders/detail.html');
  assert.equal(JSON.stringify(makePreviewRecoveryNotice(fallback!)).includes('秘密查询值'), false);
});

test('服务重试保留同一失效视图的已验证详情位置，新的视图不沿用旧快照', () => {
  const base = {
    workspaceId: 'workspace-a',
    revisionId: 'R6',
    entryPageId: 'orders.list',
    scenarioId: 'review',
    project,
    viewport: { mode: 'custom' as const, width: 1280, height: 720, zoom: 100 as const },
    reason: describePreviewRendererFailure('load-failed'),
    origin: 'http://127.0.0.1:43210',
  };
  const failedDetail = capturePreviewRecoveryFromCandidates({
    ...base,
    token: 'failed-detail',
    urlCandidates: [
      'http://127.0.0.1:43210/modules/orders/detail.html?session=keep&session=again#dialog',
      'chrome-error://chromewebdata/',
    ],
  })!;
  const staleListFallback = capturePreviewRecoveryFromCandidates({
    ...base,
    token: 'stale-list',
    reason: describePreviewRendererFailure('service-restarted'),
    urlCandidates: [
      'chrome-error://chromewebdata/',
      'http://127.0.0.1:43210/modules/orders/list.html',
    ],
  })!;
  const identity = {
    viewId: 41,
    workspaceId: 'workspace-a',
    revisionId: 'R6',
    entryPageId: 'orders.list',
    scenarioId: 'review',
  };
  const preserved = selectPreviewRecoveryForRetry({
    pending: failedDetail,
    owner: identity,
    current: identity,
    captured: staleListFallback,
  });
  assert.equal(preserved?.pagePath, 'modules/orders/detail.html');
  assert.deepEqual(preserved?.search, [['session', 'keep'], ['session', 'again']]);
  assert.equal(preserved?.hash, '#dialog');

  const newViewIdentity = { ...identity, viewId: 42 };
  const newViewRecovery = selectPreviewRecoveryForRetry({
    pending: failedDetail,
    owner: identity,
    current: newViewIdentity,
    captured: staleListFallback,
  });
  assert.equal(newViewRecovery?.pagePath, 'modules/orders/list.html');
  assert.deepEqual(newViewRecovery?.search, []);
  assert.equal(newViewRecovery?.hash, '');
});

test('失败页完成或无效导航不清除快照，有效原型页面成功导航才清除', () => {
  const origin = 'http://127.0.0.1:43210';
  const ownerViewId = 51;
  const failedPageEvents = [
    'chrome-error://chromewebdata/',
    'https://outside.invalid/page.html',
    'http://127.0.0.1:43210/not-an-html-resource',
    'http://127.0.0.1:43210/%E0%A4%A.html',
  ];
  for (const url of failedPageEvents) {
    assert.equal(shouldClearPreviewRecoveryAfterNavigation({
      ownerViewId,
      currentViewId: ownerViewId,
      url,
      expectedOrigin: origin,
    }), false, `${url} 不应清除待恢复位置`);
  }
  assert.equal(shouldClearPreviewRecoveryAfterNavigation({
    ownerViewId,
    currentViewId: ownerViewId,
    url: `${origin}/modules/orders/detail.html?session=business#dialog`,
    expectedOrigin: origin,
  }), true);
  assert.equal(shouldClearPreviewRecoveryAfterNavigation({
    ownerViewId,
    currentViewId: ownerViewId + 1,
    url: `${origin}/modules/orders/detail.html`,
    expectedOrigin: origin,
  }), false, '新视图不能清除旧视图的恢复快照');
});

test('底层渲染退出原因转换成可操作的中文说明', () => {
  assert.match(describePreviewRendererFailure('crashed'), /意外崩溃/);
  assert.match(describePreviewRendererFailure('oom'), /内存不足/);
  assert.match(describePreviewRendererFailure('load-failed'), /页面加载失败/);
  assert.doesNotMatch(describePreviewRendererFailure('crashed'), /crashed/);
});

test('恢复时重新发布原入口，使无查询参数的当前页面状态与预览身份一致', () => {
  const notifications: string[] = [];
  let current = { workspaceId: 'workspace-a', revisionId: 'R6', entryPageId: 'orders.detail' };
  current = restorePreviewEntry(current, 'orders.list', restored => {
    current = restored;
    notifications.push(restored.entryPageId);
  });
  assert.equal(current.entryPageId, 'orders.list');
  assert.deepEqual(notifications, ['orders.list']);
});
