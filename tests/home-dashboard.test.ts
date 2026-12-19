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
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }

  getAttribute(name: string): string | null {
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

test('左侧导航将「首页」置于「项目」前且 `/` 路由绑定 nav: home，快捷键支持 g h', () => {
  const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
  const shortcutsSource = readFileSync('src/desktop/ui/shortcuts.js', 'utf8');

  assert.match(appSource, /\{\s*title:\s*'首页',\s*path:\s*'\/',\s*key:\s*'home',\s*nav:\s*'home'\s*\}/u);
  assert.match(appSource, /primaryNavKeys\s*=\s*\['home',\s*'projects',\s*'workbench',\s*'board',\s*'flows',\s*'delivery'\]/u);
  assert.match(appSource, /navLabels\s*=\s*\{\s*home:\s*'首页',\s*projects:\s*'项目'/u);
  assert.match(appSource, /home:\s*svgIcon\('home',\s*'c-nav-icon'\)/u);
  assert.match(appSource, /if\s*\(page\.key === 'home'\)\s*return mountHome\(section,\s*page\.params,\s*ctx\)/u);
  assert.match(shortcutsSource, /destinations\s*=\s*\{\s*h:\s*'\/'/u);
});

test('首页默认渲染「案头概览」视图，支持切换「数据洞察」完整图表与 7/14 天周期并持久化偏好', async () => {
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

    // 默认「案头概览」视图与 14 天周期
    const page = root.querySelector('.c-home-page')!;
    assert.equal(page.getAttribute('data-home-view'), 'overview');
    assert.equal(page.getAttribute('data-home-range'), '14');
    assert.ok(root.querySelector('[data-home-panel="overview"]'), '应默认渲染案头概览面板');
    assert.equal(root.querySelector('[data-home-panel="insights"]'), null);
    assert.ok(root.querySelector('[data-home-pulse]'), '案头概览应展示 3 项数字脉动条');
    assert.ok(root.querySelector('.c-atelier-grid'), '案头概览应展示 62/38 黄金双栏布局');
    assert.equal(root.querySelectorAll('.c-atelier-project-card').length, sample.projects.length, '应展示最近项目封面大卡');
    assert.ok(root.querySelector('[data-home-review-queue]'), '应展示待你人工验收焦点队列');
    assert.match(root.textContent, /待你人工验收（6）/u);

    // 点击最近项目封面卡：应打开对应项目并进入工作台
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

    // 切换到「数据洞察」视图并验证 4-KPI、环形图、趋势图、热力图与直方图
    root.querySelector('[data-home-view-btn="insights"]')!.click();
    assert.equal(env.store.get(homeMod.HOME_VIEW_STORAGE_KEY), 'insights');
    assert.ok(root.querySelector('[data-home-panel="insights"]'), '应渲染数据洞察面板');
    assert.equal(root.querySelectorAll('.c-home-kpi-card').length, 4);
    assert.ok(root.querySelector('[data-chart="status-donut"]'), '应渲染状态分布环形图');
    assert.ok(root.querySelector('[data-chart="trend"]'), '应渲染趋势图');
    assert.ok(root.querySelector('[data-chart="project-progress"]'), '应渲染项目进度对比');
    assert.ok(root.querySelector('[data-chart="flow-health"]'), '应渲染流程健康度与优先级');
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 14, '默认应渲染 14 天柱状条');
    assert.match(root.textContent, /50%/u, '20/40 应显示 50% 闭环率');

    // 切换近 7 天周期并验证持久化
    root.querySelector('[data-home-range-btn="7"]')!.click();
    assert.equal(env.store.get(homeMod.HOME_RANGE_STORAGE_KEY), '7');
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 7, '切到近 7 天后应渲染 7 根柱状条');

    assert.ok(root.querySelector('[data-home-insights-hero]'), '应渲染洞察 Hero 横幅');
    assert.match(root.textContent, /AI 一次通过率 85%/u);
    assert.ok(root.querySelector('[data-chart="heatmap"]'), '应渲染 28 天热力图');
    assert.equal(root.querySelectorAll('[data-heat-date]').length, 28, '热力图应包含 28 天格子');
    assert.match(root.textContent, /连续活跃 5 天/u);
    assert.ok(root.querySelector('[data-chart="histogram"]'), '应渲染闭环耗时直方图');
    assert.equal(root.querySelectorAll('[data-bucket]').length, 5, '直方图应包含 5 个耗时桶');
    assert.match(root.textContent, /70% 在 30 分钟内闭环/u, '(5+9)/20 = 70%');

    // 重新挂载，验证读取持久化偏好
    for (const fn of cleanups.splice(0)) fn();

    await homeMod.mountHome(root, {}, ctx);
    await tick();
    assert.equal(root.querySelector('.c-home-page')!.getAttribute('data-home-view'), 'insights');
    assert.equal(root.querySelector('.c-home-page')!.getAttribute('data-home-range'), '7');

    // 验证中英文实时切换
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    assert.match(root.textContent, /28-Day Review Activity Heatmap/u);
    assert.match(root.textContent, /5d streak/u);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    assert.match(root.textContent, /近 28 天评审活跃热力/u);

    for (const fn of cleanups.splice(0)) fn();
  } finally {
    restore();
  }
});

test('0 项目在案头概览展示叠石品牌空态与内置演示直达，切至数据洞察保留 0 基线完整 KPI 与图表', async () => {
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

    // 0 项目在默认「案头概览」展示单屏居中叠石空态卡片 + 打开本地目录/体验示例项目双入口，并隐藏重复头栏控件
    const emptyCard = root.querySelector('[data-home-empty="no-projects"]');
    assert.ok(emptyCard, '0 项目默认案头概览应展示居中叠石空态卡片');
    assert.ok(emptyCard!.querySelector('.c-stone-sketch-svg'), '空态卡片应包含叠石线描 SVG 品牌插画');
    assert.ok(emptyCard!.querySelector('[data-home-empty-open]'), '空态卡片应提供打开本地目录入口');
    assert.ok(emptyCard!.querySelector('[data-home-demo-launch]'), '空态卡片应提供体验示例项目入口');
    assert.equal(root.querySelector('.c-kicker'), null, '首页页头不应再渲染 .c-kicker 眉标');
    assert.ok(root.querySelector('.c-home-head-minimal'), '0 项目默认首页应使用精简页头');
    assert.equal(root.querySelector('[data-home-view-btn="insights"]'), null, '0 项目默认首页应隐藏无意义的分段切换');
    assert.equal(root.querySelector('.c-home-head-controls'), null, '0 项目默认首页应隐藏重复的右上角头栏按钮');
    assert.equal(root.querySelectorAll('.c-primary').length, 1, '0 项目页应保持一屏一印唯一主按钮');
    assert.doesNotMatch(root.textContent, /orders-r17|darwin|ATELIER|清晰克制/u, '0 项目首页不应暴露内部目录名、darwin 平台名或旧自夸/眉标文案');
    assert.match(root.textContent, /macOS/u, '本机服务状态应友好展示 macOS 平台名');

    // 通过持久化视图偏好进入「数据洞察」，验证 0 项目时完整渲染 4-KPI 与全部 SVG 图表并带「暂无数据」标识
    for (const fn of cleanups.splice(0)) fn();
    env.store.set(homeMod.HOME_VIEW_STORAGE_KEY, 'insights');
    await homeMod.mountHome(root, {}, ctx);
    await tick();
    const zeroBanner = root.querySelector('[data-home-empty-banner="no-projects"]');
    assert.ok(zeroBanner, '数据洞察 0 项目时顶部应展示轻量引导提示条');
    assert.match(zeroBanner!.textContent, /当前尚未登记本地项目，图表均显示为 0/u);
    assert.ok(root.querySelector('[data-home-panel="insights"]'), '应渲染数据洞察面板');
    assert.equal(root.querySelectorAll('.c-home-kpi-card').length, 4, '应完整展示 4 张 KPI 卡片');
    assert.match(root.querySelector('[data-home-kpis]')!.textContent, /0%/u, 'KPI 闭环率应显示 0%');

    const donutCard = root.querySelector('[data-chart="status-donut"]')!;
    assert.ok(donutCard.querySelector('svg'), '0 问题时状态分布环形图仍应完整渲染 SVG');
    assert.match(donutCard.textContent, /0%/u, '环形图中心应显示 0%');
    assert.match(donutCard.textContent, /闭环率/u);
    assert.equal(donutCard.querySelectorAll('.c-home-legend-row').length, 4, '环形图右侧应保留 4 项图例');
    assert.match(donutCard.textContent, /0 \(0%\)/u);
    assert.ok(donutCard.querySelector('[data-home-nodata]'), '状态分布卡应标注「暂无数据」');

    const trendCard = root.querySelector('[data-chart="trend"]')!;
    assert.ok(trendCard.querySelector('svg'), '趋势图应始终渲染完整 SVG');
    assert.equal(trendCard.querySelectorAll('[data-bar-date]').length, 14, '0 数据时仍应渲染 14 天日期柱');
    assert.ok(trendCard.querySelector('[data-home-nodata]'), '趋势图 0 数据应标注「暂无数据」');

    const progressCard = root.querySelector('[data-chart="project-progress"]')!;
    assert.ok(progressCard.querySelector('[data-home-nodata]'), '项目进度对比 0 项目应标注「暂无数据」');
    assert.match(progressCard.textContent, /暂无项目数据/u);

    const flowCard = root.querySelector('[data-chart="flow-health"]')!;
    assert.ok(flowCard.querySelector('.c-home-flow-bar-empty'), '0 流程时应展示灰底空进度槽');
    assert.equal(flowCard.querySelectorAll('.c-home-pri-pill').length, 3, '应永远展示 3 档优先级胶囊');
    assert.match(flowCard.textContent, /未闭环 0/u);
    assert.ok(flowCard.querySelectorAll('[data-home-nodata]').length >= 2, '流程健康与优先级均应标注「暂无数据」');

    const hero = root.querySelector('[data-home-insights-hero]')!;
    assert.ok(hero.querySelector('svg'), '洞察 Hero 应完整渲染环形图 SVG');
    assert.match(hero.textContent, /0%/u);
    assert.ok(hero.querySelector('[data-home-nodata]'), '洞察 Hero 0 数据应标注「暂无数据」');

    const heatmapCard = root.querySelector('[data-chart="heatmap"]')!;
    assert.equal(heatmapCard.querySelectorAll('[data-heat-date]').length, 28, '热力图应始终渲染 28 个日期方格');
    assert.match(heatmapCard.textContent, /连续活跃 0 天/u);
    assert.ok(heatmapCard.querySelector('[data-home-nodata]'), '热力图全 0 时应标注「暂无数据」');

    const histCard = root.querySelector('[data-chart="histogram"]')!;
    assert.ok(histCard.querySelector('svg'), '0 闭环数据时直方图不再隐藏，应始终渲染 SVG');
    assert.equal(histCard.querySelectorAll('[data-bucket]').length, 5, '直方图应完整渲染 5 个耗时区间空柱');
    assert.ok(histCard.querySelector('[data-home-nodata]'), '直方图头部应标注「暂无数据」');
    assert.match(histCard.textContent, /<10m/u);
    assert.match(histCard.textContent, />3h/u);

    const priConvCard = root.querySelector('[data-chart="priority-convergence"]')!;
    assert.equal(priConvCard.querySelectorAll('.c-home-pri-progress-row').length, 3, '优先级收敛卡片应始终展示高/中/低 3 条进度条');
    assert.match(priConvCard.textContent, /未闭环 0 \/ 共 0/u);
    assert.ok(priConvCard.querySelector('[data-home-nodata]'), '优先级收敛卡片应标注「暂无数据」');

    const quickBar = root.querySelector('[data-home-quick-switch]')!;
    assert.ok(quickBar.querySelector('[data-home-nodata]'), '底部快捷切换条 0 项目时应标注「暂无数据」');
    assert.doesNotMatch(root.textContent, /NaN/u);

    // 验证 0 项目下中英文实时切换
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    assert.match(root.textContent, /No data/u);
    assert.match(root.textContent, /No local projects registered yet/u);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    assert.match(root.textContent, /暂无数据/u);

    for (const fn of cleanups.splice(0)) fn();

    // 场景 2：getGlobalOverview 抛错但 listProjects 有 1 个项目（全项目 0 问题）
    env.win.stonemarkDesktop = {
      getGlobalOverview: async () => { throw new Error('service warming up'); },
      listProjects: async () => [{ workspaceId: 'ws-demo', name: '演示原型项目', lastOpenedAt: new Date().toISOString() }],
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };

    // 重置回案头概览验证有项目但 0 问题的展示
    env.store.set(homeMod.HOME_VIEW_STORAGE_KEY, 'overview');
    await homeMod.mountHome(root, {}, ctx);
    await tick();
    assert.equal(root.querySelector('[data-home-empty="no-projects"]'), null, '有项目时不应显示 0 项目空态卡片');
    assert.ok(root.querySelector('.c-atelier-project-card'), '有项目 0 问题应展示项目封面卡');
    assert.match(root.textContent, /演示原型项目/u);
    assert.match(root.textContent, /已通过 0\/0/u);
    assert.doesNotMatch(root.textContent, /NaN/u);

    // 切到数据洞察验证 0 问题仍完整渲染图表与「暂无数据」标识
    root.querySelector('[data-home-view-btn="insights"]')!.click();
    assert.equal(root.querySelector('[data-home-empty-banner="no-projects"]'), null, '有项目时不应显示 0 项目引导条');
    assert.ok(root.querySelector('.c-home-stack-track-empty'), '有项目 0 问题应展示灰底 0 进度条');
    assert.ok(root.querySelector('[data-chart="status-donut"]')!.querySelector('svg'), '有项目 0 问题仍应完整渲染环形图 SVG');
    assert.ok(root.querySelector('[data-chart="histogram"]')!.querySelector('svg'), '0 闭环样本应完整渲染直方图 SVG');
    assert.equal(root.querySelectorAll('[data-bucket]').length, 5);
    assert.match(root.textContent, /暂无数据/u);
    assert.doesNotMatch(root.textContent, /NaN/u);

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

    // 总览视图：.c-home-content 不应再携带 .c-content
    const overviewBody = root.querySelector('.c-home-content');
    assert.ok(overviewBody, '总览视图应渲染 .c-home-content 容器');
    assert.equal(overviewBody!.classList.contains('c-content'), false, '首页内层 .c-home-content 不得重复携带 .c-content');

    // 洞察视图：.c-home-content 同样不得携带 .c-content
    root.querySelector('[data-home-view-btn="insights"]')!.click();
    const insightsBody = root.querySelector('.c-home-content');
    assert.ok(insightsBody, '洞察视图应渲染 .c-home-content 容器');
    assert.equal(insightsBody!.classList.contains('c-content'), false, '洞察视图内层 .c-home-content 不得重复携带 .c-content');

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
