import test from 'node:test';
import assert from 'node:assert/strict';
import type { Project } from '../src/contracts/index.js';
import type { ReviewVerificationContext } from '../src/contracts/review-verification.js';
import { closeComparisonResources, comparisonTarget, comparisonWindowTitle, ComparisonOperationTracker, openCurrentComparisonResource, raceComparisonOperation } from '../src/desktop/review-comparison.js';

const project = {
  scenarios: [{ id: 'scene-a', name: 'A', entryPageId: 'entry' }],
  modules: [{ directory: 'modules', pages: [{ id: 'page-a', path: 'home.html', name: 'Home' }] }],
} as Project;

function context(overrides: Record<string, unknown> = {}): ReviewVerificationContext {
  return {
    workspaceId: 'workspace-a', reviewId: 'review-a', batchId: 'batch-a', item: null, history: [],
    sourceDraft: { evidence: { revisionId: 'R2', pageId: 'page-a', path: 'modules/home.html', scenarioId: 'scene-a', viewport: { width: 1280, height: 720, scale: 1 } } },
    currentTarget: null, evidenceRevisionId: 'R2', targetRevisionId: 'R3', baseRevisionId: 'R1', reviewRevisionId: 'R3', flowSummaries: [],
    ...overrides,
  } as unknown as ReviewVerificationContext;
}

test('对比定位优先当前确认pageId并固定原场景和视口', () => {
  assert.deepEqual(comparisonTarget(context({ currentTarget: { revisionId: 'R3', pageId: 'page-a', path: 'modules/home.html', scenarioId: 'scene-a' } }), project), {
    evidenceRevisionId: 'R2', scenarioId: 'scene-a', pageId: 'page-a', width: 1280, height: 720,
  });
});

test('仅没有pageId时使用固定HTML路径，已删除pageId不猜路径', () => {
  const pathContext = context({ sourceDraft: { evidence: { revisionId: 'R2', path: 'modules/frozen.html', viewport: { width: 800, height: 600 } } } });
  assert.deepEqual(comparisonTarget(pathContext, project), { evidenceRevisionId: 'R2', scenarioId: null, pagePath: 'modules/frozen.html', width: 800, height: 600 });
  const missing = context({ currentTarget: { revisionId: 'R3', pageId: 'deleted', path: 'modules/home.html', scenarioId: null } });
  assert.throws(() => comparisonTarget(missing, project), /已删除原定位页面/);
});

test('自动对比坚持原证据场景，手动预览可选择明确重定位场景或默认场景', () => {
  const relocated = context({ currentTarget: { revisionId: 'R3', pageId: 'page-a', path: 'modules/home.html', scenarioId: 'scene-b' } });
  const projectWithBoth = { ...project, scenarios: [...project.scenarios!, { id: 'scene-b', name: 'B', entryPageId: 'page-a' }] } as Project;
  assert.equal(comparisonTarget(relocated, projectWithBoth).scenarioId, 'scene-a');
  assert.equal(comparisonTarget(relocated, projectWithBoth, 'currentTarget').scenarioId, 'scene-b');
  const defaultScene = context({ currentTarget: { revisionId: 'R3', pageId: 'page-a', path: 'modules/home.html', scenarioId: null } });
  assert.equal(comparisonTarget(defaultScene, projectWithBoth, 'currentTarget').scenarioId, null);
});

test('拒绝无效视口、越界路径和目标修订缺少的场景', () => {
  assert.throws(() => comparisonTarget(context({ sourceDraft: { evidence: { revisionId: 'R2', path: '../secret.html', viewport: { width: 800, height: 600 } } } }), project), /HTML路径无效/);
  assert.throws(() => comparisonTarget(context({ sourceDraft: { evidence: { revisionId: 'R2', path: 'modules/a.html', scenarioId: 'gone', viewport: { width: 800, height: 600 } } } }), project), /场景不属于目标修订/);
  assert.throws(() => comparisonTarget(context({ sourceDraft: { evidence: { revisionId: 'R2', path: 'modules/a.html', viewport: { width: 0, height: 600 } } } }), project), /视口尺寸无效/);
});

test('pending load 在关闭时立即释放窗口与预览，迟到加载结果不阻塞下一次请求', async () => {
  let closeWindow!: () => void;
  const closed = new Promise<void>(resolve => { closeWindow = resolve; });
  let finishLoad!: (value: string) => void;
  const pendingLoad = new Promise<string>(resolve => { finishLoad = resolve; });
  const opening = raceComparisonOperation(pendingLoad, closed);
  let windowClosed = false;
  let previewClosed = false;
  await closeComparisonResources({ close: () => { windowClosed = true; closeWindow(); } }, async () => { previewClosed = true; });
  await assert.rejects(opening, /对比窗口已关闭/);
  assert.equal(windowClosed, true);
  assert.equal(previewClosed, true);
  finishLoad('迟到结果');
  assert.equal(await raceComparisonOperation(Promise.resolve('下一次可用'), Promise.resolve(new Promise<void>(() => undefined))), '下一次可用');
});

test('比较窗口标题固定标明目标修订、原证据修订与页面初始状态', () => {
  assert.equal(comparisonWindowTitle('R3', 'R1'), '修订对比 · 目标 R3 · 原证据 R1 · 页面初始状态');
});

test('工作区切换或退出期间迟到创建的预览会关闭，旧操作结束后可启动新对比', async () => {
  const operations = new ComparisonOperationTracker();
  let current = true;
  let resolvePreview!: (value: { sessionId: string }) => void;
  let closedSessionId: string | null = null;
  const pendingPreview = new Promise<{ sessionId: string }>(resolve => { resolvePreview = resolve; });
  const finish = operations.begin();
  const opening = openCurrentComparisonResource(
    () => pendingPreview,
    () => current,
    async preview => { closedSessionId = preview.sessionId; },
  ).finally(finish);
  current = false;
  const drained = operations.waitForIdle(1000);
  resolvePreview({ sessionId: 'late-preview' });
  await assert.rejects(opening, /对比请求已过期/);
  assert.equal(await drained, true);
  assert.equal(closedSessionId, 'late-preview');

  const finishNext = operations.begin();
  finishNext();
  assert.equal(await operations.waitForIdle(1000), true);
});
