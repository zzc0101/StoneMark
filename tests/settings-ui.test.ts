import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync('src/desktop/settings-panel.js', 'utf8');
const shell = readFileSync('src/desktop/shell.html', 'utf8');
class Element {
  id = ''; value = ''; textContent = ''; hidden = false; disabled = false; open = false; classList = { toggle() {} }; dataset: Record<string, string> = {};
  children: Element[] = []; listeners = new Map<string, Function[]>(); isConnected = true;
  constructor(id = '') { this.id = id; }
  addEventListener(type: string, fn: Function) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
  async fire(type: string) { if (type === 'click' && this.disabled) return; for (const fn of this.listeners.get(type) || []) await fn({ preventDefault() {}, target: this }); }
  append(...items: Element[]) { this.children.push(...items); }
  replaceChildren(...items: Element[]) { this.children = items; }
  showModal() { this.open = true; }
  close() { this.open = false; void this.fire('close'); }
  focus() { (globalThis as any).focused = this; }
}
function make(overrides: Record<string, unknown> = {}) {
  const ids = [...shell.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  const nodes = new Map(ids.map((id) => [id, new Element(id)]));
  const document: any = { activeElement: new Element('prior-focus'), querySelector: (s: string) => nodes.get(s.slice(1)) || null, createElement: () => new Element() };
  let workspaceId: string | null = 'ws-a';
  const calls: any[] = [];
  const retries: any[] = [];
  let failSave = false;
  const api: any = {
    getServiceStatus: async () => ({ ready: true, serviceVersion: '1', platform: 'win32', pid: 123 }),
    retry: async () => { retries.push(workspaceId); return { workspaceId, ready: true, instanceId: 'service-reconnected' }; },
    getWorkspaceSettings: async () => ({ workspaceId: 'ws-a', version: 2, settings: { defaultEntryPageId: 'home', defaultScenarioId: null, viewport: { mode: 'responsive', zoom: 'fit' }, network: { allowedOrigins: [] } } }),
    getWorkspaceDiagnostics: async () => ({ workspaceId: 'ws-a', dataDirectory: 'C:/p/.stonemark', databaseBytes: 1, walBytes: 0, stagingBytes: 0, totalBytes: 1, freeBytes: 9, diagnostics: [] }),
    revisionInfo: async () => ({ project: { scenarios: [{ id: 'inherit', name: '合法inherit' }, { id: 'none', name: '合法none' }], modules: [{ pages: [{ id: 'home', name: '主页', path: 'index.html' }] }] } }),
    saveWorkspaceSettings: async (input: any, expectedWorkspaceId: string) => { calls.push({ input, expectedWorkspaceId }); if (failSave) throw new Error('CAS 冲突'); return { workspaceId: expectedWorkspaceId, version: 3, settings: input.settings }; },
    onPreviewState: () => () => {}, ...overrides,
  };
  const owners = new Set<unknown>();
  const window: any = { stonemarkDesktop: api, stonemarkFlowContext: () => ({ kind: workspaceId ? 'workspace' : 'home', workspaceId, revisionId: 'R1' }), stonemarkReviewCanvas: { suspend: async (owner: unknown) => owners.add(owner), restore: async (owner: unknown) => owners.delete(owner) } };
  for (const name of ['stonemarkDelivery', 'stonemarkFeedback', 'stonemarkFlow', 'stonemarkReview', 'stonemarkVerification', 'stonemarkHandoff']) window[name] = { isOpen: () => false, closeForOtherDialog: async () => true };
  runInNewContext(source, { window, document, Promise, Map, Set, String, Boolean, Number, Object, Array, Error });
  return { window, nodes, calls, retries, owners, setWorkspace: (value: string | null) => { workspaceId = value; }, failSave: () => { failSave = true; } };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('设置入口 DOM 与界面 API 存在，打开读取数据并按版本保存', async () => {
  assert.match(shell, /id="settings-open"/u);
  assert.match(shell, /<select id="settings-entry"><\/select>/u, '入口设置必须使用可动态填充的选择框');
  assert.doesNotMatch(shell, /<input\b[^>]*id="settings-entry"/u, '入口设置不能退回手工输入');
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick(); await tick(); await tick(); await tick();
  assert.equal(h.nodes.get('settings-panel')!.open, true);
  assert.equal(h.nodes.get('settings-service')!.textContent.includes('已就绪'), true);
  assert.equal(h.nodes.get('settings-storage')!.textContent.includes('C:\/p'), true);
  const entryOptions = h.nodes.get('settings-entry')!.children.map((item) => item.value);
  assert.deepEqual(entryOptions, ['__inherit__', 'home']);
  assert.equal(h.nodes.get('settings-entry')!.value, 'home');
  h.nodes.get('settings-entry')!.value = '__inherit__';
  h.nodes.get('settings-scenario')!.value = '__none__';
  await h.nodes.get('settings-save')!.fire('click'); await tick(); await tick();
  assert.equal(h.calls[0].expectedWorkspaceId, 'ws-a');
  assert.equal(h.calls[0].input.expectedVersion, 2);
  assert.equal(h.calls[0].input.settings.defaultEntryPageId, undefined);
  assert.equal(h.calls[0].input.settings.defaultScenarioId, null);
  assert.equal(h.nodes.get('settings-status')!.textContent.includes('版本 3'), true);
});

test('设置诊断重试先重连服务，再重读服务状态和工作区诊断', async () => {
  let statusReads = 0;
  let diagnosticReads = 0;
  const h = make({
    getServiceStatus: async () => { statusReads++; return { ready: true, serviceVersion: '1', platform: 'win32', pid: 123 }; },
    getWorkspaceDiagnostics: async () => { diagnosticReads++; return { workspaceId: 'ws-a', dataDirectory: 'C:/p/.stonemark', databaseBytes: 2, walBytes: 0, stagingBytes: 0, totalBytes: 2, freeBytes: 9, diagnostics: [] }; },
  });
  await h.window.stonemarkSettings.open();
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(statusReads, 1);
  assert.equal(diagnosticReads, 1);
  await h.nodes.get('settings-retry')!.fire('click');
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(h.retries, ['ws-a']);
  assert.equal(statusReads, 2);
  assert.equal(diagnosticReads, 2);
  assert.match(h.nodes.get('settings-service')!.textContent, /已就绪/u);
  assert.match(h.nodes.get('settings-storage')!.textContent, /数据库 2 字节/u);
  assert.equal(h.nodes.get('settings-retry')!.disabled, false);
});

test('首页没有workspace ID时接受真实demo重连回包并重读服务状态', async () => {
  let statusReads = 0;
  const h = make({
    getServiceStatus: async () => { statusReads++; return { ready: true, serviceVersion: '1', platform: 'win32', pid: 123 }; },
    retry: async () => ({ workspaceId: 'demo-workspace-id', ready: true, instanceId: 'service-reconnected' }),
  });
  h.setWorkspace(null);
  await h.window.stonemarkSettings.open();
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(h.nodes.get('settings-panel')!.dataset.workspaceId, '');
  assert.equal(statusReads, 1);
  await h.nodes.get('settings-retry')!.fire('click');
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(statusReads, 2);
  assert.equal(h.nodes.get('settings-panel')!.open, true);
  assert.doesNotMatch(h.nodes.get('settings-status')!.textContent, /其他工作区/u);
  assert.match(h.nodes.get('settings-service')!.textContent, /已就绪/u);
});

test('已有workspace时拒绝其他工作区的重连回包', async () => {
  let statusReads = 0;
  const h = make({
    getServiceStatus: async () => { statusReads++; return { ready: true, serviceVersion: '1', platform: 'win32', pid: 123 }; },
    retry: async () => ({ workspaceId: 'ws-other', ready: true, instanceId: 'wrong-service' }),
  });
  await h.window.stonemarkSettings.open();
  for (let i = 0; i < 4; i++) await tick();
  await h.nodes.get('settings-retry')!.fire('click');
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(statusReads, 1, '错误工作区回包不能启动旧workspace诊断重读');
  assert.match(h.nodes.get('settings-status')!.textContent, /重连失败：重连返回了其他工作区/u);
  assert.equal(h.nodes.get('settings-retry')!.disabled, false);
});

test('服务重连失败显示可重试提示，后续点击可成功', async () => {
  let attempts = 0;
  const h = make({ retry: async () => {
    attempts++;
    if (attempts === 1) throw new Error('服务暂不可达');
    return { workspaceId: 'ws-a', ready: true };
  } });
  await h.window.stonemarkSettings.open();
  for (let i = 0; i < 5; i++) await tick();
  await h.nodes.get('settings-retry')!.fire('click');
  for (let i = 0; i < 5; i++) await tick();
  assert.match(h.nodes.get('settings-status')!.textContent, /重连失败：服务暂不可达。可重试/u);
  assert.equal(h.nodes.get('settings-retry')!.disabled, false);
  await h.nodes.get('settings-retry')!.fire('click');
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(attempts, 2);
  assert.match(h.nodes.get('settings-service')!.textContent, /已就绪/u);
});

test('设置关闭或切工作区后迟到的重连回包不更新界面', async () => {
  let release!: (value: any) => void;
  const deferred = new Promise((resolve) => { release = resolve; });
  const h = make({ retry: async () => deferred });
  await h.window.stonemarkSettings.open();
  for (let i = 0; i < 5; i++) await tick();
  await h.nodes.get('settings-retry')!.fire('click');
  await tick();
  assert.equal(h.nodes.get('settings-retry')!.disabled, true);
  h.setWorkspace('ws-b');
  h.window.stonemarkSettings.workspaceChanged('ws-b');
  await tick();
  const closedMessage = h.nodes.get('settings-status')!.textContent;
  release({ workspaceId: 'ws-a', ready: true });
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(h.nodes.get('settings-panel')!.open, false);
  assert.equal(h.nodes.get('settings-status')!.textContent, closedMessage);
  assert.equal(h.nodes.get('settings-service')!.textContent.includes('ws-a'), false);
});

test('场景 sentinel 与合法 none/inherit ID 不冲突', async () => {
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick(); await tick(); await tick(); await tick();
  const values = h.nodes.get('settings-scenario')!.children.map((item) => item.value);
  assert.ok(values.includes('__inherit__'));
  assert.ok(values.includes('__none__'));
  assert.ok(values.includes('inherit'));
  assert.ok(values.includes('none'));
  assert.equal(h.nodes.get('settings-scenario')!.value, '__none__');
});

test('CAS 冲突保留用户输入，宽高无效时不发保存请求', async () => {
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick(); await tick(); await tick(); await tick();
  h.nodes.get('settings-entry')!.value = 'user-value'; h.nodes.get('settings-viewport')!.value = 'custom'; h.nodes.get('settings-width')!.value = 'bad';
  await h.nodes.get('settings-save')!.fire('click'); await tick(); await tick();
  assert.equal(h.calls.length, 0);
  h.nodes.get('settings-width')!.value = '800'; h.nodes.get('settings-height')!.value = '600'; h.failSave();
  await h.nodes.get('settings-save')!.fire('click'); await tick(); await tick();
  assert.equal(h.nodes.get('settings-entry')!.value, 'user-value');
  assert.match(h.nodes.get('settings-status')!.textContent, /CAS 冲突/u);
});

test('revisionInfo延迟期间锁定表单，加载完成前不能提交覆盖设置', async () => {
  let release!: (value: any) => void;
  const deferred = new Promise((resolve) => { release = resolve; });
  const h = make({ revisionInfo: () => deferred });
  const opening = h.window.stonemarkSettings.open(); await tick(); await tick();
  assert.equal(h.nodes.get('settings-save')!.disabled, true);
  await h.nodes.get('settings-save')!.fire('click');
  assert.equal(h.calls.length, 0);
  release({ project: { scenarios: [], modules: [{ pages: [{ id: 'home', name: '首页' }] }] } });
  await opening;
  assert.equal(h.nodes.get('settings-entry')!.value, 'home');
  assert.equal(h.nodes.get('settings-save')!.disabled, false);
});

test('切工作区后A的延迟读取不覆盖B，旧modal owner不会恢复新owner', async () => {
  let releaseA!: (value: any) => void;
  const delayedA = new Promise((resolve) => { releaseA = resolve; });
  let reads = 0;
  const h = make({ getWorkspaceSettings: async () => ++reads === 1 ? delayedA : ({ workspaceId: 'ws-b', version: 4, settings: { defaultEntryPageId: 'page-b', defaultScenarioId: 'scene-b', viewport: { mode: 'desktop', zoom: 100 }, network: { allowedOrigins: [] } } }), getWorkspaceDiagnostics: async () => ({ workspaceId: 'ws-b', dataDirectory: 'B', databaseBytes: 1, walBytes: 0, stagingBytes: 0, totalBytes: 1, freeBytes: 2, diagnostics: [] }) });
  const openA = h.window.stonemarkSettings.open(); await tick();
  const ownerA = [...h.owners][0];
  await h.window.stonemarkSettings.close();
  h.setWorkspace('ws-b');
  const openB = h.window.stonemarkSettings.open(); await tick(); await tick(); await tick();
  const ownerB = [...h.owners][0];
  releaseA({ workspaceId: 'ws-a', version: 1, settings: { defaultEntryPageId: 'page-a', network: { allowedOrigins: [] } } });
  await openA; await openB; await tick();
  assert.notEqual(ownerA, ownerB);
  assert.deepEqual([...h.owners], [ownerB]);
  assert.equal(h.nodes.get('settings-entry')!.value, 'page-b');
});

test('切到其他工作区后不发起错误保存，且拒绝其他workspace的保存回包', async () => {
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick();
  h.setWorkspace('ws-b');
  await h.nodes.get('settings-save')!.fire('click');
  assert.equal(h.calls.length, 0);
  assert.equal(h.nodes.get('settings-panel')!.open, false);

  const mismatch = make({ saveWorkspaceSettings: async () => ({ workspaceId: 'ws-other', version: 90, settings: {} }) });
  await mismatch.window.stonemarkSettings.open(); await tick(); await tick();
  mismatch.nodes.get('settings-entry')!.value = 'typed-value';
  await mismatch.nodes.get('settings-save')!.fire('click'); await tick();
  assert.equal(mismatch.nodes.get('settings-entry')!.value, 'typed-value');
  assert.match(mismatch.nodes.get('settings-status')!.textContent, /所属工作区不匹配/u);
});

test('工作区切换事件立即关闭旧表单并归还画布owner', async () => {
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick();
  assert.equal(h.owners.size, 1);
  h.window.stonemarkSettings.workspaceChanged('ws-b'); await tick();
  assert.equal(h.nodes.get('settings-panel')!.open, false);
  assert.equal(h.owners.size, 0);
});

test('close事件排队到重开之后时不能归还新dialog的owner', async () => {
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick();
  const dialog = h.nodes.get('settings-panel')!;
  dialog.close = () => { dialog.open = false; setTimeout(() => { void dialog.fire('close'); }, 0); };
  const closing = h.window.stonemarkSettings.close();
  await h.window.stonemarkSettings.open(); await tick(); await tick();
  const newOwner = [...h.owners][0];
  await closing;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(dialog.open, true);
  assert.deepEqual([...h.owners], [newOwner]);
});

test('A工作区的待提交请求携带A归属，切换后迟到回包不应用到当前界面', async () => {
  let release!: (value: any) => void;
  const deferred = new Promise((resolve) => { release = resolve; });
  const h = make({ saveWorkspaceSettings: async (_input: any, expectedWorkspaceId: string) => { h.calls.push({ expectedWorkspaceId }); return deferred; } });
  await h.window.stonemarkSettings.open(); await tick(); await tick();
  h.nodes.get('settings-entry')!.value = 'typed-A';
  await h.nodes.get('settings-save')!.fire('click'); await tick();
  assert.equal(h.calls[0].expectedWorkspaceId, 'ws-a');
  h.setWorkspace('ws-b'); h.window.stonemarkSettings.workspaceChanged('ws-b');
  release({ workspaceId: 'ws-a', version: 44, settings: { defaultEntryPageId: 'late-A' } });
  await tick(); await tick();
  assert.equal(h.nodes.get('settings-panel')!.open, false);
  assert.notEqual(h.nodes.get('settings-entry')!.value, 'late-A');
});

test('打开关闭与 showModal 异常均回收唯一画布 owner', async () => {
  const h = make(); await h.window.stonemarkSettings.open(); await tick(); await tick(); await tick(); await tick(); await tick();
  assert.equal(h.owners.size, 1);
  await h.window.stonemarkSettings.close();
  assert.equal(h.owners.size, 0);
  h.nodes.get('settings-panel')!.showModal = () => { throw new Error('模拟失败'); };
  await h.window.stonemarkSettings.open();
  assert.equal(h.owners.size, 0);
  h.nodes.get('settings-panel')!.showModal = () => { h.nodes.get('settings-panel')!.open = true; };
  h.window.stonemarkReviewCanvas.suspend = async (owner: unknown) => { h.owners.add(owner); throw new Error('暂停失败'); };
  await h.window.stonemarkSettings.open();
  assert.equal(h.owners.size, 0);
});



test('普通初次预览解析工作区设置默认值并保持工作区与修订代次', async () => {
  const renderer = readFileSync('src/desktop/renderer.js', 'utf8');
  const match = renderer.match(/async function maybeOpenInitialPreview\(revisionId, scenarioId\) \{[\s\S]*?\n\}/u);
  assert.ok(match, '找到初次预览控制器');
  const calls: any[] = [];
  const revision = new Element('revision'); revision.value = 'R9';
  const scenario = new Element('scenario');
  const nodes = new Map([['#revision', revision], ['#scenario', scenario]]);
  const context: any = {
    activeWorkspaceKey: 'ws-a', activeWorkspaceId: 'ws-a', workspaceGeneration: 4, context: { kind: 'workspace' },
    initialOpenedKey: null, initialOpenSuppressedKey: null, initialOpenInFlightKey: null, initialOpenRetryAfter: 0,
    previewState: null, explicitScenarioChoiceByRevision: new Set(), previewSelectionGeneration: 0,
    desktop: { resolvePreviewDefaults: async (input: any) => { calls.push(['defaults', input]); return { workspaceId: 'ws-a', revisionId: 'R9', entryPageId: 'settings-entry', scenarioId: 'settings-scene', viewport: { mode: 'mobile', width: 390, height: 844, zoom: 'fit' } }; }, openRevision: async (...args: any[]) => calls.push(['open', ...args]) },
    selectedRevision: () => revision.value, selectedScenario: () => scenario.value || null,
    updateCanvasBounds: () => {}, notice: () => {}, query: (selector: string) => nodes.get(selector),
  };
  context.query = (selector: string) => nodes.get(selector);
  runInNewContext(match[0], context);
  const fn = context.maybeOpenInitialPreview as any;
  await fn('R9', null);
  assert.equal(calls[0][0], 'defaults');
  assert.equal(calls[1][0], 'open');
  assert.deepEqual(calls[1].slice(1), ['ws-a', 'R9', 'settings-scene', false, 'settings-entry']);
  context.initialOpenedKey = null;
  context.explicitScenarioChoiceByRevision.add('R9');
  scenario.value = '';
  await fn('R9', null);
  assert.deepEqual(calls.at(-1).slice(1), ['ws-a', 'R9', null, false, 'settings-entry'], '明确的无场景选择不能被项目默认覆盖');
});

test('默认解析等待期间revision/scene选择变化会放弃旧结果并启动当前选择', async () => {
  const renderer = readFileSync('src/desktop/renderer.js', 'utf8');
  const match = renderer.match(/async function maybeOpenInitialPreview\(revisionId, scenarioId\) \{[\s\S]*?\n\}/u);
  assert.ok(match);
  let release!: (value: any) => void;
  const deferred = new Promise((resolve) => { release = resolve; });
  const calls: any[] = [];
  const revision = new Element('revision'); revision.value = 'R1';
  const scenario = new Element('scenario'); scenario.value = '';
  const context: any = {
    activeWorkspaceKey: 'ws-a', activeWorkspaceId: 'ws-a', workspaceGeneration: 1, context: { kind: 'workspace' },
    initialOpenedKey: null, initialOpenSuppressedKey: null, initialOpenInFlightKey: null, initialOpenRetryAfter: 0, previewState: null,
    previewSelectionGeneration: 0, explicitScenarioChoiceByRevision: new Set(), query: (selector: string) => selector === '#revision' ? revision : scenario,
    selectedRevision: () => revision.value, selectedScenario: () => scenario.value || null,
    desktop: { resolvePreviewDefaults: async ({ revisionId }: any) => { calls.push(['defaults', revisionId]); if (revisionId === 'R1') return deferred; return { workspaceId: 'ws-a', revisionId: 'R2', entryPageId: 'entry-2', scenarioId: null }; }, openRevision: async (...args: any[]) => calls.push(['open', ...args]) },
    updateCanvasBounds: () => {}, notice: () => {}, Date, queueMicrotask,
  };
  runInNewContext(match[0], context);
  const fn = context.maybeOpenInitialPreview as any;
  const oldOpen = fn('R1', null);
  await tick();
  revision.value = 'R2'; context.previewSelectionGeneration++;
  release({ workspaceId: 'ws-a', revisionId: 'R1', entryPageId: 'entry-1', scenarioId: 'scene-1' });
  await oldOpen; await tick(); await tick();
  assert.deepEqual(calls.find((call) => call[0] === 'open')?.slice(1), ['ws-a', 'R2', null, false, 'entry-2']);
});

test('恢复通知过滤其他工作区、接受未登记pagePath，并以真实服务状态显示重试结果', async () => {
  const renderer = readFileSync('src/desktop/renderer.js', 'utf8');
  const match = renderer.match(/let recoveryGeneration = 0;[\s\S]*?query\('#recovery-dismiss'\)\.addEventListener\([^\n]+\);/u);
  assert.ok(match);
  const ids = ['recovery-title', 'recovery-reason', 'recovery-page', 'recovery-entry', 'recovery-retry', 'recovery-dismiss', 'recovery-notice'];
  const nodes = new Map(ids.map((id) => [id, new Element(id)]));
  let listener!: (payload: any) => void;
  const calls: any[] = [];
  const context: any = {
    activeWorkspaceId: 'ws-a', query: (selector: string) => nodes.get(selector.slice(1)),
    desktop: { onPreviewRecovery: (callback: Function) => { listener = callback as any; }, recoverPreview: async (mode: string) => { calls.push(['recover', mode]); return { workspaceId: 'ws-a', revisionId: 'R4', message: '已恢复' }; }, retry: async () => ({ workspaceId: 'ws-a', instanceId: 'svc-2', revisionId: 'R4' }), getServiceStatus: async () => ({ ready: true }) },
    requestPreviewAction: (action: Function) => action(),
  };
  runInNewContext(match[0], context);
  listener({ workspaceId: 'ws-other', available: true, pagePath: 'index.html' });
  assert.equal(nodes.get('recovery-notice')!.hidden, false);
  listener({ workspaceId: 'ws-a', revisionId: 'R4', available: true, pageId: null, pagePath: 'frozen.html' });
  assert.equal(nodes.get('recovery-notice')!.hidden, false);
  assert.equal(nodes.get('recovery-page')!.disabled, false);
  await nodes.get('recovery-page')!.fire('click');
  assert.equal(calls[0][1], 'page');
  await nodes.get('recovery-retry')!.fire('click');
  assert.match(nodes.get('recovery-reason')!.textContent, /已就绪/u);
  listener({ workspaceId: 'ws-a', available: false });
  assert.equal(nodes.get('recovery-notice')!.hidden, true);
});

test('视口请求在队列等待期间切工作区会丢弃旧请求并为新请求绑定workspace', async () => {
  const renderer = readFileSync('src/desktop/renderer.js', 'utf8');
  const match = renderer.match(/async function setViewport\(options\) \{[\s\S]*?\n\}/u);
  assert.ok(match);
  let releaseQueue!: () => void;
  const queueGate = new Promise<void>((resolve) => { releaseQueue = resolve; });
  const calls: any[] = [];
  const context: any = {
    desktop: { setPreviewViewport: async (...args: any[]) => { calls.push(args); return { mode: 'desktop', zoom: 100 }; }, onPreviewViewport: () => {}, previewViewport: () => {} },
    workspaceGeneration: 1, activeWorkspaceKey: 'ws-a', activeWorkspaceId: 'ws-a', context: { kind: 'workspace' },
    viewportRequestGeneration: 0, viewportRequest: queueGate, viewportDraftMode: 'custom', viewportState: { mode: 'responsive' },
    renderViewport: (state: any) => { calls.push(['render', state]); }, showMessage: () => {}, showViewportError: () => {},
  };
  runInNewContext(match[0], context);
  const fn = context.setViewport as any;
  const oldRequest = fn({ mode: 'custom', width: 800, height: 600, zoom: 'fit' });
  context.workspaceGeneration++; context.activeWorkspaceKey = 'ws-b'; context.activeWorkspaceId = 'ws-b';
  context.viewportRequest = Promise.resolve();
  releaseQueue(); await oldRequest;
  assert.equal(calls.length, 0, '队列里的旧workspace请求不应发送或渲染');
  await fn({ mode: 'desktop', zoom: 100 });
  assert.equal(calls[0][1], 'ws-b', '新请求向main传入捕获的expectedWorkspaceId');
});



