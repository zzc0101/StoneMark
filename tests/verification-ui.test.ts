import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync('src/desktop/verification-panel.js', 'utf8');
const shell = readFileSync('src/desktop/shell.html', 'utf8');
const rendererSource = readFileSync('src/desktop/renderer.js', 'utf8');

class Element {
  id: string;
  value = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  className = '';
  dataset: Record<string, string> = {};
  children: Element[] = [];
  listeners = new Map<string, Function[]>();
  constructor(id = '') { this.id = id; }
  addEventListener(type: string, callback: Function) { this.listeners.set(type, [...(this.listeners.get(type) || []), callback]); }
  async fire(type: string, event: unknown = {}) { if (type === 'click' && this.disabled) return; for (const callback of this.listeners.get(type) || []) await callback(event); }
  replaceChildren(...children: Element[]) { this.children = children; }
  append(...children: Element[]) { this.children.push(...children); }
  removeAttribute(name: string) { if (name === 'src') delete this.dataset.src; }
  setAttribute(name: string, value: string) { this.dataset[name] = value; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  get isConnected() { return true; }
  getAttribute(name: string) { return this.dataset[name] ?? null; }
}

function controller(apiOverrides: Record<string, unknown> = {}) {
  const ids = [...shell.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  const nodes = new Map(ids.map((id) => [id, new Element(id)]));
  const calls: Array<[string, ...unknown[]]> = [];
  const context = { workspaceId: 'ws-a' };
  const api = {
    getReviewVerification: async (reviewId: string, batchId?: string) => {
      calls.push(['verification', reviewId, batchId]);
      const resolvedBatch = batchId ?? 'batch-live';
      return { workspaceId: context.workspaceId, reviewId, batchId: resolvedBatch, item: { reviewId, batchId: resolvedBatch, status: 'readyForReview', report: { result: 'fixed', checkedFiles: [{ path: 'index.html', sha256: 'checked-sha' }], changes: [{ path: 'index.html', state: 'present', sha256: 'change-sha' }], retestMethod: '重新打开页面', targetCheck: { outcome: '通过', checkedRevisionId: 'R2', evidenceRevisionId: 'R1', targetRevisionId: 'R2', rationale: '按钮可见' } } }, history: [{ sequence: 1, at: '2026-01-01T00:00:00.000Z', kind: 'revisionLinked', message: '复验关联', revisionId: 'R2' }], sourceDraft: { fields: { expected: '标题应居中', actual: '标题偏左', severity: 'normal', reproduction: '' }, evidence: { path: 'index.html' } }, evidenceRevisionId: 'R1', targetRevisionId: 'R2', baseRevisionId: 'R1', reviewRevisionId: 'R2', flowSummaries: [] };
    },
    getFeedbackIssue: async (reviewId: string) => { calls.push(['issue', reviewId]); return { item: { reviewId, batchId: 'batch-live', status: 'readyForReview' } }; },
    getFeedbackEvidence: async (reviewId: string, batchId?: string) => { calls.push(['evidence', reviewId, batchId]); return 'data:image/png;base64,AA'; },
    revisionHistory: async (workspaceId: string, offset = 0) => { calls.push(['history', workspaceId, offset]); return { revisions: [{ revisionId: 'R1' }, { revisionId: 'R2' }], nextOffset: null }; },
    revisionChanges: async (...args: unknown[]) => { calls.push(['changes', ...args]); return { changes: [{ path: 'index.html', kind: 'modified', beforeSha256: 'before-sha', afterSha256: 'after-sha' }], nextOffset: null }; },
    decideFeedbackIssue: async (...args: unknown[]) => { calls.push(['decide', ...args]); return true; },
    resolveFeedbackIssue: async (...args: unknown[]) => { calls.push(['resolve', ...args]); return true; },
    openReviewComparison: async (input: unknown) => { calls.push(['compare', input]); return { workspaceId: 'ws-a', comparisonId: 'cmp' }; },
    openVerificationRevision: async (input: unknown) => { calls.push(['open-revision', input]); return { workspaceId: 'ws-a' }; },
    getPublishedFlow: async (...args: unknown[]) => { calls.push(['published-flow', ...args]); return { flowId: 'flow-a', workspaceId: 'ws-a', version: 4, name: '冻结流程', revisionId: 'R1', reconstructible: true, steps: [] }; },
    ...apiOverrides,
  } as Record<string, (...args: any[]) => Promise<any>>;
  const canvas: any = { owners: new Set<unknown>(), restored: 0, suspendGate: null as null | (() => Promise<void>), suspend: async (owner: unknown = 'legacy') => { canvas.owners.add(owner); if (canvas.suspendGate) await canvas.suspendGate(); }, restore: async (owner: unknown = 'legacy') => { canvas.owners.delete(owner); if (canvas.owners.size === 0) canvas.restored++; } };
  const window: any = { stonemarkDesktop: api, stonemarkFlowContext: () => ({ kind: 'workspace', workspaceId: context.workspaceId }), stonemarkReviewCanvas: canvas, stonemarkCurrentBaselineSelection: async () => ({ workspaceId: context.workspaceId, revisionId: 'R2', scenarioId: 'scene-r2', entryPageId: 'r2-entry' }), stonemarkRequestPreviewAction: (action: () => Promise<unknown>) => action() };
  const document: any = { querySelector: (selector: string) => nodes.get(selector.slice(1)) || null, querySelectorAll: (selector: string) => selector === 'dialog[open]' ? [...nodes.values()].filter(node => node.open) : [], createElement: (tag: string) => new Element(tag), activeElement: new Element('focus') };
  runInNewContext(source, { window, document, Promise, Error, Boolean, String });
  return { window, nodes, calls, context, canvas };
}

test('复验控制器按明确批次读取冻结资料，并以实际复验修订和expectedBatch执行通过', async () => {
  const h = controller({ getFeedbackIssue: async (reviewId: string) => ({ item: { reviewId, batchId: 'batch-old', status: 'readyForReview' } }) });
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-old' });
  assert.deepEqual(h.calls[0], ['verification', 'review-a', 'batch-old']);
  assert.deepEqual(h.calls[1], ['evidence', 'review-a', 'batch-old']);
  assert.equal(h.nodes.get('verification-evidence')?.hidden, false);
  const text = h.nodes.get('verification-summary')!.children.map(child => child.textContent).join(' ');
  assert.match(text, /checked-sha/); assert.match(text, /change-sha/); assert.match(text, /复验方法：重新打开页面/); assert.match(text, /检查修订 R2/); assert.match(text, /证据修订 R1/); assert.doesNotMatch(text, /readyForReview|normal|\[object Object\]/);
  const changes = h.nodes.get('verification-changes')!.children.map(child => child.textContent).join(' ');
  assert.match(changes, /before-sha/); assert.match(changes, /after-sha/);
  await h.nodes.get('verification-pass')!.fire('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.calls.find((call) => call[0] === 'decide'), ['decide', 'review-a', 'R2', 'pass', '人工复验通过', 'batch-old']);
});

test('省略批次时接受服务端选定的当前批次，并校验真实当前问题身份', async () => {
  const h = controller();
  await h.window.stonemarkVerification.open({ reviewId: 'review-a' });
  assert.deepEqual(h.calls[0], ['verification', 'review-a', undefined]);
  assert.deepEqual(h.calls[1], ['issue', 'review-a']);
  assert.equal(h.nodes.get('verification-pass')?.disabled, false);
  await h.nodes.get('verification-pass')!.fire('click');
  assert.equal(h.calls.find((call) => call[0] === 'decide')?.[5], 'batch-live');
});

test('已关闭或切换工作区后，延迟复验资料不会回填旧界面', async () => {
  let release: (value: any) => void = () => {};
  const h = controller({ getReviewVerification: () => new Promise((resolve) => { release = resolve; }) });
  const opening = h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-a' });
  await h.window.stonemarkVerification.close();
  h.context.workspaceId = 'ws-b';
  release({ workspaceId: 'ws-a', reviewId: 'review-a', batchId: 'batch-a', item: null, history: [], sourceDraft: { fields: { expected: '旧数据' } }, flowSummaries: [] });
  await opening;
  assert.equal(h.nodes.get('verification-summary')?.children.length, 0);
  assert.equal(h.nodes.get('verification-panel')?.open, false);
});

test('画布暂停在登记owner后失败时复验open回收本次token', async () => {
  const h = controller();
  h.canvas.suspend = async (owner: unknown) => { h.canvas.owners.add(owner); throw new Error('模拟暂停失败'); };
  const opened = await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-a' });
  assert.equal(opened, false);
  assert.equal(h.canvas.owners.size, 0);
  assert.equal(h.nodes.get('verification-panel')?.open, false);
  assert.match(h.nodes.get('verification-message')?.textContent || '', /无法打开复验面板/u);
});

test('批次快照属于其他批次时为只读，不会提交通过', async () => {
  const h = controller({ getReviewVerification: async (reviewId: string, batchId: string) => ({ workspaceId: 'ws-a', reviewId, batchId, item: { reviewId, batchId, status: 'readyForReview' }, history: [], sourceDraft: { fields: { expected: '旧批次标题', severity: 'normal' }, evidence: { path: 'index.html' } }, evidenceRevisionId: 'R1', targetRevisionId: 'R2', baseRevisionId: 'R1', reviewRevisionId: 'R2', flowSummaries: [] }), getFeedbackIssue: async (reviewId: string) => ({ item: { reviewId, batchId: 'batch-current', status: 'readyForReview' } }) });
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-history' });
  await h.nodes.get('verification-pass')!.fire('click');
  assert.equal(h.calls.some((call) => call[0] === 'decide'), false);
  assert.match(h.nodes.get('verification-message')?.textContent || '', /历史.*快照/);
});

test('手动复验先关闭面板，再以所选修订和原批次实际打开页面', async () => {
  const h = controller();
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-a' });
  h.nodes.get('verification-revision')!.value = 'R1';
  await h.nodes.get('verification-open')!.fire('click');
  await new Promise((resolve) => setImmediate(resolve));
  const opened = h.calls.find((call) => call[0] === 'open-revision') as [string, Record<string, unknown>] | undefined;
  assert.equal(opened?.[1].reviewId, 'review-a');
  assert.equal(opened?.[1].batchId, 'batch-a');
  assert.equal(opened?.[1].revisionId, 'R1');
  assert.equal(h.nodes.get('verification-panel')?.open, false);
});

test('仅选择不同修订不会改验收目标，必须显式关联并填写说明', async () => {
  const h = controller();
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-live' });
  h.nodes.get('verification-revision')!.value = 'R1';
  await h.nodes.get('verification-revision')!.fire('change');
  await h.nodes.get('verification-pass')!.fire('click');
  assert.equal(h.calls.some((call) => call[0] === 'decide'), false);
  h.nodes.get('verification-link-reason')!.value = '人工已复验 R1';
  await h.nodes.get('verification-link')!.fire('click');
  await new Promise((resolve) => setImmediate(resolve));
  const link = h.calls.find((call) => call[0] === 'resolve');
  assert.equal(link?.[2], 'R1');
  assert.equal(link?.[4], 'batch-live');
});

test('关联提交等待期间刷新被禁用，回包后按钮恢复且不会卡在busy', async () => {
  let release: (value: unknown) => void = () => {};
  const h = controller({ resolveFeedbackIssue: async (...args: unknown[]) => { h.calls.push(['resolve-pending', ...args]); return new Promise((resolve) => { release = resolve; }); } });
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-live' });
  h.nodes.get('verification-revision')!.value = 'R1';
  h.nodes.get('verification-link-reason')!.value = '复验 R1';
  const saving = h.nodes.get('verification-link')!.fire('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.nodes.get('verification-refresh')?.disabled, true);
  release(true);
  await saving;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.nodes.get('verification-refresh')?.disabled, false);
  assert.equal(h.nodes.get('verification-link')?.disabled, false);
});

test('复验对比、入口和冻结回放DOM脚本只加载一次且顺序正确', () => {
  for (const id of ['verification-panel', 'verification-revision', 'verification-compare', 'verification-open', 'verification-flow-replay', 'set-baseline-dialog']) {
    assert.equal([...shell.matchAll(new RegExp(`id="${id}"`, 'g'))].length, 1, `${id} 应只有一个节点`);
  }
  assert.equal([...shell.matchAll(/src="\.\/verification-panel\.js"/g)].length, 1);
  assert.ok(shell.indexOf('id="verification-panel"') < shell.indexOf('src="./verification-panel.js"'));
});

test('基线入口解析使用所选历史修订与该修订场景入口，不回退到当前索引入口', async () => {
  const match = rendererSource.match(/window\.stonemarkCurrentBaselineSelection = async \(\) => \{[\s\S]*?\n\};/);
  assert.ok(match, 'renderer应暴露实际基线选择函数');
  const vm: any = { context: { kind: 'workspace' }, activeWorkspaceId: 'ws-a', workspaceGeneration: 4, selectedRevision: () => 'R2', selectedScenario: () => 'scenario-old', desktop: { revisionInfo: async (_workspace: string, revision: string) => ({ project: { entryPageId: 'latest-entry', scenarios: [{ id: 'scenario-old', entryPageId: 'r2-entry' }] }, revision }) }, window: {} };
  runInNewContext(`${match[0]}\nglobalThis.pick=window.stonemarkCurrentBaselineSelection;`, vm);
  const selection = await vm.pick();
  assert.equal(selection.revisionId, 'R2');
  assert.equal(selection.scenarioId, 'scenario-old');
  assert.equal(selection.entryPageId, 'r2-entry');
});

test('报告准确显示人工无改动、受阻原因及已删除文件状态', async () => {
  const h = controller({ getReviewVerification: async (reviewId: string, batchId?: string) => ({ workspaceId: 'ws-a', reviewId, batchId: batchId || 'batch-live', item: { reviewId, batchId: batchId || 'batch-live', status: 'passed', report: { result: 'noChange', note: '人工检查无需改动', changes: [{ path: 'old.html', state: 'deleted' }] } }, history: [], sourceDraft: { fields: { expected: '标题应居中', severity: 'normal' }, evidence: { path: 'old.html' } }, evidenceRevisionId: 'R1', targetRevisionId: 'R2', baseRevisionId: 'R1', reviewRevisionId: 'R2', currentTarget: { path: 'old.html', revisionId: 'R2', target: { kind: 'region' } }, flowSummaries: [] }), getFeedbackIssue: async (reviewId: string) => ({ item: { reviewId, batchId: 'batch-live', status: 'readyForReview' } }) });
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-live' });
  let text = h.nodes.get('verification-summary')!.children.map(child => child.textContent).join(' ');
  assert.match(text, /处理结果：检查后无需修改/);
  assert.match(text, /处理说明：人工检查无需改动/);
  assert.match(text, /页面区域/);
  assert.match(text, /已删除：old\.html · 文件当前不存在/);
  assert.doesNotMatch(text, /SHA-256 未提供/);
  await h.window.stonemarkVerification.close();

  const blocked = controller({ getReviewVerification: async (reviewId: string, batchId?: string) => ({ workspaceId: 'ws-a', reviewId, batchId: batchId || 'batch-live', item: { reviewId, batchId: batchId || 'batch-live', status: 'readyForReview', report: { result: 'blocked', reason: '目标页面无法访问' } }, history: [], sourceDraft: { fields: { expected: '页面可打开', severity: 'high' }, evidence: { path: 'page.html' } }, evidenceRevisionId: 'R1', targetRevisionId: 'R2', baseRevisionId: null, reviewRevisionId: null, flowSummaries: [] }) });
  await blocked.window.stonemarkVerification.open({ reviewId: 'review-blocked', batchId: 'batch-live' });
  text = blocked.nodes.get('verification-summary')!.children.map(child => child.textContent).join(' ');
  assert.match(text, /处理结果：处理受阻/);
  assert.match(text, /受阻原因：目标页面无法访问/);
});

test('已保存基线的系统浏览器入口不读取取消前暂存的修订', async () => {
  const match = rendererSource.match(/window\.stonemarkOpenSavedBaselineExternal = async \(\) => \{[\s\S]*?\n\};/);
  assert.ok(match, 'renderer应暴露系统浏览器打开已保存基线的入口');
  const opened: unknown[][] = [];
  const vm: any = { context: { kind: 'workspace' }, activeWorkspaceId: 'ws-a', workspaceGeneration: 8, revisionHistory: { baseline: { revisionId: 'R2', entryPageId: 'r2-entry', scenarioId: 'old-scenario' } }, desktop: { openRevision: async (...args: unknown[]) => { opened.push(args); return { ok: true }; } }, showMessage: () => {}, window: {} };
  runInNewContext(`${match[0]}\nglobalThis.open=window.stonemarkOpenSavedBaselineExternal;`, vm);
  await vm.open();
  assert.deepEqual(opened[0], ['ws-a', 'R2', 'old-scenario', true, 'r2-entry']);
});

test('设置基线成功后仅通过历史加载刷新选项并返回保存结果', async () => {
  const match = rendererSource.match(/window\.stonemarkCommitBaseline = async \(selection\) => \{[\s\S]*?\n\};/);
  assert.ok(match, 'renderer 应暴露实际设置基线函数');
  const calls: unknown[][] = [];
  const history = { latestRevisionId: 'R3', baseline: { revisionId: 'R2' }, revisions: [{ revisionId: 'R2' }, { revisionId: 'R3' }] };
  const vm: any = {
    activeWorkspaceId: 'ws-a',
    selectedRevision: () => 'R2',
    desktop: { setRevisionBaseline: async (selection: unknown) => { calls.push(['save', selection]); return { ...history.baseline, saved: true }; } },
    loadRevisionHistory: async (preferred: string) => { calls.push(['load', preferred]); vm.revisionHistory = history; },
    renderRevisionOptions: (received: unknown) => { if (!received) throw new Error('缺少已加载的修订历史'); calls.push(['render', received]); },
    window: {},
  };
  runInNewContext(`${match[0]}\nglobalThis.commit=window.stonemarkCommitBaseline;`, vm);
  const selection = { workspaceId: 'ws-a', revisionId: 'R2', entryPageId: 'orders.detail', scenarioId: null };
  const result = await vm.commit(selection);
  assert.deepEqual(calls.map(call => call[0]), ['save', 'load']);
  assert.deepEqual(calls[1], ['load', 'R2']);
  assert.equal(vm.revisionHistory.baseline.revisionId, 'R2');
  assert.equal(result.saved, true);
});

test('基线确认调用真实提交刷新入口，成功后关闭弹窗并释放画布', async () => {
  const h = controller({ setRevisionBaseline: async (selection: unknown) => { h.calls.push(['baseline-save', selection]); return { revisionId: 'R2', saved: true }; } });
  const match = rendererSource.match(/window\.stonemarkCommitBaseline = async \(selection\) => \{[\s\S]*?\n\};/);
  assert.ok(match, 'renderer 应暴露实际设置基线函数');
  const history = { latestRevisionId: 'R3', baseline: { revisionId: 'R2' }, revisions: [{ revisionId: 'R2' }, { revisionId: 'R3' }] };
  const rendererVm: any = {
    window: h.window,
    desktop: { setRevisionBaseline: async (selection: unknown) => { h.calls.push(['baseline-save', selection]); return { revisionId: 'R2', saved: true }; } },
    activeWorkspaceId: 'ws-a',
    selectedRevision: () => 'R2',
    loadRevisionHistory: async (preferred: string) => { h.calls.push(['history-refresh', preferred]); rendererVm.revisionHistory = history; },
    renderRevisionOptions: (received: unknown) => { if (!received) throw new Error('缺少已加载的修订历史'); h.calls.push(['render-history', received]); },
  };
  runInNewContext(`${match[0]}\nglobalThis.commit=window.stonemarkCommitBaseline;`, rendererVm);
  h.window.stonemarkCommitBaseline = rendererVm.commit;

  await h.nodes.get('set-baseline')!.fire('click');
  const dialog = h.nodes.get('set-baseline-dialog')!;
  assert.equal(dialog.open, true);
  assert.equal(h.canvas.owners.size, 1);
  await h.nodes.get('set-baseline-confirm')!.fire('click');
  assert.equal(dialog.open, false);
  assert.deepEqual(h.calls.find(call => call[0] === 'history-refresh'), ['history-refresh', 'R2']);
  assert.equal(rendererVm.revisionHistory.baseline.revisionId, 'R2');
  await dialog.fire('close');
  assert.equal(h.canvas.owners.size, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(call => call[0] === 'baseline-save')?.[1])), { workspaceId: 'ws-a', revisionId: 'R2', scenarioId: 'scene-r2', entryPageId: 'r2-entry' });
});

test('基线保存失败或工作区切换时不误报成功关闭，也不写入旧工作区历史', async () => {
  const match = rendererSource.match(/window\.stonemarkCommitBaseline = async \(selection\) => \{[\s\S]*?\n\};/);
  assert.ok(match, 'renderer 应暴露实际设置基线函数');

  const failed = controller();
  failed.window.stonemarkCommitBaseline = async () => { throw new Error('服务暂不可用'); };
  await failed.nodes.get('set-baseline')!.fire('click');
  await failed.nodes.get('set-baseline-confirm')!.fire('click');
  assert.equal(failed.nodes.get('set-baseline-dialog')?.open, true);
  assert.match(failed.nodes.get('set-baseline-message')?.textContent || '', /服务暂不可用/u);
  assert.equal(failed.canvas.owners.size, 1);
  await failed.nodes.get('set-baseline-cancel')!.fire('click');
  await failed.nodes.get('set-baseline-dialog')!.fire('close');
  assert.equal(failed.canvas.owners.size, 0);

  const switched = controller();
  let releaseSave: (result: unknown) => void = () => {};
  const historyCalls: unknown[] = [];
  const rendererVm: any = {
    window: switched.window,
    desktop: { setRevisionBaseline: () => new Promise(resolve => { releaseSave = resolve; }) },
    activeWorkspaceId: 'ws-a',
    selectedRevision: () => 'R2',
    loadRevisionHistory: async () => { historyCalls.push('load'); },
    renderRevisionOptions: (history: unknown) => { if (!history) throw new Error('缺少修订历史'); },
  };
  runInNewContext(`${match[0]}\nglobalThis.commit=window.stonemarkCommitBaseline;`, rendererVm);
  switched.window.stonemarkCommitBaseline = rendererVm.commit;
  await switched.nodes.get('set-baseline')!.fire('click');
  const saving = switched.nodes.get('set-baseline-confirm')!.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  switched.context.workspaceId = 'ws-b';
  rendererVm.activeWorkspaceId = 'ws-b';
  releaseSave({ revisionId: 'R2', saved: true });
  await saving;
  assert.equal(switched.nodes.get('set-baseline-dialog')?.open, true);
  assert.deepEqual(historyCalls, []);
  assert.equal(switched.nodes.get('set-baseline-message')?.textContent, '');
  await switched.nodes.get('set-baseline-cancel')!.fire('click');
  await switched.nodes.get('set-baseline-dialog')!.fire('close');
  assert.equal(switched.canvas.owners.size, 0);
});

test('保存请求待回包时关闭并打开新问题会恢复刷新入口', async () => {
  let release: (value: unknown) => void = () => {};
  const h = controller({ resolveFeedbackIssue: () => new Promise(resolve => { release = resolve; }) });
  await h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-live' });
  h.nodes.get('verification-link-reason')!.value = '关联R1';
  h.nodes.get('verification-link')!.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.nodes.get('verification-refresh')?.disabled, true);
  await h.window.stonemarkVerification.close();
  await h.window.stonemarkVerification.open({ reviewId: 'review-b', batchId: 'batch-live' });
  assert.equal(h.nodes.get('verification-refresh')?.disabled, false);
  assert.equal(h.nodes.get('verification-link-reason')?.value, '', '新问题不能继承上一问题的关联说明');
  assert.equal(h.nodes.get('verification-decision-reason')?.value, '', '新问题不能继承上一问题的验收说明');
  release(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.nodes.get('verification-panel')?.open, true);
  assert.match(h.nodes.get('verification-summary')?.children[0]?.textContent || '', /标题应居中/);
});

test('初次资料加载与关联后复验资料加载期间始终禁用决策控件', async () => {
  let releaseInitialEvidence: (value: unknown) => void = () => {};
  let releaseLinkedEvidence: (value: unknown) => void = () => {};
  let evidenceCalls = 0;
  let linkedRevision: string | null = null;
  const h = controller({
    getReviewVerification: async (reviewId: string, batchId?: string) => {
      const batch = batchId || 'batch-live';
      return { workspaceId: 'ws-a', reviewId, batchId: batch, item: { reviewId, batchId: batch, status: 'readyForReview' }, history: [], sourceDraft: { fields: { expected: '按钮可见', severity: 'normal' } }, evidenceRevisionId: 'R1', targetRevisionId: 'R2', baseRevisionId: 'R1', reviewRevisionId: linkedRevision || 'R4', flowSummaries: [] };
    },
    getFeedbackEvidence: async () => {
      evidenceCalls++;
      if (evidenceCalls === 1) return new Promise(resolve => { releaseInitialEvidence = resolve; });
      if (evidenceCalls === 2) return new Promise(resolve => { releaseLinkedEvidence = resolve; });
      return 'data:image/png;base64,AA';
    },
    resolveFeedbackIssue: async (_reviewId: string, revisionId: string | null) => { linkedRevision = revisionId; return true; },
  });

  const opening = h.window.stonemarkVerification.open({ reviewId: 'review-a', batchId: 'batch-live' });
  await new Promise(resolve => setImmediate(resolve));
  for (const id of ['verification-refresh', 'verification-link', 'verification-pass', 'verification-return']) assert.equal(h.nodes.get(id)?.disabled, true, `${id} 在初次资料加载期间应禁用`);
  await h.nodes.get('verification-pass')!.fire('click');
  assert.equal(h.calls.some(call => call[0] === 'decide'), false);
  releaseInitialEvidence('data:image/png;base64,AA');
  await opening;
  assert.equal(h.nodes.get('verification-pass')?.disabled, false);

  h.nodes.get('verification-revision')!.value = 'R5';
  h.nodes.get('verification-link-reason')!.value = '已在 R5 复验';
  const linking = h.nodes.get('verification-link')!.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  for (const id of ['verification-refresh', 'verification-link', 'verification-pass', 'verification-return']) assert.equal(h.nodes.get(id)?.disabled, true, `${id} 在关联后的资料刷新期间应禁用`);
  await h.nodes.get('verification-pass')!.fire('click');
  assert.equal(h.calls.some(call => call[0] === 'decide'), false, '加载期间不能并发提交通过');
  releaseLinkedEvidence('data:image/png;base64,AA');
  await linking;
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.nodes.get('verification-pass')?.disabled, false);
  await h.nodes.get('verification-pass')!.fire('click');
  assert.deepEqual(h.calls.find(call => call[0] === 'decide'), ['decide', 'review-a', 'R5', 'pass', '人工复验通过', 'batch-live']);
});

test('首次读取失败后仍可刷新重试，关闭面板后刷新禁用', async () => {
  let failFirstRead = true;
  const h = controller({
    getReviewVerification: async (reviewId: string, batchId?: string) => {
      if (failFirstRead) throw new Error('首次读取暂时失败');
      const batch = batchId || 'batch-live';
      return { workspaceId: 'ws-a', reviewId, batchId: batch, item: { reviewId, batchId: batch, status: 'readyForReview' }, history: [], sourceDraft: { fields: { expected: '重试后可见', severity: 'normal' } }, evidenceRevisionId: 'R1', targetRevisionId: 'R2', baseRevisionId: 'R1', reviewRevisionId: 'R2', flowSummaries: [] };
    },
  });

  await h.window.stonemarkVerification.open({ reviewId: 'review-retry', batchId: 'batch-live' });
  assert.equal(h.nodes.get('verification-refresh')?.disabled, false, '首次API失败后刷新仍可用');
  assert.match(h.nodes.get('verification-message')?.textContent || '', /首次读取暂时失败/);

  failFirstRead = false;
  await h.nodes.get('verification-refresh')!.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(h.nodes.get('verification-summary')?.children[0]?.textContent || '', /重试后可见/);
  assert.equal(h.nodes.get('verification-refresh')?.disabled, false, '成功重试后刷新保持可用');

  await h.window.stonemarkVerification.close();
  assert.equal(h.nodes.get('verification-refresh')?.disabled, true, '关闭后刷新必须禁用');
});

test('基线准备期被其他弹窗接管后，迟到的画布暂停不会打开或恢复其他现场', async () => {
  const h = controller();
  let releaseSuspend: () => void = () => {};
  h.canvas.suspendGate = () => new Promise<void>((resolve) => { releaseSuspend = resolve; });
  const start = h.nodes.get('set-baseline')!.listeners.get('click')![0]({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.window.stonemarkVerification.isOpen(), true, '基线准备期应参加modal互斥');
  const otherOwner = Symbol('other-modal');
  h.canvas.suspendGate = null;
  await h.window.stonemarkReviewCanvas.suspend(otherOwner);
  await h.window.stonemarkVerification.closeForOtherDialog();
  assert.equal(h.nodes.get('set-baseline-dialog')?.open, false);
  assert.equal(h.canvas.owners.has(otherOwner), true);
  assert.equal(h.canvas.restored, 0);
  releaseSuspend();
  await start;
  assert.equal(h.nodes.get('set-baseline-dialog')?.open, false);
  assert.equal(h.canvas.owners.has(otherOwner), true);
  assert.equal(h.canvas.restored, 0);
  await h.window.stonemarkReviewCanvas.restore(otherOwner);
  assert.equal(h.canvas.restored, 1);
});
