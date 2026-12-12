import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync('src/desktop/delivery-panel.js', 'utf8');
const shell = readFileSync('src/desktop/shell.html', 'utf8');
const rendererSource = readFileSync('src/desktop/renderer.js', 'utf8');

class Element {
  id = ''; value = ''; textContent = ''; className = ''; hidden = false; disabled = false; open = false; checked = false; dataset: Record<string, string> = {};
  children: Element[] = []; listeners = new Map<string, Function[]>(); attributes = new Map<string, string>(); selected = false; isConnected = true;
  constructor(id = '') { this.id = id; }
  addEventListener(type: string, listener: Function) { this.listeners.set(type, [...(this.listeners.get(type) || []), listener]); }
  async fire(type: string) { if (type === 'click' && this.disabled) return; for (const listener of this.listeners.get(type) || []) await listener({ preventDefault() {}, target: this }); }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = [...nodes]; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { (globalThis as any).focused = this; }
  querySelector(selector: string) { const value = selector.match(/option\[value="([^"]+)"\]/)?.[1]; return this.children.find((item) => item.value === value) || null; }
}

function harness(overrides: Record<string, unknown> = {}) {
  const ids = [...shell.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  const nodes = new Map(ids.map((id) => [id, new Element(id)]));
  nodes.get('delivery-platform')!.value = 'both';
  nodes.get('delivery-import-mode')!.value = 'independent';
  nodes.get('delivery-import-mode')!.append(Object.assign(new Element(), { value: 'independent' }), Object.assign(new Element(), { value: 'merge' }), Object.assign(new Element(), { value: 'restore' }));
  const tabs = ['prototype', 'review', 'import'].map((tab) => { const node = new Element(); node.dataset.deliveryTab = tab; return node; });
  const dialogs = [...nodes.values()].filter((node) => ['project-panel', 'restart-preview-dialog', 'delivery-panel'].includes(node.id));
  const document: any = {
    activeElement: new Element('focus-return'),
    querySelector: (selector: string) => nodes.get(selector.slice(1)) || null,
    querySelectorAll: (selector: string) => selector === '[data-delivery-tab]' ? tabs : selector === 'dialog[open]' ? dialogs.filter((node) => node.open) : [],
    createElement: () => new Element(), createTextNode: (value: string) => new Element(value),
  };
  const calls: Array<[string, any]> = [];
  let workspaceId: string | null = 'ws-a';
  let failImportOnce = false;
  const api: any = {
    revisionInfo: async (_ws: string, revisionId: string) => ({ project: { projectId: 'project-a', name: '样例项目', entryPageId: 'latest-entry', scenarios: [{ id: 'scene-r2', name: 'R2场景', entryPageId: 'r2-entry' }], modules: [{ directory: '.', pages: [{ id: 'r2-entry', name: 'R2入口', path: 'index.html' }, { id: 'latest-entry', name: '最新入口', path: 'new.html' }] }] }, revisionId }),
    inspectPrototypeExport: async (input: any) => { calls.push(['prototype-inspect', input]); return { selection: input, diagnostics: [] }; },
    exportPrototype: async (input: any) => { calls.push(['prototype-export', input]); return { archivePath: 'C:/out/site.zip', fileName: 'site.zip', ...input, diagnostics: [] }; },
    exportWorkspacePackage: async (input: any) => { calls.push(['workspace-export', input]); return { archivePath: 'C:/out/review.zip', sha256: 'a'.repeat(64), sizeBytes: 512, manifest: {} }; },
    inspectWorkspacePackage: async () => ({ previewToken: 'preview-a', manifest: { name: '导入项目', projectId: 'project-b', workspaceId: 'ws-source', kind: 'backup' }, counts: { revisions: 3, drafts: 2, batches: 1, flows: 4, objects: 9 }, totalBytes: 9000, diagnostics: [], merge: { allowed: false, conflicts: ['项目身份不一致'] }, restore: { existingWorkspaceId: true, requiresConfirmRebind: true } }),
    importWorkspacePackage: async (input: any) => { calls.push(['import', input]); if (failImportOnce) { failImportOnce = false; throw new Error('模拟保存超时'); } return { workspace: { workspaceId: 'ws-a', name: '导入项目' }, mode: input.mode, counts: { revisions: 3 } }; },
    ...overrides,
  };
  const focus: any = { restored: 0, suspended: 0, owners: new Set<unknown>(), suspendGate: null as null | (() => Promise<void>), suspendGateUsed: false };
  const reviewCanvas = {
    suspend: async (owner: unknown = 'legacy') => { focus.owners.add(owner); focus.suspended++; if (focus.suspendGate && !focus.suspendGateUsed) { focus.suspendGateUsed = true; await focus.suspendGate(); } },
    restore: async (owner: unknown = 'legacy') => { focus.owners.delete(owner); if (focus.owners.size === 0) focus.restored++; },
  };
  const window: any = {
    stonemarkDesktop: api,
    stonemarkFlowContext: () => ({ kind: workspaceId ? 'workspace' : 'home', workspaceId }),
    stonemarkDeliverySnapshot: async () => ({ kind: 'workspace', workspaceId, generation: 1, revisions: [{ revisionId: 'R1' }, { revisionId: 'R2' }, { revisionId: 'R3' }], baseline: { revisionId: 'R2', entryPageId: 'r2-entry', scenarioId: 'scene-r2' }, selectedRevision: 'R3', selectedScenario: null }),
    stonemarkReviewCanvas: reviewCanvas,
    stonemarkApplyTransferredWorkspace: async (result: any) => { calls.push(['apply-import', result]); },
    stonemarkReview: { isOpen: () => false }, stonemarkFeedback: { isOpen: () => false }, stonemarkHandoff: { isOpen: () => false }, stonemarkFlow: { isOpen: () => false }, stonemarkVerification: { isOpen: () => false },
  };
  runInNewContext(source, { window, document, Map, Set, Promise, String, Boolean, Number, JSON, Object, Array, Error, crypto: { randomUUID: () => 'request-uuid' }, Option: class extends Element { constructor(label: string, value: string) { super(); this.textContent = label; this.value = value; } }, setTimeout, clearTimeout });
  return { window, nodes, tabs, calls, focus, api, setWorkspace: (value: string | null) => { workspaceId = value; }, failNextImport: () => { failImportOnce = true; } };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('默认原型导出采用已保存 R2 基线而非最新 R3，并且导出前必须预检', async () => {
  const h = harness();
  await h.window.stonemarkDelivery.open('prototype');
  await tick(); await tick();
  assert.equal(h.nodes.get('delivery-revision')?.value, 'R2');
  assert.equal(h.nodes.get('delivery-entry')?.value, 'r2-entry');
  assert.equal(h.nodes.get('delivery-scenario')?.value, 'scene-r2');
  assert.equal(h.nodes.get('delivery-platform')?.value, 'windows', 'Windows系统默认Windows平台');
  assert.equal(h.nodes.get('delivery-export-prototype')?.disabled, true);
  h.nodes.get('delivery-platform')!.value = 'both'; await h.nodes.get('delivery-platform')!.fire('change');
  await h.nodes.get('delivery-inspect-prototype')!.fire('click'); await tick();
  assert.equal(h.calls[0][0], 'prototype-inspect');
  assert.equal(h.calls[0][1].revisionId, 'R2'); assert.equal(h.calls[0][1].entryPageId, 'r2-entry');
  assert.equal(h.calls[0][1].scenarioId, 'scene-r2'); assert.equal(h.calls[0][1].platform, 'both');
  await h.nodes.get('delivery-export-prototype')!.fire('click'); await tick();
  assert.equal(h.calls[1][0], 'prototype-export');
  assert.match(h.nodes.get('delivery-prototype-result')!.textContent, /Windows 与 macOS/);
});

test('macOS系统默认macOS平台，用户仍可明确选择两种平台', async () => {
  const h = harness({ platform: 'darwin' });
  await h.window.stonemarkDelivery.open('prototype'); await tick(); await tick();
  assert.equal(h.nodes.get('delivery-platform')?.value, 'macos');
  h.nodes.get('delivery-platform')!.value = 'both'; await h.nodes.get('delivery-platform')!.fire('change');
  await h.nodes.get('delivery-inspect-prototype')!.fire('click'); await tick();
  assert.equal(h.calls.find((call) => call[0] === 'prototype-inspect')?.[1].platform, 'both');
});

test('无已保存基线时，导出默认跟随同工作区当前画布修订与默认场景', async () => {
  const h = harness();
  h.window.stonemarkDeliverySnapshot = async () => ({ kind: 'workspace', workspaceId: 'ws-a', generation: 1, revisions: [{ revisionId: 'R3' }, { revisionId: 'R5' }], baseline: null, currentCanvas: { revisionId: 'R3', scenarioId: null, entryPageId: 'canvas-entry' }, selectedRevision: 'R5', selectedScenario: 'toolbar-other-scene' });
  h.api.revisionInfo = async (_workspaceId: string, revisionId: string) => ({ project: { projectId: 'p', name: '冻结项目', entryPageId: 'r3-default', scenarios: [{ id: 'toolbar-other-scene', name: '其他场景', entryPageId: 'wrong-entry' }], modules: [{ directory: '.', pages: [{ id: 'canvas-entry', name: '当前画布入口', path: 'canvas.html' }, { id: 'r3-default', name: 'R3默认入口', path: 'index.html' }, { id: 'wrong-entry', name: '错误场景入口', path: 'wrong.html' }] }] }, revisionId });
  await h.window.stonemarkDelivery.open('prototype'); await tick(); await tick();
  assert.equal(h.nodes.get('delivery-revision')?.value, 'R3');
  assert.equal(h.nodes.get('delivery-scenario')?.value, '', '画布显式null场景不能回落工具栏场景');
  assert.equal(h.nodes.get('delivery-entry')?.value, 'canvas-entry');
});

test('修订选择变化会使旧预检失效，导出使用更新后的修订信息', async () => {
  const h = harness(); await h.window.stonemarkDelivery.open('prototype'); await tick(); await tick();
  await h.nodes.get('delivery-inspect-prototype')!.fire('click'); await tick();
  const revision = h.nodes.get('delivery-revision')!; revision.value = 'R3'; await revision.fire('change'); await tick();
  assert.equal(h.nodes.get('delivery-export-prototype')?.disabled, true);
  assert.equal(h.nodes.get('delivery-entry')?.value, 'latest-entry');
  await h.nodes.get('delivery-inspect-prototype')!.fire('click'); await tick();
  assert.equal(h.calls.at(-1)?.[1].revisionId, 'R3');
});

test('预检错误始终禁用导出，不被 busy 状态恢复逻辑打开', async () => {
  const h = harness({ inspectPrototypeExport: async () => ({ selection: {}, diagnostics: [{ severity: 'error', code: 'resource', path: 'img.png', message: '资源缺失' }] }) });
  await h.window.stonemarkDelivery.open('prototype'); await tick(); await tick();
  await h.nodes.get('delivery-inspect-prototype')!.fire('click'); await tick();
  assert.equal(h.nodes.get('delivery-export-prototype')?.disabled, true);
  assert.match(h.nodes.get('delivery-prototype-diagnostics')!.children[0].textContent, /资源缺失/);
});

test('检查失败时禁用导入，成功检查可选导入方式且恢复需明确确认', async () => {
  const h = harness(); await h.window.stonemarkDelivery.open('import');
  h.api.inspectWorkspacePackage = async () => { throw new Error('压缩包校验失败'); };
  await h.nodes.get('delivery-inspect-package')!.fire('click'); await tick();
  assert.equal(h.nodes.get('delivery-import-commit')?.disabled, true);
  h.api.inspectWorkspacePackage = async () => ({ previewToken: 'review-token', manifest: { name: '评审包', projectId: 'p', workspaceId: 'ws-a', kind: 'review' }, counts: { revisions: 2, drafts: 1, batches: 1, flows: 1, objects: 8 }, totalBytes: 2048, diagnostics: ['存在可读取的旧版资源提示。'], merge: { allowed: true, conflicts: [] }, restore: { existingWorkspaceId: false, requiresConfirmRebind: false } });
  await h.nodes.get('delivery-inspect-package')!.fire('click'); await tick();
  assert.equal(h.nodes.get('delivery-import-commit')?.disabled, false, '诊断提示不应阻断独立导入');
  assert.equal(h.nodes.get('delivery-import-message')?.textContent, '检查完成，可以选择导入方式。');
  const mode = h.nodes.get('delivery-import-mode')!; mode.value = 'merge'; await mode.fire('change');
  h.failNextImport(); await h.nodes.get('delivery-import-commit')!.fire('click'); await tick(); await tick();
  const firstMerge = h.calls.filter((call) => call[0] === 'import').at(-1)![1];
  assert.equal(mode.value, 'merge', '提交中的merge不能重置为independent');
  assert.equal(h.nodes.get('delivery-import-commit')?.disabled, false, 'merge失败后应保留重试入口');
  await h.nodes.get('delivery-import-commit')!.fire('click'); await tick();
  const retryMerge = h.calls.filter((call) => call[0] === 'import').at(-1)![1];
  assert.equal(firstMerge.requestId, retryMerge.requestId, 'merge失败重试复用同一请求ID');
  assert.equal(h.nodes.get('delivery-import-message')?.textContent, '当前工作区修订列表已刷新。重新打开问题或流程即可查看最新资料。');
  await h.window.stonemarkDelivery.open('import');

  h.api.inspectWorkspacePackage = async () => ({ previewToken: 'backup-token', manifest: { name: '备份项目', projectId: 'p', workspaceId: 'source-w', kind: 'backup' }, counts: { revisions: 2, drafts: 1, batches: 1, flows: 1, objects: 8 }, totalBytes: 2048, diagnostics: ['存在可读取的旧版资源提示。'], merge: { allowed: true, conflicts: ['身份不一致'] }, restore: { existingWorkspaceId: true, requiresConfirmRebind: true } });
  await h.nodes.get('delivery-inspect-package')!.fire('click'); await tick();
  mode.value = 'restore'; await mode.fire('change');
  assert.equal(h.nodes.get('delivery-confirm-rebind-wrap')?.hidden, false);
  assert.equal(h.nodes.get('delivery-import-commit')?.disabled, true);
  h.nodes.get('delivery-confirm-rebind')!.checked = true; await h.nodes.get('delivery-confirm-rebind')!.fire('change');
  h.failNextImport(); await h.nodes.get('delivery-import-commit')!.fire('click'); await tick();
  const first = h.calls.filter((call) => call[0] === 'import').at(-1)![1];
  await h.nodes.get('delivery-import-commit')!.fire('click'); await tick();
  const restoreCalls = h.calls.filter((call) => call[0] === 'import').slice(-2);
  const second = restoreCalls[1][1];
  assert.equal(first.requestId, second.requestId);
  assert.equal(first.confirmRebind, true);
  assert.equal(mode.value, 'restore', 'busy状态和失败回包不能把恢复方式重置为独立导入');
  assert.equal(h.nodes.get('delivery-confirm-rebind')?.checked, true, '失败回包应保留明确确认');
  assert.ok(h.calls.some((call) => call[0] === 'apply-import'));
});

test('交付说明准确区分评审包、完整备份和各类导入目录', async () => {
  assert.match(shell, /评审包包含本工作区已保存的问题、流程及其相关修订、最终截图和附件。完整备份还包含原始证据对象、宿主配置和运行记录。/);
  assert.match(shell, /选择 StoneMark ZIP 包进行检查。独立导入和恢复使用新空目录，合并关联当前工作区。/);
  assert.doesNotMatch(shell, /包内代码不会执行|导入将使用新目录/);
  const h = harness();
  await h.window.stonemarkDelivery.open('review'); await tick();
  assert.equal(h.nodes.get('delivery-workspace-summary')?.textContent, '工作区 ws-a · 已保存修订 3 项。');
});

test('原生文件选择取消保留上一次预览，工作区切换使延迟预检失效并恢复画布', async () => {
  const h = harness(); await h.window.stonemarkDelivery.open('import');
  await h.nodes.get('delivery-inspect-package')!.fire('click'); await tick();
  const prior = h.nodes.get('delivery-import-preview')!.children[0];
  h.api.inspectWorkspacePackage = async () => ({ cancelled: true });
  await h.nodes.get('delivery-inspect-package')!.fire('click'); await tick();
  assert.equal(h.nodes.get('delivery-import-preview')!.children[0], prior, '取消文件选择保留已检查预览');

  let release: (value: any) => void = () => {};
  h.api.inspectPrototypeExport = () => new Promise((resolve) => { release = resolve; });
  await h.window.stonemarkDelivery.close(); await h.window.stonemarkDelivery.open('prototype'); await tick(); await tick();
  h.nodes.get('delivery-inspect-prototype')!.fire('click'); await tick();
  h.setWorkspace('ws-b'); h.window.stonemarkDelivery.preview({ workspaceId: 'ws-b' }, 'workspace');
  release({ selection: {}, diagnostics: [] }); await tick();
  assert.equal(h.nodes.get('delivery-panel')?.open, false);
  assert.equal(h.nodes.get('delivery-prototype-diagnostics')?.children.length, 0);
  assert.ok(h.focus.restored >= 1);
});

test('预检期间禁用页签，工作区切换会取消旧操作且恢复面板状态', async () => {
  let release: (value: unknown) => void = () => {};
  const h = harness({ inspectPrototypeExport: () => new Promise((resolve) => { release = resolve; }) });
  await h.window.stonemarkDelivery.open('prototype'); await tick(); await tick();
  const inspection = h.nodes.get('delivery-inspect-prototype')!.fire('click');
  await tick();
  assert.ok(h.tabs.every((button) => button.disabled), '操作期间页签应禁用');
  await h.tabs.find((button) => button.dataset.deliveryTab === 'import')!.fire('click');
  assert.equal(h.nodes.get('delivery-import-view')?.hidden, true, '禁用页签不能切离仍在执行的预检');
  h.setWorkspace('ws-b'); h.window.stonemarkDelivery.preview({ workspaceId: 'ws-b' }, 'workspace');
  release({ selection: {}, diagnostics: [] });
  await inspection; await tick();
  assert.equal(h.nodes.get('delivery-panel')?.open, false);
  assert.equal(h.tabs.every((button) => !button.disabled), true, '失效操作不能留下禁用状态');
  assert.equal(h.focus.owners.size, 0, 'workspace切换后不能残留画布暂停owner');
});

test('准备期取消与另一个弹窗接管画布时，迟到的delivery打开不会显示或恢复他人画布', async () => {
  const h = harness();
  let releaseSuspend: () => void = () => {};
  h.focus.suspendGate = () => new Promise<void>((resolve) => { releaseSuspend = resolve; });
  const opening = h.window.stonemarkDelivery.open('import');
  await tick();
  assert.equal(h.window.stonemarkDelivery.isOpen(), true, '准备期也应被互斥协调看到');
  const otherOwner = Symbol('other-modal');
  await h.window.stonemarkReviewCanvas.suspend(otherOwner);
  await h.window.stonemarkDelivery.closeForOtherDialog();
  assert.equal(h.nodes.get('delivery-panel')?.open, false);
  assert.equal(h.focus.owners.has(otherOwner), true);
  assert.equal(h.focus.restored, 0, '其他弹窗接管时不得恢复原生画布');
  releaseSuspend();
  await opening;
  assert.equal(h.nodes.get('delivery-panel')?.open, false, '旧的suspend回包不能再显示交付面板');
  assert.equal(h.focus.owners.has(otherOwner), true);
  assert.equal(h.focus.restored, 0);
  await h.window.stonemarkReviewCanvas.restore(otherOwner);
  assert.equal(h.focus.restored, 1, '最后一个owner退出后画布恢复');
});

test('merge与restore提交失败时保留选择并允许沿用同一请求ID重试', async () => {
  const h = harness();
  await h.window.stonemarkDelivery.open('import');
  h.api.inspectWorkspacePackage = async () => ({ previewToken: 'backup-deferred', manifest: { name: '项目备份', projectId: 'p', workspaceId: 'ws-a', kind: 'backup' }, counts: { revisions: 1, drafts: 1, batches: 1, flows: 1, objects: 4 }, totalBytes: 2048, diagnostics: ['包含旧版可读取资源。'], merge: { allowed: true, conflicts: [] }, restore: { existingWorkspaceId: true, requiresConfirmRebind: true } });
  await h.nodes.get('delivery-inspect-package')!.fire('click'); await tick();
  const mode = h.nodes.get('delivery-import-mode')!;
  const confirm = h.nodes.get('delivery-confirm-rebind')!;
  mode.value = 'restore'; await mode.fire('change'); confirm.checked = true; await confirm.fire('change');

  let releaseReject: ((error: Error) => void) | null = null;
  const importRequests: any[] = [];
  let requestNumber = 0;
  h.api.importWorkspacePackage = (input: any) => {
    importRequests.push(input); requestNumber++;
    if (requestNumber === 1 || requestNumber === 3) return new Promise((_resolve, reject) => { releaseReject = reject; });
    return Promise.resolve({ cancelled: true });
  };
  const commit = h.nodes.get('delivery-import-commit')!;
  await commit.fire('click'); await tick();
  assert.equal(mode.value, 'restore'); assert.equal(confirm.checked, true);
  assert.equal(commit.disabled, true, '等待中的native导入不能重复提交');
  releaseReject!(new Error('恢复目标目录暂不可用')); await tick(); await tick();
  assert.equal(mode.value, 'restore'); assert.equal(confirm.checked, true);
  assert.equal(commit.disabled, false, '失败后恢复原请求操作入口');
  const restoreId = importRequests[0].requestId;
  await commit.fire('click'); await tick();
  assert.equal(importRequests[1].requestId, restoreId, 'restore失败重试复用请求ID');
  assert.equal(importRequests[1].confirmRebind, true);

  mode.value = 'merge'; await mode.fire('change');
  await commit.fire('click'); await tick();
  assert.equal(mode.value, 'merge'); assert.equal(commit.disabled, true);
  releaseReject!(new Error('合并目标暂不可用')); await tick(); await tick();
  assert.equal(mode.value, 'merge'); assert.equal(commit.disabled, false);
  const mergeId = importRequests[2].requestId;
  await commit.fire('click'); await tick();
  assert.equal(importRequests[3].requestId, mergeId, 'merge失败重试复用请求ID');
});

test('Escape 关闭可恢复焦点与画布，矮窗口样式保留滚动空间', async () => {
  const h = harness(); await h.window.stonemarkDelivery.open('import');
  await h.nodes.get('delivery-panel')!.fire('cancel');
  assert.equal(h.nodes.get('delivery-panel')?.open, false);
  assert.equal(h.focus.restored, 1);
  assert.match(shell, /max-height:560px/);
  assert.match(shell, /#delivery-panel\{max-height:98vh\}/);
});

test('核心按钮有标签、dialog唯一，首页与工作台入口和脚本顺序正确', () => {
  for (const id of ['delivery-panel', 'delivery-home-open', 'delivery-workbench-open', 'delivery-revision', 'delivery-entry', 'delivery-import-mode', 'delivery-import-commit']) assert.equal([...shell.matchAll(new RegExp(`id="${id}"`, 'g'))].length, 1);
  assert.equal([...shell.matchAll(/src="\.\/delivery-panel\.js"/g)].length, 1);
  assert.ok(shell.indexOf('id="delivery-panel"') < shell.indexOf('src="./delivery-panel.js"'));
  assert.match(shell, /for="delivery-revision"/); assert.match(shell, /for="delivery-platform"/);
  assert.match(shell, /id="delivery-home-open"/); assert.match(shell, /id="delivery-workbench-open"/);
  assert.match(shell, /for="delivery-revision"/); assert.match(shell, /for="delivery-entry"/); assert.match(shell, /for="delivery-platform"/);
});

test('交付默认基线只采用本次服务端历史，旧缓存和空基线都不能回落', async () => {
  const match = rendererSource.match(/window\.stonemarkDeliverySnapshot = async \(\) => \{[\s\S]*?\n\};/);
  assert.ok(match);
  async function snapshot(freshBaseline: unknown, currentCanvas: unknown = null) {
    const vm: any = {
      window: {}, context: { kind: 'workspace' }, activeWorkspaceId: 'ws-a', workspaceGeneration: 3,
      revisionHistory: { baseline: { revisionId: 'R2', entryPageId: 'old-entry', scenarioId: 'old-scene' } }, previewState: currentCanvas ? { workspaceId: 'ws-a', ...currentCanvas as object } : null,
      selectedRevision: () => 'R4', selectedScenario: () => '',
      desktop: { revisionHistory: async () => ({ revisions: [{ revisionId: 'R4' }], nextOffset: null, baseline: freshBaseline }) },
    };
    runInNewContext(`${match![0]}\nglobalThis.readSnapshot = window.stonemarkDeliverySnapshot;`, vm);
    return vm.readSnapshot();
  }
  const fresh = await snapshot({ revisionId: 'R3', entryPageId: 'r3-entry', scenarioId: 'r3-scene' });
  assert.equal(fresh.baseline.revisionId, 'R3'); assert.equal(fresh.baseline.entryPageId, 'r3-entry'); assert.equal(fresh.selectedRevision, 'R4');
  assert.equal((await snapshot(null)).baseline, null, '服务端确认无基线时不可使用旧缓存');
  const canvas = await snapshot(null, { revisionId: 'R3', scenarioId: null, entryPageId: 'canvas-entry' });
  assert.equal(canvas.currentCanvas.revisionId, 'R3'); assert.equal(canvas.currentCanvas.scenarioId, null); assert.equal(canvas.currentCanvas.entryPageId, 'canvas-entry');
});

test('导入projectIndex等待期间切换工作区，迟到结果不会强制切入旧workspace', async () => {
  const match = rendererSource.match(/window\.stonemarkApplyTransferredWorkspace = async \(result\) => \{[\s\S]*?\n\};/);
  assert.ok(match);
  let releaseIndex: (value: unknown) => void = () => {};
  const entered: unknown[] = [];
  const vm: any = {
    window: {}, context: { workspaceId: 'ws-old', kind: 'workspace' }, activeWorkspaceId: 'ws-old', workspaceGeneration: 8,
    desktop: { context: async () => ({ workspaceId: 'ws-new', kind: 'workspace', project: { projectId: 'p' } }), projectIndex: () => new Promise((resolve) => { releaseIndex = resolve; }) },
    renderRevisionOptions: () => {}, selectedRevision: () => 'R1', enterWorkspace: async (result: unknown) => { entered.push(result); }, loadRevisionHistory: async () => {},
  };
  runInNewContext(`${match![0]}\nglobalThis.apply = window.stonemarkApplyTransferredWorkspace;`, vm);
  const applying = vm.apply({ workspace: { workspaceId: 'ws-new' }, mode: 'independent' });
  await tick();
  vm.workspaceGeneration = 9; vm.activeWorkspaceId = 'ws-other'; vm.context = { workspaceId: 'ws-other', kind: 'workspace' };
  releaseIndex({ project: {} });
  await assert.rejects(applying, /当前工作区已变化/);
  assert.equal(entered.length, 0);
});

test('合并仅刷新修订数据，不重进工作区或改变演示现场', async () => {
  const match = rendererSource.match(/window\.stonemarkApplyTransferredWorkspace = async \(result\) => \{[\s\S]*?\n\};/);
  assert.ok(match);
  const rendered: Array<[any, string | undefined]> = [], entered: unknown[] = [];
  const vm: any = {
    window: {}, context: { workspaceId: 'ws-a', kind: 'workspace' }, activeWorkspaceId: 'ws-a', workspaceGeneration: 2,
    desktop: { context: async () => ({ workspaceId: 'ws-a', kind: 'workspace' }), revisionHistory: async () => ({ revisions: [{ revisionId: 'R1' }], nextOffset: null, latestRevisionId: 'R1' }) },
    renderRevisionOptions: (history: any, preferred?: string) => rendered.push([history, preferred]), selectedRevision: () => 'R1', enterWorkspace: async (value: unknown) => entered.push(value), loadRevisionHistory: async () => { throw new Error('合并不应重进/刷新预览'); },
  };
  runInNewContext(`${match![0]}\nglobalThis.apply = window.stonemarkApplyTransferredWorkspace;`, vm);
  assert.equal(await vm.apply({ workspace: { workspaceId: 'ws-a' }, mode: 'merge' }), true);
  assert.equal(entered.length, 0);
  assert.equal(JSON.stringify(rendered[0][0].revisions), JSON.stringify([{ revisionId: 'R1' }]));
  assert.equal(rendered[0][1], 'R1');
});

test('同ID恢复会明确重置旧预览标记以打开恢复后的修订', async () => {
  const match = rendererSource.match(/window\.stonemarkApplyTransferredWorkspace = async \(result\) => \{[\s\S]*?\n\};/);
  assert.ok(match);
  const entered: Array<[unknown, unknown]> = [];
  const existingContext = { workspaceId: 'ws-a', kind: 'workspace' };
  const restoredContext = { workspaceId: 'ws-a', kind: 'workspace', revisionId: 'R3', directory: 'D:/restored' };
  const vm: any = {
    window: {}, context: existingContext, activeWorkspaceId: 'ws-a', workspaceGeneration: 7,
    desktop: { context: async () => restoredContext, projectIndex: async () => ({ project: {} }) },
    enterWorkspace: async (result: unknown, options: unknown) => { entered.push([result, options]); },
  };
  runInNewContext(`${match[0]}\nglobalThis.apply = window.stonemarkApplyTransferredWorkspace;`, vm);
  assert.equal(await vm.apply({ workspace: { workspaceId: 'ws-a' }, mode: 'restore' }), true);
  assert.equal(entered.length, 1);
  assert.equal((entered[0]![1] as { forceSessionReset: boolean }).forceSessionReset, true);
  assert.equal((entered[0]![0] as { directory: string }).directory, 'D:/restored');
});

test('无真实工作区的首页导入不会露出上一个项目的修订选择', async () => {
  const h = harness(); h.setWorkspace(null);
  await h.window.stonemarkDelivery.open('prototype'); await tick();
  assert.equal(h.nodes.get('delivery-revision')?.value, '');
  assert.equal(h.nodes.get('delivery-entry')?.value, '');
  assert.equal(h.nodes.get('delivery-export-prototype')?.disabled, true);
  assert.match(h.nodes.get('delivery-prototype-context')?.textContent || '', /请先打开已登记工作区/);
  await h.window.stonemarkDelivery.close();
  await h.window.stonemarkDelivery.open('review'); await tick();
  assert.equal(h.nodes.get('delivery-export-review')?.disabled, true);
  assert.equal(h.nodes.get('delivery-export-backup')?.disabled, true);
  assert.match(h.nodes.get('delivery-workspace-summary')?.textContent || '', /请先打开已登记工作区/);
});

test('renderer原生画布owner token可并发接管，迟到restore不会露出其他弹窗画布', async () => {
  const match = rendererSource.match(/window\.stonemarkReviewCanvas = \{[\s\S]*?\n\};/);
  assert.ok(match);
  const owners = new Set<unknown>(); const updates: number[] = [];
  const vm: any = { window: {}, reviewCanvasOwners: owners, defaultReviewCanvasOwner: Symbol('legacy'), updateCanvasBounds: () => updates.push(owners.size), flushCanvasBounds: async () => {}, };
  runInNewContext(`${match[0]}\nglobalThis.canvas = window.stonemarkReviewCanvas;`, vm);
  const first = Symbol('delivery'), second = Symbol('baseline');
  await vm.canvas.suspend(first); await vm.canvas.suspend(second);
  await vm.canvas.restore(first);
  assert.equal(owners.has(second), true);
  assert.equal(owners.size, 1);
  assert.equal(updates.at(-1), 1);
  await vm.canvas.restore(second);
  assert.equal(owners.size, 0);
  await vm.canvas.suspend();
  await vm.canvas.restore();
  assert.equal(owners.size, 0, '既有无参数调用仍保持兼容');
});
