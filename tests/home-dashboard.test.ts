import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

class MiniNode {
  nodeType = 1;
  tagName: string;
  children: MiniNode[] = [];
  parentElement: MiniNode | null = null;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  disabled = false;
  hidden = false;
  value = '';

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
  }

  get className(): string {
    return this.attrs.get('class') || '';
  }

  set className(value: string) {
    this.attrs.set('class', String(value || ''));
  }

  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      add: (...names: string[]) => {
        const s = getSet();
        for (const n of names) s.add(n);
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
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    this._text = String(value ?? '');
    if (this.nodeType !== 3) this.children = [];
  }

  setAttribute(name: string, value: string) {
    const val = String(value);
    this.attrs.set(name, val);
    if (name === 'value') this.value = val;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'value' && this.value) return this.value;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  append(...items: Array<MiniNode | string>) {
    for (const item of items) {
      if (!item) continue;
      if (typeof item === 'string') {
        const txt = new MiniNode('#text', 3);
        txt._text = item;
        txt.parentElement = this;
        this.children.push(txt);
      } else {
        item.parentElement = this;
        this.children.push(item);
      }
    }
  }

  replaceChildren(...items: Array<MiniNode | string>) {
    this.children = [];
    this._text = '';
    this.append(...items);
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((item) => item !== fn));
  }

  dispatchEvent(ev: { type: string; [k: string]: any }) {
    for (const fn of this.listeners.get(ev.type) || []) {
      fn({ target: this, currentTarget: this, preventDefault() {}, ...ev });
    }
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, attr, expected] = attrMatch;
      const actual = this.getAttribute(attr);
      return expected === undefined ? actual !== null : actual === expected;
    }
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
    if (selector.includes('[')) {
      const [prefix, rest] = selector.split('[');
      if (prefix && !this.matches(prefix)) return false;
      return this.matches(`[${rest}`);
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.children) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createDomEnv(initialStorage: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initialStorage));
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const docElement = new MiniNode('html');
  const body = new MiniNode('body');
  const locationObj = { pathname: '/', search: '', hash: '#/' };
  const historyCalls: string[] = [];
  const historyObj = {
    state: {},
    length: 1,
    pushState(_s: unknown, _t: string, url: string) {
      historyCalls.push(url);
      const hashIdx = url.indexOf('#');
      if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
    },
    replaceState(_s: unknown, _t: string, url: string) {
      historyCalls.push(url);
      const hashIdx = url.indexOf('#');
      if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
    },
    back() {},
  };

  const doc: any = {
    documentElement: docElement,
    body,
    createElement: (tag: string) => new MiniNode(tag),
    createElementNS: (_ns: string, tag: string) => new MiniNode(tag),
    createTextNode: (text: string) => {
      const n = new MiniNode('#text', 3);
      n._text = String(text ?? '');
      return n;
    },
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    location: locationObj,
    history: historyObj,
    document: doc,
    localStorage,
    addEventListener(type: string, fn: (ev: any) => void) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  return { win, doc, body, localStorage, store, locationObj, historyObj, historyCalls };
}

function makeSampleOverview() {
  const trend14d = Array.from({ length: 14 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, '0')}`,
    created: (i % 5) + 2,
    passed: (i % 4) + 1,
  }));
  const heatmap28d = Array.from({ length: 28 }, (_, i) => ({
    date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
    count: i < 20 ? (i % 4) : i === 22 ? 0 : (i % 6) + 2,
  }));
  // 保证最后 5 天（索引 23..27）均 > 0，索引 22 为 0 => 连续活跃 5 天
  return {
    generatedAt: '2026-12-14T08:30:00.000Z',
    summary: {
      projectsTotal: 3,
      projectsActive7d: 2,
      issuesTotal: 40,
      draftOrReturned: 8,
      aiProcessing: 6,
      readyForReview: 6,
      passed: 20,
      avgCloseMinutes: 24,
      medianCloseMinutes: 19,
      firstPassRate: 85,
      flowsTotal: 10,
      flowsPass: 8,
      flowsFail: 1,
      flowsUnrun: 1,
    },
    priorities: [
      { key: 'high', total: 10, open: 4 },
      { key: 'medium', total: 20, open: 10 },
      { key: 'low', total: 10, open: 6 },
    ],
    projects: [
      {
        workspaceId: 'ws-orders',
        name: '订单中心改版',
        directory: '/tmp/orders',
        lastOpenedAt: new Date(Date.now() - 12 * 60000).toISOString(),
        updatedAt: new Date(Date.now() - 10 * 60000).toISOString(),
        draft: 4,
        ai: 3,
        review: 4,
        passed: 12,
        total: 23,
        highOpen: 3,
        flowsPass: 5,
        flowsTotal: 6,
      },
      {
        workspaceId: 'ws-ops',
        name: '商品运营后台',
        directory: '/tmp/ops',
        lastOpenedAt: new Date(Date.now() - 3 * 3600000).toISOString(),
        updatedAt: new Date(Date.now() - 2 * 3600000).toISOString(),
        draft: 4,
        ai: 3,
        review: 2,
        passed: 8,
        total: 17,
        highOpen: 1,
        flowsPass: 3,
        flowsTotal: 4,
      },
    ],
    trend14d,
    heatmap28d,
    closeHistogram: [
      { bucket: '<10m', count: 5 },
      { bucket: '10-30m', count: 9 },
      { bucket: '30-60m', count: 4 },
      { bucket: '1-3h', count: 2 },
      { bucket: '>3h', count: 0 },
    ],
    reviewQueue: [
      {
        workspaceId: 'ws-orders',
        projectName: '订单中心改版',
        reviewId: 'rev-101',
        batchId: 'batch-9',
        title: '退款弹窗在窄屏下底部按钮被裁切',
        priority: 'high',
        updatedAt: new Date(Date.now() - 15 * 60000).toISOString(),
      },
      {
        workspaceId: 'ws-ops',
        projectName: '商品运营后台',
        reviewId: 'rev-202',
        batchId: null,
        title: '批量上架条深色模式文字对比度偏低',
        priority: 'medium',
        updatedAt: new Date(Date.now() - 45 * 60000).toISOString(),
      },
    ],
  };
}

function installGlobals(env: ReturnType<typeof createDomEnv>) {
  const prev = {
    window: (globalThis as any).window,
    document: (globalThis as any).document,
    localStorage: (globalThis as any).localStorage,
    location: (globalThis as any).location,
    history: (globalThis as any).history,
    Node: (globalThis as any).Node,
    CustomEvent: (globalThis as any).CustomEvent,
    requestAnimationFrame: (globalThis as any).requestAnimationFrame,
  };
  (globalThis as any).window = env.win;
  (globalThis as any).document = env.doc;
  (globalThis as any).localStorage = env.localStorage;
  (globalThis as any).location = env.locationObj;
  (globalThis as any).history = env.historyObj;
  (globalThis as any).Node = MiniNode;
  (globalThis as any).CustomEvent = class CustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, opts?: { detail?: unknown }) {
      this.type = type;
      this.detail = opts?.detail;
    }
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void) => { cb(); return 1; };
  return () => {
    Object.assign(globalThis, prev);
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('左侧导航将「首页」置于「项目」前且仅保留 5 个全局入口，`/` 路由绑定 nav: home，快捷键支持 g h', () => {
  const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
  const shortcutsSource = readFileSync('src/desktop/ui/shortcuts.js', 'utf8');

  assert.match(appSource, /\{\s*title:\s*'首页',\s*path:\s*'\/',\s*key:\s*'home',\s*nav:\s*'home'\s*\}/u);
  assert.match(appSource, /primaryNavKeys\s*=\s*\['home',\s*'projects',\s*'board',\s*'flows',\s*'delivery'\]/u);
  assert.match(appSource, /navLabels\s*=\s*\{\s*home:\s*'首页',\s*projects:\s*'项目'/u);
  assert.match(appSource, /home:\s*svgIcon\('home',\s*'c-nav-icon'\)/u);
  assert.match(appSource, /if\s*\(page\.key === 'home'\)\s*return mountHome\(section,\s*page\.params,\s*ctx\)/u);
  assert.match(shortcutsSource, /destinations\s*=\s*\{\s*h:\s*'\/'/u);
});

test('首页默认直接渲染全量数据统计看板（Hero/4-KPI/2x2图表/3列分析/待验收队列/快捷工作台），支持 7/14 天周期切换并持久化偏好', async () => {
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    const sample = makeSampleOverview();
    const openedWorkspaces: string[] = [];
    const adoptedWorkspaces: string[] = [];
    let currentWorkspaceId: string | null = 'ws-ops';

    env.win.stonemarkDesktop = {
      getGlobalOverview: async () => sample,
      listProjects: async () => sample.projects,
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
      openRegistered: async (workspaceId: string) => {
        openedWorkspaces.push(workspaceId);
        return { workspaceId, context: { kind: 'workspace', workspaceId } };
      },
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ workspaceId: currentWorkspaceId, index: { project: { name: '商品运营后台' } } }),
      adoptWorkspace: async (opened: { workspaceId: string }) => {
        adoptedWorkspaces.push(opened.workspaceId);
        currentWorkspaceId = opened.workspaceId;
      },
    };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const ctx = {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();

    // 默认直接展示完整数据统计看板与 14 天周期（不再折叠进次级 Tab）
    const page = root.querySelector('.c-home-page')!;
    assert.equal(page.getAttribute('data-home-view'), 'dashboard');
    assert.equal(page.getAttribute('data-home-range'), '14');
    assert.equal(root.querySelector('[data-home-view-switch]'), null, '首页不再把数据统计折叠进次级 Tab');
    assert.ok(root.querySelector('[data-home-panel="dashboard"]'), '应默认直接渲染数据统计看板');
    assert.ok(root.querySelector('[data-home-insights-hero]'), '应默认渲染 Hero 闭环率环形图横幅');
    assert.equal(root.querySelectorAll('.c-home-kpi-card').length, 4, '应默认展示 4 张 KPI 卡片');
    assert.ok(root.querySelector('[data-chart="status-donut"]'), '应渲染状态分布环形图');
    assert.ok(root.querySelector('[data-chart="trend"]'), '应渲染趋势图');
    assert.ok(root.querySelector('[data-chart="project-progress"]'), '应渲染项目进度对比');
    assert.ok(root.querySelector('[data-chart="flow-health"]'), '应渲染流程健康度与优先级');
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 14, '默认应渲染 14 天柱状条');
    assert.match(root.textContent, /50%/u, '20/40 应显示 50% 闭环率');
    assert.match(root.textContent, /AI 一次通过率 85%/u);
    assert.ok(root.querySelector('[data-chart="heatmap"]'), '应渲染 28 天热力图');
    assert.equal(root.querySelectorAll('[data-heat-date]').length, 28, '热力图应包含 28 天格子');
    assert.match(root.textContent, /连续活跃 5 天/u);
    assert.ok(root.querySelector('[data-chart="histogram"]'), '应渲染闭环耗时直方图');
    assert.equal(root.querySelectorAll('[data-bucket]').length, 5, '直方图应包含 5 个耗时桶');
    assert.match(root.textContent, /70% 在 30 分钟内闭环/u, '(5+9)/20 = 70%');
    assert.ok(root.querySelector('[data-home-review-queue]'), '应展示待你人工验收快捷下钻队列');
    assert.match(root.textContent, /待你人工验收（6）/u);
    assert.equal(root.querySelector('[data-home-quick-switch]'), null, '首页不再展示底部快捷进入工作台与服务状态条');

    // 点击项目进度条：应打开对应项目并进入工作台
    root.querySelector('[data-open-project="ws-orders"]')!.click();
    await tick();
    assert.deepEqual(openedWorkspaces, ['ws-orders']);
    assert.deepEqual(adoptedWorkspaces, ['ws-orders']);
    assert.equal(env.locationObj.hash, '#/workbench');

    // 点击待验收行动队列条目：应打开对应项目并进入对比验收页
    root.querySelector('[data-open-issue="rev-202"]')!.click();
    await tick();
    assert.deepEqual(openedWorkspaces, ['ws-orders', 'ws-ops']);
    assert.equal(env.locationObj.hash, '#/issues/rev-202/compare');

    // 切换近 7 天与近 30 天周期并验证持久化
    root.querySelector('[data-home-range-btn="30"]')!.click();
    assert.equal(env.store.get(homeMod.HOME_RANGE_STORAGE_KEY), '30');
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 30, '切到近 30 天后应渲染 30 根柱状条');
    assert.ok(root.querySelector('[data-home-range-btn="custom"]'), '应存在自定义日期范围按钮');

    root.querySelector('[data-home-range-btn="7"]')!.click();
    assert.equal(env.store.get(homeMod.HOME_RANGE_STORAGE_KEY), '7');
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 7, '切到近 7 天后应渲染 7 根柱状条');

    // 重新挂载，验证读取持久化周期偏好
    for (const fn of cleanups.splice(0)) fn();

    await homeMod.mountHome(root, {}, ctx);
    await tick();
    assert.equal(root.querySelector('.c-home-page')!.getAttribute('data-home-view'), 'dashboard');
    assert.equal(root.querySelector('.c-home-page')!.getAttribute('data-home-range'), '7');

    // 验证中英文实时切换
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    assert.match(root.textContent, /28-Day Review Activity Heatmap/u);
    assert.match(root.textContent, /5d streak/u);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    assert.match(root.textContent, /近 28 天评审活跃热力/u);

    for (const fn of cleanups.splice(0)) fn();

    // 静态样式与死代码守卫：app.css / quality.css 不再残留 .c-home-empty-banner*，home.js 不再残留 renderZeroProjects*
    const homeSource = readFileSync('src/desktop/views/home.js', 'utf8');
    const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
    const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');
    assert.doesNotMatch(homeSource, /c-home-empty-banner|renderZeroProjectsBanner|renderZeroProjectsGuide/u, 'home.js 不得残留引导横幅与死代码');
    assert.doesNotMatch(appCss, /\.c-home-empty-banner/u, 'app.css 不得残留 .c-home-empty-banner* 样式');
    assert.doesNotMatch(qualityCss, /\.c-home-empty-banner/u, 'quality.css 不得残留 .c-home-empty-banner* 暗色样式');
  } finally {
    restore();
  }
});

test('0 项目直接展示纯净 0 基线数据统计看板（无引导横幅、无打开本地目录按钮），有项目页头仅保留周期切换与继续评审', async () => {
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    // 场景 1：getGlobalOverview 尚未就绪且本机 0 项目
    env.win.stonemarkDesktop = {
      listProjects: async () => [],
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const ctx = {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();

    // 0 项目首页直接渲染纯净 0 基线数据统计看板：不再渲染引导横幅与「打开本地目录 / 体验示例项目」按钮
    assert.equal(root.querySelector('.c-home-empty-banner'), null, '0 项目首页不应再渲染 .c-home-empty-banner 引导横幅');
    assert.equal(root.querySelector('[data-home-empty="no-projects"]'), null, '0 项目首页不应再渲染 0 项目引导条');
    assert.equal(root.querySelector('[data-home-empty-open]'), null, '首页不应再渲染打开本地目录引导按钮');
    assert.equal(root.querySelector('[data-home-open-project]'), null, '首页页头不应再渲染打开本地目录按钮');
    assert.equal(root.querySelector('[data-home-demo-launch]'), null, '首页不应再渲染体验示例项目按钮');
    assert.equal(root.querySelector('.c-home-head-actions'), null, '0 项目首页页头右侧不应渲染操作按钮组');
    assert.doesNotMatch(root.textContent, /打开本地目录|体验示例项目/u, '首页文案不应再包含打开本地目录或体验示例项目按钮');
    assert.equal(root.querySelector('.c-kicker'), null, '首页页头不应再渲染 .c-kicker 眉标');
    assert.equal(root.querySelector('.c-home-head-minimal'), null, '0 项目首页应展示完整页头而非精简页头');
    assert.ok(root.querySelector('.c-home-head-controls'), '0 项目首页应展示周期切换控件');
    assert.ok(root.querySelector('[data-home-range-switch]'), '0 项目首页页头右侧应保留近 7/14 天周期切换');
    assert.equal(root.querySelector('[data-home-resume]'), null, '0 项目时应隐藏无意义的继续评审按钮');

    // 完整数据统计看板在 0 项目下全部渲染且指标为 0 / 0%
    assert.ok(root.querySelector('[data-home-panel="dashboard"]'), '0 项目时应默认直接渲染数据统计看板');
    assert.ok(root.querySelector('[data-home-insights-hero]'), '0 项目时应渲染 Hero 闭环率环形图横幅');
    const kpiSection = root.querySelector('[data-home-kpis]');
    assert.ok(kpiSection, '0 项目时应渲染 KPI 汇总区');
    assert.equal(root.querySelectorAll('.c-home-kpi-card').length, 4, '0 项目时应完整展示 4 张 KPI 卡片');
    assert.match(kpiSection!.textContent, /0%/u, '0 项目 KPI 闭环率应显示 0%');
    assert.ok(root.querySelector('[data-chart="status-donut"]')!.querySelector('svg'), '0 项目时应渲染状态分布环形图 SVG');
    assert.ok(root.querySelector('[data-chart="trend"]')!.querySelector('svg'), '0 项目时应渲染趋势图 SVG');
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 14, '0 项目默认应渲染 14 天趋势柱框架');
    assert.ok(root.querySelector('[data-chart="project-progress"]'), '0 项目时应渲染项目进度卡片');
    assert.ok(root.querySelector('[data-chart="flow-health"]'), '0 项目时应渲染流程健康度卡片');
    assert.equal(root.querySelectorAll('[data-heat-date]').length, 28, '0 项目时热力图应渲染 28 天格子');
    assert.equal(root.querySelectorAll('[data-bucket]').length, 5, '0 项目时直方图应渲染 5 个耗时桶');
    assert.ok(root.querySelector('[data-home-review-queue]'), '0 项目时应渲染待验收队列卡片');
    assert.equal(root.querySelector('[data-home-quick-switch]'), null, '0 项目首页不再渲染底部快捷工作台与服务状态条');
    assert.doesNotMatch(root.textContent, /orders-r17|darwin|ATELIER|清晰克制|NaN/u, '0 项目首页不应暴露内部目录名、darwin 平台名、旧眉标或 NaN');

    // 0 项目状态下也支持直接切换近 7 天 / 近 14 天周期
    root.querySelector('[data-home-range-btn="7"]')!.click();
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 7, '0 项目切到近 7 天后趋势图应切换为 7 天');
    root.querySelector('[data-home-range-btn="14"]')!.click();

    for (const fn of cleanups.splice(0)) fn();

    // 场景 2：getGlobalOverview 抛错但 listProjects 有 1 个项目（全项目 0 问题）
    env.win.stonemarkDesktop = {
      getGlobalOverview: async () => { throw new Error('service warming up'); },
      listProjects: async () => [{ workspaceId: 'ws-demo', name: '演示原型项目', lastOpenedAt: new Date().toISOString() }],
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();
    assert.equal(root.querySelector('.c-home-empty-banner'), null, '有项目时不应显示 .c-home-empty-banner');
    assert.equal(root.querySelector('[data-home-empty="no-projects"]'), null, '有项目时不应显示顶部 0 项目引导条');
    assert.equal(root.querySelector('[data-home-open-project]'), null, '有项目时页头不再保留打开本地目录按钮');
    assert.equal(root.querySelector('[data-home-demo-launch]'), null, '有项目时首页不出现体验示例项目按钮');
    assert.doesNotMatch(root.textContent, /打开本地目录|体验示例项目/u, '有项目首页不应出现打开本地目录或体验示例项目按钮');
    assert.ok(root.querySelector('[data-home-range-switch]'), '有项目时页头应保留近 7/14 天周期切换');
    assert.ok(root.querySelector('[data-home-resume]'), '有项目时页头应仅保留继续评审主按钮');
    assert.equal(root.querySelector('.c-home-head-actions')!.querySelectorAll('button').length, 1, '有项目时页头操作区应仅有继续评审 1 个按钮');
    assert.ok(root.querySelector('[data-home-panel="dashboard"]'), '有项目应默认直接展示完整数据统计看板');
    assert.equal(root.querySelectorAll('.c-home-kpi-card').length, 4, '应完整展示 4 张 KPI 卡片');
    assert.match(root.querySelector('[data-home-kpis]')!.textContent, /0%/u, 'KPI 闭环率应显示 0%');
    assert.ok(root.querySelector('.c-home-stack-track-empty'), '有项目 0 问题应展示灰底 0 进度条');
    assert.ok(root.querySelector('[data-chart="status-donut"]')!.querySelector('svg'), '有项目 0 问题仍应完整渲染环形图 SVG');
    assert.ok(root.querySelector('[data-chart="trend"]')!.querySelector('svg'), '趋势图应始终渲染完整 SVG');
    assert.equal(root.querySelectorAll('[data-heat-date]').length, 28, '热力图应始终渲染 28 个日期方格');
    assert.ok(root.querySelector('[data-chart="histogram"]')!.querySelector('svg'), '0 闭环样本应完整渲染直方图 SVG');
    assert.equal(root.querySelectorAll('[data-bucket]').length, 5);
    assert.match(root.textContent, /演示原型项目/u);
    assert.match(root.textContent, /暂无数据/u);
    assert.doesNotMatch(root.textContent, /NaN/u);

    // 验证中英文实时切换
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    assert.match(root.textContent, /No data/u);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    assert.match(root.textContent, /暂无数据/u);

    // 触发 issues-updated 重新拉取数据
    let overviewCalls = 0;
    env.win.stonemarkDesktop.getGlobalOverview = async () => {
      overviewCalls += 1;
      return makeSampleOverview();
    };
    env.win.dispatchEvent(new (globalThis as any).CustomEvent('stonemark:issues-updated'));
    await tick();
    await tick();
    assert.equal(overviewCalls, 1, '收到 stonemark:issues-updated 应自动刷新首页数据');
    assert.match(root.textContent, /订单中心改版/u);

    for (const fn of cleanups.splice(0)) fn();

    // 静态样式与死代码守卫：app.css / quality.css 不再残留 .c-home-empty-banner*，home.js 不再残留 renderZeroProjects*
    const homeSource = readFileSync('src/desktop/views/home.js', 'utf8');
    const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
    const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');
    assert.doesNotMatch(homeSource, /c-home-empty-banner|renderZeroProjectsBanner|renderZeroProjectsGuide/u, 'home.js 不得残留引导横幅与死代码');
    assert.doesNotMatch(appCss, /\.c-home-empty-banner/u, 'app.css 不得残留 .c-home-empty-banner* 样式');
    assert.doesNotMatch(qualityCss, /\.c-home-empty-banner/u, 'quality.css 不得残留 .c-home-empty-banner* 暗色样式');
  } finally {
    restore();
  }
});

test('首页去 AI 味与微交互回归：零卡片说明书 .c-sub、4 张 KPI 均可点击、趋势图例与项目排序可交互切换', async () => {
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    env.win.stonemarkDesktop = {
      getGlobalOverview: async () => makeSampleOverview(),
      listProjects: async () => makeSampleOverview().projects,
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    await homeMod.mountHome(root, {}, {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    // 1. 卡片头部不再堆积 AI 味说明书 .c-sub 或多余的 (i) 图标
    assert.equal(root.querySelectorAll('.c-home-chart-card .c-sub').length, 0, '图表卡片不应残留标题下方 .c-sub 说明书');
    assert.equal(root.querySelectorAll('.c-home-info-dot').length, 0, '自解释标题旁不应挂载多余的 i 图标');
    assert.equal(root.querySelectorAll('.c-home-nodata-tag').length, 0, '不应堆积冗余的暂无数据药丸');

    // 2. 4 张 KPI 卡片全部为可点击交互按钮
    const kpiCards = root.querySelectorAll('.c-home-kpi-card');
    assert.equal(kpiCards.length, 4);
    assert.ok(kpiCards.every((el) => el.tagName === 'BUTTON'), '4 张 KPI 卡片均应支持点击下钻');

    // 3. 趋势图图例支持点击切换新增/通过显隐，且防止两者同时关闭
    const createdToggle = root.querySelector('[data-trend-toggle="created"]')!;
    const passedToggle = root.querySelector('[data-trend-toggle="passed"]')!;
    assert.equal(createdToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(passedToggle.getAttribute('aria-pressed'), 'true');
    createdToggle.click();
    assert.equal(root.querySelector('[data-trend-toggle="created"]')!.getAttribute('aria-pressed'), 'false');
    // 当新增已关时，再点通过不应把两条序列全部关掉
    root.querySelector('[data-trend-toggle="passed"]')!.click();
    assert.equal(root.querySelector('[data-trend-toggle="passed"]')!.getAttribute('aria-pressed'), 'true');

    // 4. 项目进度卡片支持「未闭环 ↓ / 最近」实时排序切换，且排序分段控件保持高特异性尺寸对齐
    const sortSeg = root.querySelector('.c-home-sort-seg')!;
    assert.ok(sortSeg, '多项目时应展示排序分段容器 .c-home-sort-seg');
    assert.equal(sortSeg.classList.contains('c-viewseg'), true, '排序分段容器应同时携带 .c-viewseg 与 .c-home-sort-seg 以匹配高特异性样式');
    const sortRecent = root.querySelector('[data-project-sort="recent"]')!;
    assert.ok(sortRecent, '多项目时应展示排序切换控件');
    sortRecent.click();
    assert.equal(root.querySelector('[data-project-sort="recent"]')!.getAttribute('aria-pressed'), 'true');

    // 静态样式特异性与高度精确匹配守卫：26px 外框（2px border + 4px padding）严格容纳 20px 内部按钮，避免被后面 .c-ui .c-viewseg button 覆盖溢出
    const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
    assert.doesNotMatch(appCss, /\.c-ui \.c-home-sort-seg\{height:24px/u, '不得保留易被 .c-viewseg 覆盖溢出的旧 24px 低特异性规则');
    assert.match(
      appCss,
      /\.c-ui \.c-viewseg\.c-home-sort-seg\{[^}]*display:inline-flex;align-items:center;gap:2px;height:26px;padding:2px;box-sizing:border-box;/u,
      '.c-home-sort-seg 外框应使用更高特异性选择器并严格设定 26px 高度与 2px 内边距',
    );
    assert.match(
      appCss,
      /\.c-ui \.c-viewseg\.c-home-sort-seg button\{[^}]*height:20px;min-height:20px;padding:0 9px;font-size:11px;line-height:1;/u,
      '.c-home-sort-seg 内部按钮应使用高于 .c-ui .c-viewseg button 的特异性并严格设定 20px 高度（20+4+2=26px）',
    );

    for (const fn of cleanups) fn();
  } finally {
    restore();
  }
});

test('滚动容器回归校验：首页/导入页内层不重复携带 .c-content 且不产生嵌套 overflow:auto 吞滚轮', async () => {
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    env.win.stonemarkDesktop = {
      getGlobalOverview: async () => makeSampleOverview(),
      listProjects: async () => makeSampleOverview().projects,
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const ctx = {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();

    // 首页内层 .c-home-content 不应重复携带 .c-content
    const dashboardBody = root.querySelector('.c-home-content');
    assert.ok(dashboardBody, '首页应渲染 .c-home-content 容器');
    assert.equal(dashboardBody!.classList.contains('c-content'), false, '首页内层 .c-home-content 不得重复携带 .c-content');

    for (const fn of cleanups.splice(0)) fn();
  } finally {
    restore();
  }

  const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const issuesCss = readFileSync('src/desktop/styles/issues.css', 'utf8');

  // 导入页内层容器不得携带 .c-content
  assert.doesNotMatch(appSource, /c-content\s+c-import-content/u, '导入页内层容器不得重复携带 c-content');
  assert.match(appSource, /class:\s*'c-import-content'/u, '导入页内层容器应仅使用 c-import-content');

  // workbench.css 与 app.css 中 .c-home-content / .c-import-content 不得设置 overflow:auto，必须为 visible + auto
  assert.doesNotMatch(workbenchCss, /\.c-home-content[^}]*overflow\s*:\s*auto/u, 'workbench.css 中 .c-home-content 不得设置 overflow:auto');
  assert.doesNotMatch(workbenchCss, /\.c-import-content[^}]*overflow\s*:\s*auto/u, 'workbench.css 中 .c-import-content 不得设置 overflow:auto');
  assert.match(workbenchCss, /\.c-ui \.c-home-content,\.c-ui \.c-import-content\{[^}]*overflow:visible;overscroll-behavior:auto/u);
  assert.doesNotMatch(appCss, /\.c-home-content\{[^}]*overflow\s*:\s*auto/u, 'app.css 中 .c-home-content 不得设置 overflow:auto');
  assert.doesNotMatch(appCss, /\.c-import-content\{[^}]*overflow\s*:\s*auto/u, 'app.css 中 .c-import-content 不得设置 overflow:auto');
  assert.match(appCss, /\.c-ui \.c-home-content\{[^}]*overflow:visible;overscroll-behavior:auto/u);
  assert.match(appCss, /\.c-ui \.c-import-content\{[^}]*overflow:visible;overscroll-behavior:auto/u);

  // 同源隐患视图（状态页与问题看板列）也应释放嵌套滚动链
  assert.match(workbenchCss, /\.c-ui \.c-states-page\{[^}]*overflow:visible;overscroll-behavior:auto/u);
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-cards\{[^}]*overflow:visible;overscroll-behavior:auto/u);
});

test('首页自定义起止日期浮层：非法校验、就地清错不重建输入、应用长区间自动抽稀 X 轴及旧 mock 回退', async () => {
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    const calls: Array<any> = [];
    const baseSample = makeSampleOverview();
    env.win.stonemarkDesktop = {
      getGlobalOverview: async (opts?: any) => {
        calls.push(opts);
        if (opts?.startDate && opts?.endDate) {
          const dates: string[] = [];
          const [sy, sm, sd] = opts.startDate.split('-').map(Number);
          const [ey, em, ed] = opts.endDate.split('-').map(Number);
          const cur = new Date(sy, sm - 1, sd);
          const end = new Date(ey, em - 1, ed);
          while (cur <= end) {
            const y = cur.getFullYear();
            const m = String(cur.getMonth() + 1).padStart(2, '0');
            const d = String(cur.getDate()).padStart(2, '0');
            dates.push(`${y}-${m}-${d}`);
            cur.setDate(cur.getDate() + 1);
          }
          return {
            ...baseSample,
            range: { mode: 'custom', days: dates.length, startDate: opts.startDate, endDate: opts.endDate },
            trend: dates.map((date, i) => ({ date, created: (i % 3) + 1, passed: i % 2 })),
          };
        }
        return baseSample;
      },
      listProjects: async () => baseSample.projects,
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const ctx = {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();

    // 1. 打开自定义浮层，验证非法范围（开始晚于结束）与超跨度拦截
    root.querySelector('[data-home-range-btn="custom"]')!.click();
    assert.ok(root.querySelector('.c-home-range-popover'));
    root.querySelector('[data-home-range-start]')!.value = '2026-12-20';
    root.querySelector('[data-home-range-end]')!.value = '2026-12-01';
    root.querySelector('[data-home-range-apply]')!.click();
    assert.match(root.querySelector('.c-home-range-popover-err')!.textContent, /开始日期不能晚于结束日期/u);

    // 2. 编辑开始日期时就地清错且不销毁重建输入框节点（避免失焦）
    const startBefore = root.querySelector('[data-home-range-start]')!;
    startBefore.value = '2026-11-25';
    startBefore.dispatchEvent({ type: 'input', target: startBefore });
    assert.equal(root.querySelector('.c-home-range-popover-err'), null, '修改日期应立即清除错误提示');
    assert.equal(root.querySelector('[data-home-range-start]'), startBefore, '清除错误不应重建输入节点导致失焦');

    // 3. 超过 365 天拦截
    startBefore.value = '2025-11-01';
    root.querySelector('[data-home-range-end]')!.value = '2026-12-01';
    root.querySelector('[data-home-range-apply]')!.click();
    assert.match(root.querySelector('.c-home-range-popover-err')!.textContent, /不能超过 365 天/u);

    // 4. 应用 26 天自定义区间：持久化、请求区间参数、动态标题与 X 轴自动抽稀
    root.querySelector('[data-home-range-start]')!.value = '2026-11-28';
    root.querySelector('[data-home-range-end]')!.value = '2026-12-23';
    root.querySelector('[data-home-range-apply]')!.click();
    await tick();
    await tick();

    assert.equal(root.querySelector('.c-home-range-popover'), null);
    assert.equal(env.store.get(homeMod.HOME_RANGE_STORAGE_KEY), 'custom');
    assert.deepEqual(calls[calls.length - 1], { startDate: '2026-11-28', endDate: '2026-12-23' });
    assert.equal(root.querySelector('[data-home-range-btn="custom"]')!.textContent, '11/28–12/23');
    assert.match(root.querySelector('[data-chart="trend"]')!.textContent, /11\/28 – 12\/23 吞吐趋势/u);
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 26);
    const xLabels = root.querySelectorAll('[data-x-label]');
    assert.ok(xLabels.length >= 5 && xLabels.length <= 9, `26 天长区间应抽稀 X 轴刻度，当前 ${xLabels.length}`);

    // 5. 切回 30 天时，旧 mock 未返回 trend 字段也能优雅补零展示 30 天
    root.querySelector('[data-home-range-btn="30"]')!.click();
    await tick();
    await tick();
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 30);

    for (const fn of cleanups.splice(0)) fn();
  } finally {
    restore();
  }
});

test('宽屏响应式容器体系与图表防变形契约：三级容器 Token、1680px 居中、首行 5:7 拆分与 SVG/热力图比例约束', async () => {
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');

  // 1. :root 全站三级容器 Token
  assert.match(appCss, /:root\{[\s\S]*--container-dashboard:\s*1680px;[\s\S]*--container-export:\s*1360px;[\s\S]*--container-form:\s*1080px;/u);

  // 2. 首页页头、主栈、加载骨架统一 1680px 水平居中并启用 home-stack 容器查询
  assert.match(appCss, /\.c-ui \.c-home-head-main\{[^}]*width:100%;max-width:var\(--container-dashboard\);margin:0 auto/u);
  assert.match(appCss, /\.c-ui \.c-home-stack\{[^}]*width:100%;max-width:var\(--container-dashboard\);margin:0 auto;[^}]*container-type:inline-size;container-name:home-stack/u);
  assert.match(appCss, /\.c-ui \.c-home-loading\{[^}]*width:100%;max-width:var\(--container-dashboard\);margin:0 auto/u);

  // 3. 容器查询宽屏首行 5:7 非对称栅格与 SVG/热力图防变形约束
  assert.match(appCss, /@container home-stack \(min-width:1280px\)\{[\s\S]*\.c-ui \.c-home-charts-grid\.c-home-charts-primary\{grid-template-columns:minmax\(360px,5fr\) minmax\(0,7fr\)\}/u);
  assert.match(appCss, /\.c-ui \.c-home-trend-svg\{[^}]*max-height:236px/u);
  assert.match(appCss, /\.c-ui \.c-home-hist-svg\{[^}]*max-height:176px/u);
  assert.match(appCss, /\.c-ui \.c-home-heat-grid\{[^}]*max-width:336px;margin:0 auto/u);

  // 4. 运行时 DOM 结构与 SVG viewBox 基准校验
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    const sample = makeSampleOverview();
    env.win.stonemarkDesktop = {
      getGlobalOverview: async () => sample,
      listProjects: async () => sample.projects,
      getServiceStatus: async () => ({ ready: true, platform: 'win32' }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    await homeMod.mountHome(root, {}, {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    // 首行与次行图表拆分容器
    const primaryGrid = root.querySelector('.c-home-charts-primary');
    const secondaryGrid = root.querySelector('.c-home-charts-secondary');
    assert.ok(primaryGrid && primaryGrid.classList.contains('c-home-charts-grid'), '首行图表应使用 .c-home-charts-grid.c-home-charts-primary');
    assert.ok(secondaryGrid && secondaryGrid.classList.contains('c-home-charts-grid'), '次行图表应使用 .c-home-charts-grid.c-home-charts-secondary');
    assert.ok(primaryGrid!.querySelector('[data-chart="status-donut"]'));
    assert.ok(primaryGrid!.querySelector('[data-chart="trend"]'));
    assert.ok(secondaryGrid!.querySelector('[data-chart="project-progress"]'));
    assert.ok(secondaryGrid!.querySelector('[data-chart="flow-health"]'));

    // 趋势图与直方图基准 viewBox 与专用类名
    const trendSvg = root.querySelector('[data-chart="trend"]')!.querySelector('svg')!;
    assert.equal(trendSvg.getAttribute('viewBox'), '0 0 600 176');
    assert.ok(trendSvg.classList.contains('c-home-trend-svg'));
    assert.equal(trendSvg.getAttribute('preserveAspectRatio'), 'xMidYMid meet');

    const histSvg = root.querySelector('[data-chart="histogram"]')!.querySelector('svg')!;
    assert.equal(histSvg.getAttribute('viewBox'), '0 0 360 138');
    assert.ok(histSvg.classList.contains('c-home-hist-svg'));
    assert.equal(histSvg.getAttribute('preserveAspectRatio'), 'xMidYMid meet');

    // Hero 宽屏指标摘要区
    const heroStats = root.querySelector('[data-home-hero-stats]');
    assert.ok(heroStats, 'Hero 卡片应包含宽屏摘要指标带 .c-home-hero-stats');
    assert.equal(heroStats!.querySelectorAll('.c-home-hero-stat').length, 3);
    assert.match(heroStats!.textContent, /40/u);
    assert.match(heroStats!.textContent, /8\/10/u);
    assert.match(heroStats!.textContent, /5 天/u);

    for (const fn of cleanups) fn();
  } finally {
    restore();
  }
});
