import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

class FakeNode {
  nodeType = 1;
  tagName: string;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  value = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  dataset: Record<string, string>;

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
      set: (_t, prop: string, val: string) => {
        this.attrs.set(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(val));
        return true;
      },
      deleteProperty: (_t, prop: string) => {
        this.attrs.delete(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });
  }

  get parentElement(): FakeNode | null { return this.parentNode; }
  get children(): FakeNode[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean { return true; }
  get className(): string { return this.attrs.get('class') || ''; }
  set className(val: string) { this.attrs.set('class', String(val || '')); }

  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      add: (...names: string[]) => {
        const s = getSet();
        for (const n of names) if (n) s.add(n);
        this.className = [...s].join(' ');
      },
      remove: (...names: string[]) => {
        const s = getSet();
        for (const n of names) s.delete(n);
        this.className = [...s].join(' ');
      },
      contains: (name: string) => getSet().has(name),
      toggle: (name: string, force?: boolean) => {
        const s = getSet();
        const next = force === undefined ? !s.has(name) : Boolean(force);
        if (next) s.add(name);
        else s.delete(name);
        this.className = [...s].join(' ');
        return next;
      },
    };
  }

  get textContent(): string {
    if (this.nodeType === 3) return this._text;
    if (!this.childNodes.length) return this._text;
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = String(val ?? '');
    if (this.nodeType !== 3) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
    }
  }

  setAttribute(name: string, val: string) { this.attrs.set(name, String(val)); }
  getAttribute(name: string): string | null { return this.attrs.has(name) ? this.attrs.get(name)! : null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }

  append(...items: Array<FakeNode | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      const node = typeof item === 'string'
        ? (() => { const t = new FakeNode('#text', 3); t._text = item; return t; })()
        : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...items: Array<FakeNode | string | null | undefined>) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this._text = '';
    this.append(...items);
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.childNodes.some((c) => c.contains(target));
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), fn]);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev: Record<string, any>) {
    const event: Record<string, any> = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { left: 10, top: 186, right: 194, bottom: 218, width: 184, height: 32 };
  }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    let rest = selector.trim();
    if (!rest) return false;
    while (rest.length) {
      const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
      if (tag) {
        if (this.tagName !== tag[0].toUpperCase()) return false;
        rest = rest.slice(tag[0].length);
        continue;
      }
      const cls = /^\.([a-z0-9_-]+)/i.exec(rest);
      if (cls) {
        if (!this.classList.contains(cls[1])) return false;
        rest = rest.slice(cls[0].length);
        continue;
      }
      const attr = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
      if (attr) {
        const [, k, v] = attr;
        const actual = this.getAttribute(k);
        if (v === undefined ? actual === null : actual !== v) return false;
        rest = rest.slice(attr[0].length);
        continue;
      }
      return false;
    }
    return true;
  }

  querySelectorAll(selector: string): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createEnv(initialHash = '#/') {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new FakeNode('html');
  const body = new FakeNode('body');
  const store = new Map<string, string>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/shell.html', search: '', hash: initialHash };
  const historyCalls: string[] = [];

  const doc: any = {
    documentElement: docEl,
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => { const t = new FakeNode('#text', 3); t._text = String(text ?? ''); return t; },
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, [...(docListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, (docListeners.get(t) || []).filter((f) => f !== fn)),
  };

  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    document: doc,
    location: locationObj,
    localStorage,
    history: {
      length: 2,
      pushState(_s: unknown, _t: string, url: string) {
        const idx = url.indexOf('#');
        locationObj.hash = idx >= 0 ? url.slice(idx) : '';
        historyCalls.push(locationObj.hash);
      },
      replaceState(_s: unknown, _t: string, url: string) {
        const idx = url.indexOf('#');
        locationObj.hash = idx >= 0 ? url.slice(idx) : '';
        historyCalls.push(locationObj.hash);
      },
      back() {},
    },
    addEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, [...(winListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: any) => {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: FakeNode,
    HTMLElement: FakeNode,
    Element: FakeNode,
    localStorage,
    location: locationObj,
    history: win.history,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
  });

  return {
    win,
    doc,
    body,
    store,
    locationObj,
    historyCalls,
    restore: () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

const tick = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('P0 项目页读取失败：「重新加载」真正触发重连并重新 reload，「查看服务诊断」跳转诊断页', async () => {
  const env = createEnv('#/projects');
  try {
    let listAttempts = 0;
    let retryCalls = 0;
    env.win.stonemarkDesktop = {
      retry: async () => { retryCalls += 1; return { ok: true }; },
      listProjects: async () => {
        listAttempts += 1;
        if (listAttempts === 1) throw new Error('TIMEOUT: 连接工作区服务超时');
        return [{ workspaceId: 'ws-alpha', name: '电商结算原型', state: 'available', lastOpenedAt: new Date().toISOString() }];
      },
      listArchivedProjects: async () => [],
      projectIndex: async () => ({ project: { modules: [{ id: 'm1' }] }, pages: [{ pageId: 'p1' }] }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: null }) };

    const { mountProjectsList } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href) as {
      mountProjectsList: (root: FakeNode, params: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>;
    };
    const root = new FakeNode('section');
    env.body.append(root);
    await mountProjectsList(root, {}, { isCurrent: () => true, search: new URLSearchParams() });
    await tick();

    assert.ok(root.querySelector('[data-projects-load-error]'), '首次失败应展示项目列表读取失败卡片');
    const retryBtn = root.querySelector('[data-projects-retry]')!;
    const diagBtn = root.querySelector('[data-projects-diagnostics]')!;
    assert.ok(retryBtn && diagBtn, '失败态应提供「重新加载」和「查看服务诊断」按钮');

    // 点击「重新加载」：应触发 retry() + 第 2 次 listProjects() 并恢复列表
    retryBtn.click();
    await tick(8);
    assert.equal(retryCalls, 1, '点击重新加载应先尝试重连工作区服务');
    assert.equal(listAttempts, 2, '点击重新加载应真正重新执行 reload 而不是调用失效的 navigate');
    assert.equal(root.querySelector('[data-projects-load-error]'), null, '恢复成功后应清除错误卡片');
    assert.match(root.textContent, /电商结算原型/u);

    // 验证「查看服务诊断」按钮在失败态跳转 /settings?tab=diagnostics
    listAttempts = 0;
    await mountProjectsList(root, {}, { isCurrent: () => true, search: new URLSearchParams() });
    await tick();
    root.querySelector('[data-projects-diagnostics]')!.click();
    assert.equal(env.locationObj.hash, '#/settings?tab=diagnostics');
  } finally {
    env.restore();
  }
});

test('P0 首页渐进加载不被慢 getGlobalOverview 阻塞，且服务异常/serviceError 绝不伪装成 0 项目空态', async () => {
  const env = createEnv('#/');
  try {
    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href) as {
      mountHome: (root: FakeNode, params: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>;
    };
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as {
      setLocale: (loc: string, opts?: Record<string, unknown>) => void;
    };
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    // 1) 渐进加载：getGlobalOverview 尚未返回时，listProjects 先回来即立刻渲染项目卡片，不卡骨架屏
    let resolveOverview!: (val: unknown) => void;
    const overviewPending = new Promise((resolve) => { resolveOverview = resolve; });
    env.win.stonemarkDesktop = {
      listProjects: async () => [
        { workspaceId: 'ws-fast', name: '快通道本地项目', lastOpenedAt: new Date().toISOString() },
      ],
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
      getGlobalOverview: () => overviewPending,
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const root = new FakeNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const ctx = { isCurrent: () => true, signal: { aborted: false }, cleanup: (fn: () => void) => cleanups.push(fn) };

    const mountPromise = homeMod.mountHome(root, {}, ctx);
    await tick(6);
    assert.equal(root.querySelector('.c-home-loading'), null, 'listProjects 返回后应立即退出骨架屏');
    assert.match(root.textContent, /快通道本地项目/u, '慢 getGlobalOverview 未完成前应已先展示项目列表');

    resolveOverview({
      generatedAt: new Date().toISOString(),
      summary: { projectsTotal: 1, projectsActive7d: 1, issuesTotal: 2, draftOrReturned: 0, aiProcessing: 0, readyForReview: 2, passed: 0, flowsTotal: 0, flowsPass: 0, flowsFail: 0, flowsUnrun: 0 },
      priorities: [],
      projects: [{ workspaceId: 'ws-fast', name: '快通道本地项目', review: 2, total: 2, lastOpenedAt: new Date().toISOString() }],
      trend14d: [],
      heatmap28d: [],
      closeHistogram: [],
      reviewQueue: [],
    });
    await mountPromise;
    await tick();
    assert.match(root.textContent, /待你人工验收（2）/u, '聚合接口返回后应无缝更新统计数据');
    for (const fn of cleanups.splice(0)) fn();

    // 2) 服务异常（d15:global-overview 返回 serviceError + listProjects 抛错）：绝不伪装成 0 项目空态，点击重连可恢复
    let failedPhase = true;
    let retryCount = 0;
    env.win.stonemarkDesktop = {
      retry: async () => { retryCount += 1; failedPhase = false; return { ok: true }; },
      listProjects: async () => {
        if (failedPhase) throw new Error('TIMEOUT: 连接工作区服务超时');
        return [{ workspaceId: 'ws-back', name: '重连恢复项目', lastOpenedAt: new Date().toISOString() }];
      },
      getServiceStatus: async () => ({ ready: !failedPhase, platform: 'darwin' }),
      getGlobalOverview: async () => (failedPhase
        ? { summary: { projectsTotal: 0 }, projects: [], serviceError: '工作区服务响应超时' }
        : {
          summary: { projectsTotal: 1, projectsActive7d: 1, issuesTotal: 0, draftOrReturned: 0, aiProcessing: 0, readyForReview: 0, passed: 0, flowsTotal: 0, flowsPass: 0, flowsFail: 0, flowsUnrun: 0 },
          priorities: [],
          projects: [{ workspaceId: 'ws-back', name: '重连恢复项目', lastOpenedAt: new Date().toISOString() }],
          trend14d: [],
          heatmap28d: [],
          closeHistogram: [],
          reviewQueue: [],
        }),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();
    assert.equal(root.querySelector('[data-home-empty="no-projects"]'), null, '服务异常时绝不得伪装成 0 项目引导页');
    const errCard = root.querySelector('[data-home-error="service-unavailable"]');
    assert.ok(errCard, '服务异常时应展示明确的错误卡片');
    assert.ok(root.querySelector('[data-home-diagnostics]'), '错误卡片应提供查看服务诊断入口');

    // 点击「重新连接并加载」恢复
    root.querySelector('[data-home-retry-connect]')!.click();
    await tick(10);
    assert.equal(retryCount, 1, '点击重新连接并加载应触发 retry');
    assert.equal(root.querySelector('[data-home-error="service-unavailable"]'), null, '重连成功后应清除错误卡片');
    assert.match(root.textContent, /重连恢复项目/u);

    for (const fn of cleanups.splice(0)) fn();
  } finally {
    env.restore();
  }
});

test('P0 对比验收路由注册与参数全兼容：/issues/:id/compare 及 reviewId/review 均可正确打开对比页', async () => {
  const appSrc = readFileSync('src/desktop/ui/app.js', 'utf8');
  assert.match(appSrc, /\{\s*title:\s*'验收对比',\s*path:\s*'\/issues\/:id\/compare',\s*key:\s*'compare',\s*nav:\s*'board'\s*\}/u);
  assert.match(appSrc, /if\s*\(page\.key === 'compare'\)\s*return mountCompare\(section,\s*page\.params \|\| \{\},\s*ctx\);/u);

  const env = createEnv('#/compare?reviewId=rev-99');
  try {
    const requestedReviews: string[] = [];
    env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: 'ws-1', index: { pages: [] } }) };
    env.win.stonemarkDesktop = {
      getReviewVerification: async (reviewId: string) => {
        requestedReviews.push(reviewId);
        return {
          workspaceId: 'ws-1',
          reviewId,
          item: { reviewId, status: 'readyForReview', reviewRevisionId: 'R2' },
          sourceDraft: { fields: { expected: '按钮居中' }, evidence: { path: 'index.html', revisionId: 'R1' } },
          reviewRevisionId: 'R2',
          evidenceRevisionId: 'R1',
        };
      },
      getFeedbackEvidence: async () => 'data:image/png;base64,AAA',
      captureComparison: async () => ({ revisionId: 'R2', imageDataUrl: 'data:image/png;base64,BBB' }),
      revisionHistory: async () => ({ revisions: [{ revisionId: 'R2' }], nextOffset: null }),
      revisionChanges: async () => ({ changes: [], nextOffset: null }),
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    };

    const { mountCompare } = await import(pathToFileURL(path.resolve('src/desktop/views/compare.js')).href) as {
      mountCompare: (root: FakeNode, params: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>;
    };
    const root = new FakeNode('section');
    env.body.append(root);
    await mountCompare(root, {}, { isCurrent: () => true, search: new URLSearchParams('reviewId=rev-99'), signal: { aborted: false }, cleanup: () => {} });
    await tick(8);
    assert.deepEqual(requestedReviews, ['rev-99'], 'compare.js 应兼容 ?reviewId= 查询参数');
  } finally {
    env.restore();
  }
});

test('P0/P2 项目管理跨项目上下文修复：打开画布前自动切项目，默认值区提供一键激活编辑', async () => {
  const env = createEnv('#/projects/manage?workspace=ws-b');
  try {
    let activeWorkspaceId = 'ws-a';
    const openedIds: string[] = [];
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ workspaceId: activeWorkspaceId, context: { kind: 'workspace', workspaceId: activeWorkspaceId } }),
      adoptWorkspace: async (opened: { workspaceId: string }) => { activeWorkspaceId = opened.workspaceId; },
    };
    env.win.stonemarkDesktop = {
      listProjects: async () => [
        { workspaceId: 'ws-a', name: '项目 A' },
        { workspaceId: 'ws-b', name: '项目 B' },
      ],
      projectIndex: async (id: string) => ({
        project: { name: id === 'ws-b' ? '项目 B' : '项目 A', modules: [], scenarios: [] },
        pages: [],
        candidates: [],
        scenarios: [],
      }),
      openRegistered: async (id: string) => {
        openedIds.push(id);
        return { workspaceId: id, context: { kind: 'workspace', workspaceId: id } };
      },
      getWorkspaceSettings: async () => ({ settings: { network: { allowedOrigins: [] }, viewport: { mode: 'responsive', zoom: 'fit' } }, version: 1 }),
    };

    const { mountProjectsManage } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-manage.js')).href) as {
      mountProjectsManage: (root: FakeNode, params: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>;
    };
    const root = new FakeNode('section');
    env.body.append(root);
    await mountProjectsManage(root, {}, { isCurrent: () => true, search: new URLSearchParams('workspace=ws-b') });
    await tick(6);

    // 非当前激活项目时应出现「设为当前项目并编辑」按钮
    const activateBtn = root.querySelector('[data-manage-activate-workspace="ws-b"]');
    assert.ok(activateBtn, '查看非当前项目时应提供一键「设为当前项目并编辑」按钮');

    // 点击「在画布打开」应先切换激活项目为 ws-b 再进入 /workbench
    root.querySelector('[data-manage-open-workbench]')!.click();
    await tick(6);
    assert.deepEqual(openedIds, ['ws-b'], '点击在画布打开应先切换到目标项目 ws-b');
    assert.equal(activeWorkspaceId, 'ws-b');
    assert.equal(env.locationObj.hash, '#/workbench');
  } finally {
    env.restore();
  }
});

test('P1 全局聚合视图（问题看板/流程/交付）全量展示、按项目筛选与跨项目逐级下钻，且项目页快捷下钻与 ⌘K 切换可用', async () => {
  const env = createEnv('#/');
  try {
    let activeWorkspaceId: string | null = 'ws-a';
    const openedWorkspaces: string[] = [];
    const sampleProjects = [
      { workspaceId: 'ws-a', projectId: 'p-a', projectName: '订单中心', name: '订单中心', projectPath: '/tmp/a', directory: '/tmp/a', state: 'available', lastOpenedAt: '2026-12-22T07:00:00.000Z' },
      { workspaceId: 'ws-b', projectId: 'p-b', projectName: '运营后台', name: '运营后台', projectPath: '/tmp/b', directory: '/tmp/b', state: 'available', lastOpenedAt: '2026-12-22T06:00:00.000Z' },
    ];
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: activeWorkspaceId,
        context: activeWorkspaceId ? { kind: 'workspace', workspaceId: activeWorkspaceId } : { kind: 'empty' },
        index: { project: { name: activeWorkspaceId === 'ws-b' ? '运营后台' : '订单中心', entryPageId: 'p1' }, pages: [{ pageId: 'p1', path: 'index.html', name: '首页', status: 'present' }] },
        history: { revisions: [{ revisionId: 'R1' }] },
      }),
      adoptWorkspace: async (opened: { workspaceId: string }) => { activeWorkspaceId = opened.workspaceId; },
    };
    env.win.stonemarkDesktop = {
      openRegistered: async (wid: string) => {
        openedWorkspaces.push(wid);
        return { workspaceId: wid, context: { kind: 'workspace', workspaceId: wid } };
      },
      listProjects: async () => sampleProjects,
      listArchivedProjects: async () => [],
      projectIndex: async () => ({ project: { modules: [{ id: 'm1' }] }, pages: [{ pageId: 'p1' }] }),
      listGlobalIssues: async () => ({
        projects: sampleProjects,
        items: [
          {
            reviewId: 'rev-a1',
            workspaceId: 'ws-a',
            projectName: '订单中心',
            status: 'draft',
            updatedAt: '2026-12-22T07:10:00.000Z',
            draft: { version: 1, createdAt: '2026-12-22T07:00:00.000Z', fields: { expected: '订单列表对齐', severity: 'normal' }, evidence: { path: 'orders.html' } },
          },
          {
            reviewId: 'rev-b1',
            workspaceId: 'ws-b',
            projectName: '运营后台',
            status: 'readyForReview',
            batchId: 'b-2',
            reviewRevisionId: 'R2',
            updatedAt: '2026-12-22T07:20:00.000Z',
            draft: { version: 1, createdAt: '2026-12-22T06:30:00.000Z', fields: { expected: '商品卡片边距修复', severity: 'high' }, evidence: { path: 'goods.html' } },
          },
        ],
      }),
      listGlobalFlows: async () => ({
        projects: sampleProjects,
        flows: [
          { flowId: 'f-a', workspaceId: 'ws-a', projectName: '订单中心', name: '下单流程', status: 'saved', reconstructible: true, steps: [{ kind: 'click', pageId: 'p1', stepId: 's1', offsetMs: 0 }], updatedAt: '2026-12-22T07:00:00.000Z' },
          { flowId: 'f-b', workspaceId: 'ws-b', projectName: '运营后台', name: '上架流程', status: 'saved', reconstructible: true, steps: [{ kind: 'click', pageId: 'p1', stepId: 's2', offsetMs: 0 }], updatedAt: '2026-12-22T07:15:00.000Z' },
        ],
        runs: [],
      }),
      listGlobalDeliveries: async () => ({
        projects: sampleProjects,
        items: [
          { workspaceId: 'ws-a', projectId: 'p-a', projectName: '订单中心', state: 'available', pageCount: 4, latestRevisionId: 'R2', revisionCount: 2, baselineRevisionId: 'R1', issues: { total: 5, draft: 1, ai: 0, readyForReview: 1, passed: 3, open: 2 }, flowsTotal: 1, lastExport: null, activeShareCount: 1 },
          { workspaceId: 'ws-b', projectId: 'p-b', projectName: '运营后台', state: 'available', pageCount: 3, latestRevisionId: 'R1', revisionCount: 1, baselineRevisionId: null, issues: { total: 2, draft: 0, ai: 0, readyForReview: 1, passed: 1, open: 1 }, flowsTotal: 1, lastExport: null, activeShareCount: 0 },
        ],
      }),
      revisionHistory: async () => ({ revisions: [{ revisionId: 'R1' }], latestRevisionId: 'R1' }),
    };

    const root = new FakeNode('section');
    env.body.append(root);

    // 1) 问题看板：默认汇总全部活跃项目问题，标注项目标签，跨项目对比验收自动切项目再跳转
    const { mountBoard } = await import(pathToFileURL(path.resolve('src/desktop/views/board.js')).href) as any;
    await mountBoard(root, {}, { isCurrent: () => true, search: new URLSearchParams(), signal: { aborted: false }, cleanup: () => {} });
    await tick(6);
    assert.ok(root.querySelector('[data-board-project-filter]'), '问题看板应渲染项目筛选器');
    assert.equal(root.querySelectorAll('.c-icard').length, 2, '默认应展示跨全部活跃项目的 2 条问题');
    assert.match(root.textContent, /订单中心/u);
    assert.match(root.textContent, /运营后台/u);

    // 点击属于 ws-b 的待验收问题对比按钮：应先 openRegistered('ws-b') 再跳转对比页
    root.querySelector('[data-card-compare="rev-b1"]')!.click();
    await tick(6);
    assert.deepEqual(openedWorkspaces, ['ws-b'], '跨项目下钻对比验收前应自动激活所属项目 ws-b');
    assert.equal(activeWorkspaceId, 'ws-b');
    assert.equal(env.locationObj.hash, '#/issues/rev-b1/compare?batch=b-2');

    // 2) 流程：支持 URL ?workspace=ws-a 预选筛选，点击打开工作台自动切回 ws-a
    const { mountFlows } = await import(pathToFileURL(path.resolve('src/desktop/views/flows.js')).href) as any;
    await mountFlows(root, {}, { isCurrent: () => true, search: new URLSearchParams('workspace=ws-a'), signal: { aborted: false }, cleanup: () => {} });
    await tick(6);
    assert.equal(root.querySelectorAll('.c-flow-item').length, 1, '带 ?workspace=ws-a 应仅筛选展示订单中心流程');
    assert.match(root.textContent, /下单流程/u);
    root.querySelector('[data-flow-open-workbench="ws-a"]')!.click();
    await tick(6);
    assert.equal(activeWorkspaceId, 'ws-a', '点击流程页打开工作台应自动切换至 ws-a');
    assert.equal(env.locationObj.hash, '#/workbench');

    // 3) 交付：默认全部项目总览，点击具体项目「进入交付导出」自动切工作区进入单项目详细交付面板
    const { mountExport } = await import(pathToFileURL(path.resolve('src/desktop/views/export.js')).href) as any;
    await mountExport(root, {}, { isCurrent: () => true, search: new URLSearchParams(), signal: { aborted: false }, cleanup: () => {} });
    await tick(6);
    assert.ok(root.querySelector('[data-delivery-summary]'), '交付默认应展示全部项目交付汇总 KPI');
    assert.equal(root.querySelectorAll('[data-delivery-card]').length, 2, '交付总览应列出全部 2 个活跃项目');
    root.querySelector('[data-delivery-open-project="ws-b"]')!.click();
    await tick(6);
    assert.equal(activeWorkspaceId, 'ws-b', '进入单项目交付导出应自动激活项目 ws-b');
    assert.ok(root.querySelector('[data-delivery-back-all]'), '单项目详细交付面板应提供返回全部项目按钮');
    assert.match(root.textContent, /导出可运行原型/u);

    // 4) 项目页：卡片提供问题看板 / 流程 / 交付快捷下钻（带 ?workspace=<id>）
    const { mountProjectsList } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href) as any;
    await mountProjectsList(root, {}, { isCurrent: () => true, search: new URLSearchParams() });
    await tick(6);
    root.querySelector('[data-project-drill-board="ws-a"]')!.click();
    assert.equal(env.locationObj.hash, '#/board?workspace=ws-a');
    root.querySelector('[data-project-drill-flows="ws-a"]')!.click();
    assert.equal(env.locationObj.hash, '#/flows?workspace=ws-a');
    root.querySelector('[data-project-drill-delivery="ws-a"]')!.click();
    assert.equal(env.locationObj.hash, '#/delivery?workspace=ws-a');

    // 5) ⌘K 跨项目搜索支持直接切换选中的非当前项目
    const paletteMod = await import(pathToFileURL(path.resolve('src/desktop/ui/palette.js')).href) as {
      setSources: (sources: Record<string, unknown>) => void;
      setProjectSelectHandler: (fn: ((p: any) => void) | null) => void;
      openPalette: () => Promise<void>;
      closePalette: (opts?: Record<string, unknown>) => boolean;
    };
    const pickedProjects: string[] = [];
    paletteMod.setProjectSelectHandler((p) => { pickedProjects.push(p.workspaceId); });
    paletteMod.setSources({
      projects: [
        { workspaceId: 'ws-cur', name: '当前项目A', path: '/a', active: true },
        { workspaceId: 'ws-other', name: '目标项目B', path: '/b', active: false },
      ],
    });
    await paletteMod.openPalette();
    const otherItem = env.doc.querySelectorAll('.c-cmdk-item').find((el: FakeNode) => el.textContent.includes('目标项目B'));
    assert.ok(otherItem, '命令面板应列出全部已登记项目');
    otherItem!.click();
    assert.deepEqual(pickedProjects, ['ws-other'], '点击非当前项目应直接触发项目切换而不是仅跳转 /projects');
    paletteMod.setProjectSelectHandler(null);
  } finally {
    env.restore();
  }
});

test('P0 打开本地目录统一走 /import 且 renderer.js 在 product mode 跳过多余冷启动 listProjects', () => {
  const rendererSrc = readFileSync('src/desktop/renderer.js', 'utf8');
  assert.match(rendererSrc, /if\s*\(location\.hash === '#legacy'\)\s*void refreshRecentProjects\(\);/u);
  assert.match(rendererSrc, /new CustomEvent\('stonemark:workspace-opened'/u);

  for (const file of [
    'src/desktop/views/projects-list.js',
    'src/desktop/views/home.js',
    'src/desktop/views/workbench.js',
    'src/desktop/views/board.js',
    'src/desktop/views/flows.js',
    'src/desktop/views/export.js',
    'src/desktop/views/handoff.js',
    'src/desktop/views/recording.js',
    'src/desktop/views/states.js',
    'src/desktop/views/projects-manage.js',
  ]) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /stonemarkViewBridge\?\.openProject|stonemarkViewBridge\.openProject/u, `${file} 不应再调用旧版 dialog openProject()`);
  }

  for (const file of [
    'src/desktop/views/projects-list.js',
    'src/desktop/views/projects-manage.js',
  ]) {
    const src = readFileSync(file, 'utf8');
    assert.match(src, /navigate\('\/import'\)/u, `${file} 应统一走新版 /import 流程`);
  }
  const homeSrc = readFileSync('src/desktop/views/home.js', 'utf8');
  assert.doesNotMatch(homeSrc, /c-home-empty-banner|renderZeroProjects|homeOpenProject|homeDemoLaunch|homeEmptyOpen/u, 'home.js 应保持纯净看板，不再保留引导横幅与打开本地目录/体验示例项目按钮');
});

test('全站空态轻量化改造：彻底移除叠石大白卡，保留真实页面骨架与极简安静空态', async () => {
  // 源码级守卫：5 类业务页面均不再引入 brandMarkSvg 或旧叠石大白卡
  for (const file of [
    'src/desktop/views/projects-list.js',
    'src/desktop/views/board.js',
    'src/desktop/views/flows.js',
    'src/desktop/views/export.js',
    'src/desktop/views/workbench.js',
    'src/desktop/views/handoff.js',
    'src/desktop/views/recording.js',
    'src/desktop/views/states.js',
  ]) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /brandMarkSvg|c-empty-guide-card|c-workspace-empty-card|buildNoWorkspaceGuide/u, `${file} 不应残留旧叠石大白卡`);
  }
  // 保留首页 fatalError 异常态与侧栏 brandMarkSvg
  assert.match(readFileSync('src/desktop/views/home.js', 'utf8'), /brandMarkSvg/u, 'home.js 应保留服务异常态叠石标识');
  assert.match(readFileSync('src/desktop/ui/components.js', 'utf8'), /export function brandMarkSvg/u, 'components.js 应保留侧栏 brandMarkSvg');

  const env = createEnv('#/projects');
  try {
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'empty' }, workspaceId: null }),
      subscribe: () => () => {},
      adoptWorkspace: async () => {},
      bindCanvas: async () => {},
      flushCanvasBounds: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      listProjects: async () => [],
      listArchivedProjects: async () => [],
      getGlobalOverview: async () => ({ summary: { projectsTotal: 0 }, projects: [] }),
      listGlobalIssues: async () => ({ projects: [], items: [] }),
      listGlobalFlows: async () => ({ projects: [], flows: [], runs: [] }),
      listGlobalDeliveries: async () => ({ projects: [], items: [] }),
      previewViewport: async () => ({ mode: 'responsive', displayScale: 1 }),
      setProductSurface: async () => {},
      recordingState: async () => ({ status: 'idle', flow: null, elapsedMs: 0 }),
    };

    const root = new FakeNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const makeCtx = () => ({ isCurrent: () => true, search: new URLSearchParams(), signal: { aborted: false }, cleanup: (fn: () => void) => cleanups.push(fn) });

    // 1. 「项目」页：顶栏保留「打开本地目录」，0 项目列表区无外框极简空态且不再保留「体验示例项目」
    const { mountProjectsList } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href) as any;
    await mountProjectsList(root, {}, makeCtx());
    await tick(6);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null, '项目页不应渲染叠石大白卡');
    assert.ok(root.querySelector('[data-projects-open-local]'), '项目页顶栏应保留「打开本地目录」主按钮');
    assert.equal(root.querySelector('[data-projects-launch-demo]'), null, '项目页不应再保留「体验示例项目」按钮');
    assert.ok(root.querySelector('[data-quiet-empty="projects"]'), '项目页 0 项目区应展示极简安静空态');
    assert.match(root.textContent, /暂无已关联的项目/u);
    assert.match(root.textContent, /点击右上角「打开本地目录」关联第一个 HTML 原型。/u);
    assert.doesNotMatch(root.textContent, /体验示例项目/u);

    // 2. 「问题看板」页：0 项目保留页头、项目筛选、视图切换和真实四列看板骨架 + 列表模式表头与空态行
    const { mountBoard } = await import(pathToFileURL(path.resolve('src/desktop/views/board.js')).href) as any;
    await mountBoard(root, {}, makeCtx());
    await tick(6);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null, '问题看板不应渲染叠石大白卡');
    assert.ok(root.querySelector('[data-board-project-filter]'), '0 项目时应保留项目筛选器');
    assert.equal(root.querySelector('[data-board-batch-toggle]'), null, '0 项目看板不应保留右上角批量选择开关按钮');
    const cols = root.querySelectorAll('.c-col');
    assert.equal(cols.length, 4, '0 项目时应保留真实四列看板骨架');
    assert.deepEqual(
      cols.map((c) => `${c.querySelector('.c-n')?.textContent}:${c.querySelector('.c-c')?.textContent}`),
      ['待提交:0', 'AI 处理中:0', '待验收:0', '已通过:0'],
    );
    const colChecks = root.querySelectorAll('[data-board-col-select]');
    assert.equal(colChecks.length, 4, '四列列头均应渲染按列全选勾选框');
    for (const check of colChecks) {
      assert.equal(check.disabled, true, '空列按列全选勾选框应禁用避免误操作');
      assert.equal(check.checked, false);
    }
    const slotEmpties = root.querySelectorAll('.c-board-slot-empty');
    assert.equal(slotEmpties.length, 4, '四列浅灰槽位均应渲染空态');
    for (const slot of slotEmpties) assert.equal(slot.textContent, '暂无记录');
    const issuesCss = readFileSync('src/desktop/styles/issues.css', 'utf8');
    assert.match(issuesCss, /\.c-ui \.c-issues \.c-board\{[^}]*align-items:stretch/u, '四列看板应拉伸等高对齐底边');
    assert.match(issuesCss, /\.c-ui \.c-issues \.c-board-slot-empty\{[^}]*border:0;border-radius:0;background:transparent;/u, '浅色模式空列不应再套内层边框或独立底色');
    assert.match(issuesCss, /\.c-ui\[data-theme="dark"\] \.c-issues \.c-board-slot-empty\{[^}]*border:0;border-radius:0;background:transparent;/u, '深色模式空列不应再套内层边框或独立底色');
    const viewSeg = root.querySelector('.c-viewseg');
    assert.ok(viewSeg, '应保留视图切换容器');
    const listToggleBtn = viewSeg!.querySelector('[data-board-view="list"]') || viewSeg!.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === '列表视图');
    assert.ok(listToggleBtn, '应保留列表视图切换按钮');
    listToggleBtn!.click();
    assert.ok(root.querySelector('.c-lista')?.querySelector('thead'), '列表模式应保留表头');
    assert.ok(root.querySelector('[data-board-list-empty]'), '列表模式应渲染安静空态行');
    for (const fn of cleanups.splice(0)) fn();

    // 3. 「流程」页：0 项目保留页头、项目筛选器和列表框架，极简空态带「前往项目列表 →」跳 /projects
    const { mountFlows } = await import(pathToFileURL(path.resolve('src/desktop/views/flows.js')).href) as any;
    await mountFlows(root, {}, makeCtx());
    await tick(6);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null, '流程页不应渲染叠石大白卡');
    assert.ok(root.querySelector('[data-flows-project-filter]'), '0 项目时流程页应保留项目筛选器');
    assert.ok(root.querySelector('[data-flows-empty-frame]'), '0 项目时流程页应保留列表框架');
    assert.ok(root.querySelector('[data-quiet-empty="flows"]'), '流程页应展示极简空态');
    assert.match(root.textContent, /暂无录制流程/u);
    const flowsLink = root.querySelector('[data-quiet-empty-link="projects"]');
    assert.ok(flowsLink, '流程页空态应提供「前往项目列表 →」轻量链接');
    env.locationObj.hash = '#/flows';
    flowsLink!.click();
    assert.equal(env.locationObj.hash, '#/projects');
    for (const fn of cleanups.splice(0)) fn();

    // 4. 「交付」页：0 项目保留页头、项目筛选、顶部 0 基线统计条与下方极简空态
    const { mountExport } = await import(pathToFileURL(path.resolve('src/desktop/views/export.js')).href) as any;
    await mountExport(root, {}, makeCtx());
    await tick(6);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null, '交付页不应渲染叠石大白卡');
    assert.ok(root.querySelector('[data-delivery-project-select]'), '0 项目时交付页应保留项目筛选');
    const summaryEl = root.querySelector('[data-delivery-summary]');
    assert.ok(summaryEl, '0 项目时交付页应保留顶部 0 基线全局交付统计条');
    assert.match(summaryEl!.textContent, /可交付项目0/u);
    assert.match(summaryEl!.textContent, /待验收问题0/u);
    assert.match(summaryEl!.textContent, /近期导出记录0/u);
    assert.ok(root.querySelector('[data-quiet-empty="export"]'), '交付页下方列表区应展示安静极简空态');
    assert.match(root.textContent, /暂无可交付的项目/u);
    const exportLink = root.querySelector('[data-quiet-empty-link="projects"]');
    assert.ok(exportLink, '交付页空态应提供「前往项目列表 →」轻量链接');
    env.locationObj.hash = '#/delivery';
    exportLink!.click();
    assert.equal(env.locationObj.hash, '#/projects');
    for (const fn of cleanups.splice(0)) fn();

    // 5. 单项目下钻页：handoff / recording / states 均无叠石大白卡且跳转 /projects
    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href) as any;
    await mountHandoff(root, {}, makeCtx());
    await tick(6);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null);
    assert.ok(root.querySelector('[data-quiet-empty="handoff"]'));
    assert.match(root.textContent, /尚未选择要打开的原型项目/u);
    env.locationObj.hash = '#/handoff';
    root.querySelector('[data-empty-go-projects]')!.click();
    assert.equal(env.locationObj.hash, '#/projects');
    for (const fn of cleanups.splice(0)) fn();

    const { mountRecording } = await import(pathToFileURL(path.resolve('src/desktop/views/recording.js')).href) as any;
    await mountRecording(root, {}, makeCtx());
    await tick(6);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null);
    assert.ok(root.querySelector('[data-quiet-empty="recording"]'));
    assert.match(root.textContent, /尚未选择要打开的原型项目/u);
    env.locationObj.hash = '#/workbench/record';
    root.querySelector('[data-empty-go-projects]')!.click();
    assert.equal(env.locationObj.hash, '#/projects');
    for (const fn of cleanups.splice(0)) fn();

    const { mountStates } = await import(pathToFileURL(path.resolve('src/desktop/views/states.js')).href) as any;
    mountStates(root);
    assert.equal(root.querySelector('.c-brand-mark-hero'), null, '状态页不应再渲染大叠石图标');
    const emptyStateCard = root.querySelector('[data-state-kind="empty"]');
    assert.ok(emptyStateCard, '状态页应保留 empty 状态卡');
    assert.ok(emptyStateCard!.querySelector('.c-quiet-empty-icon'), 'empty 状态卡应使用 40px 线性小图标');
    env.locationObj.hash = '#/states';
    emptyStateCard!.querySelector('button')!.click();
    assert.equal(env.locationObj.hash, '#/projects');
  } finally {
    env.restore();
  }
});
